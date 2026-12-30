// What each runtime may receive (V3 §9.5, packages/contracts/src/env.ts). The types are sealed, so a
// variable that belongs to the other runtime, or to neither, does not compile.

@description('Decimal key id, 0 to 255.')
@minValue(0)
@maxValue(255)
type keyId = int

@export()
@sealed()
type webSettings = {
  BETTER_AUTH_URL: string
  GOOGLE_CLIENT_ID: string
  VAULT_WRAP_PUBLIC_KEY_B64: string
  @description('Entry of VAULT_WRAP_PRIVATE_KEYS_JSON that VAULT_WRAP_PUBLIC_KEY_B64 belongs to. Not a secret.')
  VAULT_WRAP_PUBLIC_KID: keyId
  REGISTRY_SIGNING_KID: keyId
  INCOMPLETE_ORIGIN_URL: string
  @description('With INCOMPLETE_ALLOWED_CONNECTION_ID: the only binding that may use INCOMPLETE_ORIGIN_URL. Both or neither; empty means nobody. Not a secret.')
  INCOMPLETE_ALLOWED_ORG_ID: string
  INCOMPLETE_ALLOWED_CONNECTION_ID: string
  INCOMPLETE_ASSERTION_KID: string
  CLOUDFLARE_ACCOUNT_ID: string
  CLOUDFLARE_KV_NAMESPACE_ID: string
}

@export()
@sealed()
@secure()
type webSecrets = {
  BETTER_AUTH_SECRET: string
  GOOGLE_CLIENT_SECRET: string
  INGEST_HMAC_KEYS_JSON: string
  REGISTRY_SIGNING_PRIVATE_KEY_B64: string
  CLICK_REF_EDGE_KEYS_JSON: string
  CLICK_REF_ORIGIN_KEYS_JSON: string
  MESSAGE_HASH_KEY_B64: string
  ERASURE_LEDGER_KEYS_JSON: string
  EDGE_INGEST_BEARER_TOKEN: string
  EDGE_INGEST_HMAC_SECRET: string
  CLOUDFLARE_API_TOKEN: string
  INCOMPLETE_SERVICE_TOKEN: string
  INCOMPLETE_ASSERTION_PRIVATE_KEY_B64: string
}

@export()
@sealed()
type workerSettings = {
  VAULT_WRAP_PUBLIC_KEY_B64: string
  @description('Same pair as in web.')
  VAULT_WRAP_PUBLIC_KID: keyId
  R2_DLQ_BUCKET: string
  R2_DLQ_ENDPOINT: string
  R2_DLQ_PREFIX: string
}

// No ERASURE_LEDGER_ACCESS_KEY_ID or _SECRET_ACCESS_KEY: on Azure the worker uses its managed identity.
@export()
@sealed()
@secure()
type workerSecrets = {
  VAULT_WRAP_PRIVATE_KEYS_JSON: string
  MESSAGE_HASH_KEY_B64: string
  ERASURE_LEDGER_KEYS_JSON: string
  R2_DLQ_ACCESS_KEY_ID: string
  R2_DLQ_SECRET_ACCESS_KEY: string
}

@export()
@sealed()
type registryAccess = {
  server: 'ghcr.io'
  username: string
}

@export()
@sealed()
type customDomain = {
  name: string
  certificateId: string
}
