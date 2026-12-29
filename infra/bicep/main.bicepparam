using 'main.bicep'

// Every value comes from the operator's shell, so nothing environment-specific is ever committed. A variable
// without a default stops the deployment when it is missing. List: docs/deploy/provision.md

param deployApps = bool(readEnvironmentVariable('DEPLOY_APPS', 'true'))
param webImage = readEnvironmentVariable('WEB_IMAGE')
param workerImage = readEnvironmentVariable('WORKER_IMAGE')
param registryUsername = readEnvironmentVariable('GHCR_USERNAME')
param registryToken = readEnvironmentVariable('GHCR_READ_TOKEN')

param webMinReplicas = int(readEnvironmentVariable('WEB_MIN_REPLICAS', '0'))
param webCustomDomain = readEnvironmentVariable('WEB_HOSTNAME', '') == ''
  ? null
  : {
      name: readEnvironmentVariable('WEB_HOSTNAME', '')
      certificateId: readEnvironmentVariable('WEB_CERTIFICATE_ID', '')
    }

param postgresServerName = readEnvironmentVariable('PG_SERVER_NAME', '') == ''
  ? null
  : readEnvironmentVariable('PG_SERVER_NAME', '')
param postgresAdminPassword = readEnvironmentVariable('PG_ADMIN_PASSWORD')
param appWebDbPassword = readEnvironmentVariable('APP_WEB_DB_PASSWORD')
param appWorkerDbPassword = readEnvironmentVariable('APP_WORKER_DB_PASSWORD')
param operatorIpAddress = readEnvironmentVariable('OPERATOR_IP', '') == ''
  ? null
  : readEnvironmentVariable('OPERATOR_IP', '')

param ledgerPolicyLocked = bool(readEnvironmentVariable('LEDGER_POLICY_LOCKED', 'false'))
param budgetContactEmails = split(readEnvironmentVariable('BUDGET_CONTACT_EMAILS'), ',')
param budgetStartDate = readEnvironmentVariable('BUDGET_START_DATE')

param webVariables = {
  BETTER_AUTH_URL: readEnvironmentVariable('BETTER_AUTH_URL')
  GOOGLE_CLIENT_ID: readEnvironmentVariable('GOOGLE_CLIENT_ID')
  VAULT_WRAP_PUBLIC_KEY_B64: readEnvironmentVariable('VAULT_WRAP_PUBLIC_KEY_B64')
  VAULT_WRAP_PUBLIC_KID: int(readEnvironmentVariable('VAULT_WRAP_PUBLIC_KID'))
  REGISTRY_SIGNING_KID: int(readEnvironmentVariable('REGISTRY_SIGNING_KID'))
  INCOMPLETE_ORIGIN_URL: readEnvironmentVariable('INCOMPLETE_ORIGIN_URL')
  INCOMPLETE_ALLOWED_ORG_ID: readEnvironmentVariable('INCOMPLETE_ALLOWED_ORG_ID', '')
  INCOMPLETE_ALLOWED_CONNECTION_ID: readEnvironmentVariable('INCOMPLETE_ALLOWED_CONNECTION_ID', '')
  INCOMPLETE_ASSERTION_KID: readEnvironmentVariable('INCOMPLETE_ASSERTION_KID')
  CLOUDFLARE_ACCOUNT_ID: readEnvironmentVariable('CLOUDFLARE_ACCOUNT_ID')
  CLOUDFLARE_KV_NAMESPACE_ID: readEnvironmentVariable('CLOUDFLARE_KV_NAMESPACE_ID')
}

param webSecretValues = {
  BETTER_AUTH_SECRET: readEnvironmentVariable('BETTER_AUTH_SECRET')
  GOOGLE_CLIENT_SECRET: readEnvironmentVariable('GOOGLE_CLIENT_SECRET')
  INGEST_HMAC_KEYS_JSON: readEnvironmentVariable('INGEST_HMAC_KEYS_JSON')
  REGISTRY_SIGNING_PRIVATE_KEY_B64: readEnvironmentVariable('REGISTRY_SIGNING_PRIVATE_KEY_B64')
  CLICK_REF_EDGE_KEYS_JSON: readEnvironmentVariable('CLICK_REF_EDGE_KEYS_JSON')
  CLICK_REF_ORIGIN_KEYS_JSON: readEnvironmentVariable('CLICK_REF_ORIGIN_KEYS_JSON')
  MESSAGE_HASH_KEY_B64: readEnvironmentVariable('MESSAGE_HASH_KEY_B64')
  ERASURE_LEDGER_KEYS_JSON: readEnvironmentVariable('ERASURE_LEDGER_KEYS_JSON')
  EDGE_INGEST_BEARER_TOKEN: readEnvironmentVariable('EDGE_INGEST_BEARER_TOKEN')
  EDGE_INGEST_HMAC_SECRET: readEnvironmentVariable('EDGE_INGEST_HMAC_SECRET')
  CLOUDFLARE_API_TOKEN: readEnvironmentVariable('CLOUDFLARE_API_TOKEN')
  INCOMPLETE_SERVICE_TOKEN: readEnvironmentVariable('INCOMPLETE_SERVICE_TOKEN')
  INCOMPLETE_ASSERTION_PRIVATE_KEY_B64: readEnvironmentVariable('INCOMPLETE_ASSERTION_PRIVATE_KEY_B64')
}

param workerVariables = {
  VAULT_WRAP_PUBLIC_KEY_B64: readEnvironmentVariable('VAULT_WRAP_PUBLIC_KEY_B64')
  VAULT_WRAP_PUBLIC_KID: int(readEnvironmentVariable('VAULT_WRAP_PUBLIC_KID'))
  R2_DLQ_BUCKET: readEnvironmentVariable('R2_DLQ_BUCKET')
  R2_DLQ_ENDPOINT: readEnvironmentVariable('R2_DLQ_ENDPOINT')
  R2_DLQ_PREFIX: readEnvironmentVariable('R2_DLQ_PREFIX')
}

param workerSecretValues = {
  VAULT_WRAP_PRIVATE_KEYS_JSON: readEnvironmentVariable('VAULT_WRAP_PRIVATE_KEYS_JSON')
  MESSAGE_HASH_KEY_B64: readEnvironmentVariable('MESSAGE_HASH_KEY_B64')
  ERASURE_LEDGER_KEYS_JSON: readEnvironmentVariable('ERASURE_LEDGER_KEYS_JSON')
  R2_DLQ_ACCESS_KEY_ID: readEnvironmentVariable('R2_DLQ_ACCESS_KEY_ID')
  R2_DLQ_SECRET_ACCESS_KEY: readEnvironmentVariable('R2_DLQ_SECRET_ACCESS_KEY')
}
