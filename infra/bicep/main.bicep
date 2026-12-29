// Production pilot (V3 §10) in one resource group. Sizes are fixed on purpose: they carry the connection
// and cost budgets. Order of deployment and database bootstrap: docs/deploy/provision.md
//
// PostgreSQL connections: web 6 x 2 + worker (4 + 1) x 2 + migrator 1 + admin 2 = 25 of 35.
targetScope = 'resourceGroup'

import { customDomain, webSecrets, webSettings, workerSecrets, workerSettings } from 'types.bicep'

param location string = resourceGroup().location
param namePrefix string = 'waggle'

@description('False for the first deployment only: roles and schema are created on the server it makes.')
param deployApps bool = true

@description('ghcr.io/<owner>/waggle-web:<git-sha>')
param webImage string
@description('ghcr.io/<owner>/waggle-worker:<git-sha>')
param workerImage string
param registryUsername string
@secure()
param registryToken string

@description('1 during a program, 0 off-season.')
@allowed([0, 1])
param webMinReplicas int = 0
param webCustomDomain customDomain?

param webVariables webSettings
param webSecretValues webSecrets
param workerVariables workerSettings
param workerSecretValues workerSecrets

@description('Only after a point-in-time restore, which always creates a new server: the name of that server.')
param postgresServerName string?
param postgresAdminLogin string = 'waggle_admin'
@secure()
@minLength(24)
param postgresAdminPassword string
@description('URL-safe characters only, like every password that is part of a connection URL.')
@secure()
@minLength(24)
param appWebDbPassword string
@secure()
@minLength(24)
param appWorkerDbPassword string
@minValue(7)
@maxValue(35)
param backupRetentionDays int = 7
@description('One IPv4 address that may reach PostgreSQL for operator work.')
param operatorIpAddress string?

@description('Set after the ledger policy was locked by hand. A locked policy can only be extended, not redeployed.')
param ledgerPolicyLocked bool = false

param budgetContactEmails string[]
@description('First day of a month as yyyy-MM-dd. Keep the first value on later deployments.')
param budgetStartDate string

var databaseName = 'waggle' // created by scripts/bootstrap-roles.mjs, so that migrator owns it

// --- logs and compute environment ------------------------------------------------------------------

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${namePrefix}-logs'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 31
    workspaceCapping: { dailyQuotaGb: json('0.1') } // 100 MB a day; ingestion then stops until the next day
  }
}

resource environmentApps 'Microsoft.App/managedEnvironments@2025-01-01' = {
  name: '${namePrefix}-env'
  location: location
  properties: {
    zoneRedundant: false
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

// --- PostgreSQL ------------------------------------------------------------------------------------

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: postgresServerName ?? '${namePrefix}-pg-${uniqueString(resourceGroup().id)}'
  location: location
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: postgresAdminLogin
    administratorLoginPassword: postgresAdminPassword
    storage: { storageSizeGB: 32, autoGrow: 'Disabled' } // storage can never shrink again
    highAvailability: { mode: 'Disabled' }
    backup: { backupRetentionDays: backupRetentionDays, geoRedundantBackup: 'Disabled' }
    network: { publicNetworkAccess: 'Enabled' }
  }

  // 0.0.0.0 stands for "any Azure address", also of other customers. Container Apps has no fixed outbound
  // address without a VNet, which v1 excludes, so TLS and the role passwords are the actual barrier.
  resource azureServices 'firewallRules' = {
    name: 'azure-services'
    properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
  }

  resource operator 'firewallRules' = if (operatorIpAddress != null) {
    name: 'operator'
    dependsOn: [azureServices]
    properties: { startIpAddress: operatorIpAddress!, endIpAddress: operatorIpAddress! }
  }
}

var databaseLocation = '${postgres.properties.fullyQualifiedDomainName}:5432/${databaseName}?sslmode=verify-full'

// --- erasure ledger, web, worker -------------------------------------------------------------------

module ledger 'modules/ledger.bicep' = {
  params: {
    location: location
    // Entries must outlive every backup that could bring an erased person back (V3 §5.4).
    retentionDays: max(backupRetentionDays + 30, 65)
    policyLocked: ledgerPolicyLocked
  }
}

module web 'modules/web.bicep' = if (deployApps) {
  params: {
    location: location
    name: '${namePrefix}-web'
    environmentId: environmentApps.id
    image: webImage
    registry: { server: 'ghcr.io', username: registryUsername }
    registryToken: registryToken
    minReplicas: webMinReplicas
    customDomain: webCustomDomain
    settings: union(webVariables, ledger.outputs.settings)
    secrets: union(webSecretValues, {
      DATABASE_URL: 'postgresql://app_web:${appWebDbPassword}@${databaseLocation}'
    })
  }
}

module worker 'modules/worker.bicep' = if (deployApps) {
  params: {
    location: location
    name: '${namePrefix}-worker'
    environmentId: environmentApps.id
    image: workerImage
    registry: { server: 'ghcr.io', username: registryUsername }
    registryToken: registryToken
    settings: union(workerVariables, ledger.outputs.settings)
    secrets: union(workerSecretValues, {
      WORKER_DATABASE_URL: 'postgresql://app_worker:${appWorkerDbPassword}@${databaseLocation}'
    })
    ledgerAccountName: ledger.outputs.accountName
    ledgerContainerName: ledger.outputs.containerName
    ledgerRoleDefinitionId: ledger.outputs.appendRoleDefinitionId
  }
}

// --- cost alerts -----------------------------------------------------------------------------------

// Two budgets, because one accepts at most five notifications. A budget sends mail; it stops nothing.
resource budgets 'Microsoft.Consumption/budgets@2023-11-01' = [
  for thresholdType in ['Actual', 'Forecasted']: {
    name: '${namePrefix}-monthly-${toLower(thresholdType)}'
    properties: {
      category: 'Cost'
      amount: 40
      timeGrain: 'Monthly'
      timePeriod: { startDate: budgetStartDate }
      notifications: toObject([50, 80, 100], percent => '${thresholdType}_${percent}', percent => {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: percent
        thresholdType: thresholdType
        contactEmails: budgetContactEmails
      })
    }
  }
]

output postgresHost string = postgres.properties.fullyQualifiedDomainName
output ledgerAccountName string = ledger.outputs.accountName
output webHost string? = web.?outputs.host
