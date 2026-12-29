export type AdminRuleCode =
  | 'forbidden'
  | 'owner_required'
  | 'last_owner'
  | 'unknown_user'
  | 'unknown_program'
  | 'unknown_connection'
  | 'connection_unusable'
  | 'connection_not_ingest_capable'
  | 'connector_required'
  | 'not_found';

/** A settings change that a business rule refuses. The route turns the code into a status and static copy. */
export class AdminRuleError extends Error {
  override name = 'AdminRuleError';
  constructor(readonly code: AdminRuleCode) {
    super(code);
  }
}
