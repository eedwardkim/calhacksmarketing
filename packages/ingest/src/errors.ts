import type { ReasonCode } from '@waggle/contracts/enums';

/** Ends the processing of one event and rolls back everything it wrote. */
export class EventRejection extends Error {
  constructor(readonly reason: Exclude<ReasonCode, 'ok' | 'duplicate_event'>) {
    super(reason);
    this.name = 'EventRejection';
  }
}

/** The whole batch is refused before any event is looked at. */
export class IngestRequestError extends Error {
  constructor(
    readonly status: 403 | 422,
    readonly code: 'forbidden_scope' | 'unknown_program_key',
  ) {
    super(code);
    this.name = 'IngestRequestError';
  }
}

export class ProgramNotFoundError extends Error {
  constructor() {
    super('program not found');
    this.name = 'ProgramNotFoundError';
  }
}
