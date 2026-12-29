export type EdgePublishErrorCode = 'invalid_code' | 'invalid_value' | 'unsafe_url' | 'edge_unavailable';

const MESSAGES: Record<EdgePublishErrorCode, string> = {
  invalid_code: 'This code cannot be used for a short link on this host.',
  invalid_value: 'The link cannot be published because its data is not valid.',
  unsafe_url: 'A target of this link is not a safe HTTPS address.',
  edge_unavailable: 'The edge could not be updated. Try again.',
};

/** Its message may reach people. It never carries a cause, because that could quote a URL or the API token. */
export class EdgePublishError extends Error {
  constructor(readonly code: EdgePublishErrorCode) {
    super(MESSAGES[code]);
    this.name = 'EdgePublishError';
  }
}
