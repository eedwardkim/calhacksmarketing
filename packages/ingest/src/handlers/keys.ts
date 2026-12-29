import { hasControlChar } from '@waggle/contracts/primitives';
import { EventRejection } from '../errors';

// instance_key is part of a unique index, whose entries PostgreSQL limits to about 2700 bytes. A longer key
// would fail there with an error that looks retryable.
const MAX_KEY_LENGTH = 512;

/** For identifiers the origin chooses freely. */
export function assertStorableKey(key: string): void {
  if (key.length > MAX_KEY_LENGTH || hasControlChar(key)) throw new EventRejection('invalid_schema');
}
