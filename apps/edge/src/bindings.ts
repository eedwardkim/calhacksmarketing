import type { EdgeBatchItem } from '@waggle/contracts/ingest';

// The bindings of wrangler.toml.example. Secrets arrive as plain strings and are parsed where they are used.

interface ShardBindings {
  /** The bucket that R2_DLQ_BUCKET names for the core's replay job. */
  DLQ_SHARDS: R2Bucket;
  R2_DLQ_PREFIX: string;
}

export interface RedirectBindings extends ShardBindings {
  /** Host mappings, bindings and program states (V3 §3.5). Never holds key material. */
  LINKS: KVNamespace;
  CLICKS: Queue<EdgeBatchItem>;
  CLICK_REF_EDGE_KEYS_JSON: string;
}

export interface PushBindings {
  /** Base URL of the Waggle core, for example https://app.example.invalid. A [vars] entry, not a secret. */
  CORE_INGEST_BASE_URL: string;
  EDGE_INGEST_BEARER_TOKEN: string;
  EDGE_INGEST_HMAC_SECRET: string;
}

export type EdgeBindings = RedirectBindings & PushBindings;
export type DlqBindings = ShardBindings;
