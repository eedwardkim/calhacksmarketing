import type { EventEnvelope } from '@waggle/contracts/ingest';
import type { TenantTx } from '@waggle/db';
import type { BatchScope } from '../scope';

export type EventOf<Type extends EventEnvelope['event_type']> = Extract<EventEnvelope, { event_type: Type }>;

/**
 * Handles one event inside its own transaction. `duplicate` commits what was written; to undo everything a
 * handler throws an EventRejection.
 */
export type EventHandler<Type extends EventEnvelope['event_type']> = (
  trx: TenantTx,
  scope: BatchScope,
  event: EventOf<Type>,
) => Promise<'accepted' | 'duplicate'>;
