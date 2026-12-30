// External erasure_ledger (V3 §5.1, §5.4): append-only and outside everything a PostgreSQL restore rewinds.
param location string
@minValue(65)
param retentionDays int
param policyLocked bool

var containerName = 'erasure-ledger'

resource account 'Microsoft.Storage/storageAccounts@2024-01-01' = {
  name: 'wgledger${uniqueString(resourceGroup().id)}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    accessTier: 'Hot'
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false // Entra ID only: an account key could bypass the role below
  }

  resource blobs 'blobServices' = {
    name: 'default'
    properties: { isVersioningEnabled: true }

    resource container 'containers' = {
      name: containerName
      properties: {
        publicAccess: 'None'
        immutableStorageWithVersioning: { enabled: true }
      }

      // Default retention of every new version. ARM always creates it unlocked, and an owner can still delete
      // an unlocked policy. Locking is a one-way manual step: docs/deploy/erasure-ledger-restore.md
      resource policy 'immutabilityPolicies' = if (!policyLocked) {
        name: 'default'
        properties: {
          immutabilityPeriodSinceCreationInDays: retentionDays
          allowProtectedAppendWrites: false
        }
      }
    }
  }
}

resource deleteLock 'Microsoft.Authorization/locks@2020-05-01' = {
  scope: account
  name: 'erasure-ledger'
  properties: { level: 'CanNotDelete', notes: 'Needed to replay erasures after a database restore.' }
}

// add/action creates a new blob but cannot overwrite one, which blobs/write would allow.
resource appendRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'erasure-ledger-append')
  properties: {
    roleName: 'Erasure ledger append (${uniqueString(resourceGroup().id)})'
    description: 'Read and create blobs. No overwrite, no delete.'
    type: 'CustomRole'
    assignableScopes: [resourceGroup().id]
    permissions: [
      {
        actions: []
        notActions: []
        dataActions: [
          'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read'
          'Microsoft.Storage/storageAccounts/blobServices/containers/blobs/add/action'
        ]
        notDataActions: []
      }
    ]
  }
}

output accountName string = account.name
output containerName string = account::blobs::container.name
output appendRoleDefinitionId string = appendRole.id
@description('Location only. web gets it as well, but no identity and no credential.')
output settings object = {
  ERASURE_LEDGER_BACKEND: 'azure_blob'
  ERASURE_LEDGER_AUTH_MODE: 'managed_identity'
  ERASURE_LEDGER_CONTAINER: containerName
  ERASURE_LEDGER_ACCOUNT_URL: account.properties.primaryEndpoints.blob
}
