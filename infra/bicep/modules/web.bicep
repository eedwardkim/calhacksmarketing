import { customDomain as customDomainType, registryAccess } from '../types.bicep'

param location string
param name string
param environmentId string
param image string
param registry registryAccess
@secure()
param registryToken string
param minReplicas int
param customDomain customDomainType?
param settings object
@secure()
param secrets object

// Responses for /r/, landing pages and /incomplete are per person. The app marks them no-store, and
// Cloudflare needs bypass-cache rules for the same paths (docs/deploy/provision.md).
resource app 'Microsoft.App/containerApps@2025-01-01' = {
  name: name
  location: location
  properties: {
    environmentId: environmentId
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 3000
        allowInsecure: false
        customDomains: customDomain == null
          ? []
          : [{ name: customDomain!.name, certificateId: customDomain!.certificateId, bindingType: 'SniEnabled' }]
      }
      registries: [{ server: registry.server, username: registry.username, passwordSecretRef: 'registry-token' }]
      secrets: concat(
        [{ name: 'registry-token', value: registryToken }],
        map(items(secrets), secret => { name: toLower(replace(secret.key, '_', '-')), value: secret.value })
      )
    }
    template: {
      containers: [
        {
          name: 'web'
          image: image
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: concat(
            [
              { name: 'NODE_ENV', value: 'production' }
              { name: 'DB_POOL_MAX', value: '6' }
            ],
            map(items(settings), setting => { name: setting.key, value: string(setting.value) }),
            map(items(secrets), secret => { name: secret.key, secretRef: toLower(replace(secret.key, '_', '-')) })
          )
          probes: [
            // /api/health also checks the database. Only readiness may ask it: as a liveness probe, a short
            // database outage would restart every replica.
            { type: 'Startup', tcpSocket: { port: 3000 }, periodSeconds: 3, failureThreshold: 10 }
            { type: 'Liveness', tcpSocket: { port: 3000 }, periodSeconds: 30, failureThreshold: 3 }
            {
              type: 'Readiness'
              httpGet: { path: '/api/health', port: 3000 }
              periodSeconds: 10
              timeoutSeconds: 5
              failureThreshold: 3
            }
          ]
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: 2 // hard cap: 6 connections each
      }
    }
  }
}

output host string = app.properties.configuration.ingress.fqdn
