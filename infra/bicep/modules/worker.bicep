import { registryAccess } from '../types.bicep'

param location string
param name string
param environmentId string
param image string
param registry registryAccess
@secure()
param registryToken string
param settings object
@secure()
param secrets object
param ledgerAccountName string
param ledgerContainerName string
param ledgerRoleDefinitionId string

// One pass over the queue every five minutes. A run is killed after 240 s, before the next one starts, and
// is never retried: the next schedule picks up what is left.
resource job 'Microsoft.App/jobs@2025-01-01' = {
  name: name
  location: location
  identity: { type: 'SystemAssigned' }
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Schedule'
      scheduleTriggerConfig: {
        cronExpression: '*/5 * * * *'
        parallelism: 1
        replicaCompletionCount: 1
      }
      replicaTimeout: 240
      replicaRetryLimit: 0
      registries: [{ server: registry.server, username: registry.username, passwordSecretRef: 'registry-token' }]
      secrets: concat(
        [{ name: 'registry-token', value: registryToken }],
        map(items(secrets), secret => { name: toLower(replace(secret.key, '_', '-')), value: secret.value })
      )
    }
    template: {
      containers: [
        {
          name: 'worker'
          image: image
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: concat(
            [
              { name: 'NODE_ENV', value: 'production' }
              { name: 'WORKER_POOL_MAX', value: '4' }
            ],
            map(items(settings), setting => { name: setting.key, value: string(setting.value) }),
            map(items(secrets), secret => { name: secret.key, secretRef: toLower(replace(secret.key, '_', '-')) })
          )
        }
      ]
    }
  }
}

resource ledgerContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2024-01-01' existing = {
  name: '${ledgerAccountName}/default/${ledgerContainerName}'
}

resource ledgerAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: ledgerContainer
  name: guid(ledgerContainer.id, name, ledgerRoleDefinitionId)
  properties: {
    roleDefinitionId: ledgerRoleDefinitionId
    principalId: job.identity.principalId
    principalType: 'ServicePrincipal'
  }
}
