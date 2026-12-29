import { isDeepStrictEqual } from 'node:util';
import type { EdgePublisherPort } from '@waggle/contracts/ports';
import { EdgePublishError } from '@waggle/edge-client';
import { z } from 'zod';
import { ApiError } from '../../../../../lib/errors';
import { authenticate, authorizeRow, parseId, WRITE_ROLES } from '../../../programs/_shared/access';
import { conflict, json, readBody, route, type RouteDeps, type RouteHandler, unprocessable } from '../../../programs/_shared/http';
import { type PlannedBinding, planBindings } from './plan';
import { loadSnapshot, type PublishSnapshot } from './snapshot';

export type PublishDeps = RouteDeps & { edgePublisher: EdgePublisherPort };

const PublishBodySchema = z.strictObject({
  /** Where visitors of a retired link go instead. It is stored at the edge only, so every publish has to name it again. */
  fallback_url: z.string().nullable().optional(),
});

const MAX_ROUNDS = 3;

/** Sends a link to the edge (V3 §3.5). It reads the database and never writes to it: saving a link is what makes versions. */
export function createPublishHandler(injected?: PublishDeps): RouteHandler<{ id: string }> {
  return route<PublishDeps>(injected, async (request, deps, params) => {
    assertSameOrigin(request);
    const actor = await authenticate(request, deps);
    await authorizeRow(deps, actor, WRITE_ROLES, 'placement_ref', params.id);
    const { fallback_url = null } = (await hasBody(request)) ? await readBody(request, PublishBodySchema) : {};
    return json(await publish(deps, actor.orgId, parseId(params.id), fallback_url));
  });
}

/** A POST without a body needs no preflight, so the content type cannot protect this route as it does the others. */
function assertSameOrigin(request: Request): void {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null && site !== 'same-origin' && site !== 'none') {
    throw new ApiError(403, 'cross_site_request', 'This request did not come from the app.');
  }
}

/** Next.js hands over a stream even when nothing was sent, so only reading from it can tell. */
async function hasBody(request: Request): Promise<boolean> {
  const reader = request.clone().body?.getReader();
  if (!reader) return false;
  const { done } = await reader.read();
  // Not awaited: it settles only once the original has been read or cancelled as well.
  reader.cancel().catch(() => {});
  return !done;
}

/**
 * KV has no compare-and-set, so a slow request can overwrite a newer entry, even a retirement. Reading the
 * link again after the write finds that out, and the next round repairs it. No database connection is held
 * while the edge is written to, because the pool is small.
 */
async function publish(deps: PublishDeps, orgId: string, id: string, fallbackUrl: string | null) {
  const written = new Set<string>();
  let current = await loadSnapshot(deps.db, orgId, id);
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const { snapshot, nowMs } = current;
    try {
      await writeEntries(deps.edgePublisher, snapshot, planBindings(snapshot, fallbackUrl), nowMs, written);
    } catch (error) {
      throw toApiError(error);
    }
    current = await loadSnapshot(deps.db, orgId, id);
    if (isDeepStrictEqual(current.snapshot, snapshot)) return describeResult(snapshot, written);
  }
  throw conflict('link_changed', 'This link was changed while it was being published. Try again.');
}

// What an entry says, not only which one it is, so that a write of an earlier round counts only if it still holds.
const bindingMark = ({ id, version }: { id: string; version: number }) => `b:${id}:${version}`;
const hostMark = ({ host_id, host_status }: { host_id: string; host_status: string }) => `h:${host_id}:${host_status}`;
const stateMark = (state: string) => `ps:${state}`;

/** Retirements come first. An active binding comes last, so that no click finds it without its host and program state. */
async function writeEntries(
  port: EdgePublisherPort, snapshot: PublishSnapshot, bindings: PlannedBinding[], nowMs: number, written: Set<string>,
): Promise<void> {
  if (bindings.length === 0) return;
  const record = async (mark: string, write: Promise<{ written: boolean }>) => {
    if ((await write).written) written.add(mark);
  };
  const writeBindings = async (status: 'active' | 'retired') => {
    for (const { row, value } of bindings) {
      if (value.status === status) await record(bindingMark(row), port.publishBinding(value, row.host_id, row.code));
    }
  };

  await writeBindings('retired');
  const state = { v: nowMs, state: snapshot.programState, fallback_url: null, updated_at: new Date(nowMs).toISOString() };
  await record(stateMark(state.state), port.publishProgramState(snapshot.placement.program_id, state));
  for (const host of distinctHosts(snapshot)) {
    const value = { v: nowMs, host_id: host.host_id, org_id: host.host_org_id, status: host.host_status };
    await record(hostMark(host), port.publishHostMapping(host.hostname, value));
  }
  await writeBindings('active');
}

const distinctHosts = ({ bindings }: PublishSnapshot) => [...new Map(bindings.map((row) => [row.host_id, row])).values()];

function describeResult(snapshot: PublishSnapshot, written: ReadonlySet<string>) {
  const { placement, programState, bindings } = snapshot;
  return {
    id: placement.id,
    status: placement.status,
    published_form: placement.published_form,
    bindings: bindings.map((row) => ({
      host_id: row.host_id,
      hostname: row.hostname,
      code: row.code,
      code_kind: row.code_kind,
      status: placement.status === 'active' ? row.status : placement.status,
      version: row.version,
      written: written.has(bindingMark(row)),
    })),
    hosts: distinctHosts(snapshot).map((host) => ({ host_id: host.host_id, hostname: host.hostname, written: written.has(hostMark(host)) })),
    program_state: bindings.length === 0 ? null : { state: programState, written: written.has(stateMark(programState)) },
  };
}

function toApiError(error: unknown): unknown {
  if (!(error instanceof EdgePublishError)) return error;
  return error.code === 'edge_unavailable' ? new ApiError(502, error.code, error.message) : unprocessable(error.code, error.message);
}
