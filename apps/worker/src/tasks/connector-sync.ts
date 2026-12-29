import { type JsonValue, withTenantTx } from '@waggle/db';
import { sql } from 'kysely';
import { v7 as uuidv7 } from 'uuid';
import type { WorkerDeps } from '../container';
import type { Outbound } from '../outbound';
import { errorClassOf, JobError, warn } from '../report';
import { assertUsable, ConnectionPayloadSchema, decryptSecrets, loadConnection, type LoadedConnection } from './connection';
import type { WorkerTask } from './index';

/** Fetches data for one connector type. It gets no other way to the network than the checked one. */
export interface SyncAdapter {
  connectorType: string;
  /** Each stream keeps its own cursor and its own state. */
  streams: readonly string[];
  sync(input: {
    connection: LoadedConnection['row'];
    stream: string;
    cursor: JsonValue;
    secrets: ReadonlyMap<string, Uint8Array>;
    request: Outbound;
    signal: AbortSignal;
  }): Promise<{ cursor: JsonValue }>;
}

/** Where a sync is recorded that no stream could be started for. */
const NO_STREAM = 'default';

export const syncConnection: WorkerTask = async (deps, payload, signal) => {
  const { org_id: orgId, connection_id: id } = ConnectionPayloadSchema.parse(payload);
  const connection = await loadConnection(deps, orgId, id);
  if (!connection || connection.row.status === 'disabled') return;

  const adapter = deps.syncAdapters.find((candidate) => candidate.connectorType === connection.row.connector_type);
  let secrets: Map<string, Uint8Array>;
  try {
    assertUsable(deps, connection);
    // Every connector that is installed today is sent to. Asking one for a sync has to be visible as a mistake.
    if (!adapter) throw new JobError('sync_not_supported');
    secrets = await decryptSecrets(deps, connection.secrets);
  } catch (error) {
    // None of these gets better by itself, so there is nothing to repeat.
    await finishStream(deps, orgId, id, adapter?.streams[0] ?? NO_STREAM, { errorClass: errorClassOf(error) });
    return;
  }

  let failure: string | undefined;
  try {
    for (const stream of adapter.streams) {
      if (signal.aborted) break;
      try {
        const cursor = await startStream(deps, orgId, id, stream);
        const result = await adapter.sync({ connection: connection.row, stream, cursor, secrets, request: deps.outbound, signal });
        await finishStream(deps, orgId, id, stream, { cursor: result.cursor });
      } catch (error) {
        failure = errorClassOf(error);
        warn('a connector stream failed', { org_id: orgId, connection_id: id, error_class: failure });
        await finishStream(deps, orgId, id, stream, { errorClass: failure });
      }
    }
  } finally {
    for (const plaintext of secrets.values()) plaintext.fill(0);
  }
  if (failure !== undefined) throw new JobError(failure);
};

async function startStream({ db }: Pick<WorkerDeps, 'db'>, orgId: string, connectionId: string, stream: string): Promise<JsonValue> {
  return withTenantTx(db, orgId, async (trx) => {
    const row = await trx
      .insertInto('sync_stream')
      .values({ org_id: orgId, id: uuidv7(), connection_id: connectionId, stream_key: stream, status: 'running' })
      .onConflict((oc) => oc.columns(['org_id', 'connection_id', 'stream_key']).doUpdateSet({ status: 'running', updated_at: sql<Date>`now()` }))
      .returning('cursor_json')
      .executeTakeFirstOrThrow();
    return row.cursor_json;
  });
}

/** The cursor only moves after a success, so a failed sync starts again where the last good one ended. */
async function finishStream(
  { db }: Pick<WorkerDeps, 'db'>, orgId: string, connectionId: string, stream: string, result: { cursor: JsonValue } | { errorClass: string },
): Promise<void> {
  const isOk = 'cursor' in result;
  const errorClass = isOk ? null : result.errorClass;
  const changes = {
    status: isOk ? ('idle' as const) : ('error' as const),
    last_error_class: errorClass,
    updated_at: sql<Date>`now()`,
    ...(isOk ? { cursor_json: JSON.stringify(result.cursor), last_success_at: sql<Date>`now()` } : {}),
  };
  await withTenantTx(db, orgId, async (trx) => {
    await trx
      .insertInto('sync_stream')
      .values({ org_id: orgId, id: uuidv7(), connection_id: connectionId, stream_key: stream, ...changes })
      .onConflict((oc) => oc.columns(['org_id', 'connection_id', 'stream_key']).doUpdateSet(changes))
      .execute();
    await trx
      .updateTable('connection')
      .set({ last_error_class: errorClass, ...(isOk ? { last_sync_at: sql<Date>`now()` } : {}) })
      .where('org_id', '=', orgId)
      .where('id', '=', connectionId)
      .execute();
  });
}
