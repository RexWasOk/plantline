// Plantline on Azure: App Service (API and web), Azure Functions Flex Consumption (jobs),
// PostgreSQL Flexible Server, Key Vault, Application Insights.
// Sized for a pilot. See docs/deployment.md for what to harden before production use.
targetScope = 'resourceGroup'

@description('Short prefix for resource names.')
@maxLength(10)
param namePrefix string = 'plantline'

param location string = resourceGroup().location

@secure()
@minLength(12)
@description('PostgreSQL administrator password. Use letters and digits: it is embedded in a URL.')
param databasePassword string

@secure()
param erpApiKey string

@description('Base URL of the ERP that receives events.')
param erpBaseUrl string

var suffix = uniqueString(resourceGroup().id)
var dbUser = 'plantlineadmin'
var dbName = 'plantline'
var secretsUserRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '4633458b-17de-408a-b874-0445c86b69e6')
var blobOwnerRole = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b')

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${namePrefix}-logs-${suffix}'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = {
  name: '${namePrefix}-insights-${suffix}'
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
  }
}

resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: '${namePrefix}-db-${suffix}'
  location: location
  sku: { name: 'Standard_B1ms', tier: 'Burstable' }
  properties: {
    version: '16'
    administratorLogin: dbUser
    administratorLoginPassword: databasePassword
    storage: { storageSizeGB: 32 }
    backup: { backupRetentionDays: 7, geoRedundantBackup: 'Disabled' }
    highAvailability: { mode: 'Disabled' }
  }

  resource database 'databases' = {
    name: dbName
  }

  // The special 0.0.0.0 rule admits Azure services only, not the public internet.
  resource azureServices 'firewallRules' = {
    name: 'AllowAzureServices'
    properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-${take(suffix, 18)}'
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: { family: 'A', name: 'standard' }
    enableRbacAuthorization: true
  }

  resource databaseUrl 'secrets' = {
    name: 'database-url'
    properties: {
      value: 'postgres://${dbUser}:${databasePassword}@${postgres.properties.fullyQualifiedDomainName}:5432/${dbName}'
    }
  }

  resource erpKey 'secrets' = {
    name: 'erp-api-key'
    properties: { value: erpApiKey }
  }
}

// Settings shared by the web app and the functions. Secrets are Key Vault references.
var sharedSettings = [
  { name: 'DATABASE_URL', value: '@Microsoft.KeyVault(SecretUri=${vault::databaseUrl.properties.secretUri})' }
  { name: 'DATABASE_SSL', value: 'true' }
  { name: 'PLANT_TIMEZONE', value: 'Asia/Kolkata' }
  { name: 'ERP_BASE_URL', value: erpBaseUrl }
  { name: 'ERP_API_KEY', value: '@Microsoft.KeyVault(SecretUri=${vault::erpKey.properties.secretUri})' }
  { name: 'APPLICATIONINSIGHTS_CONNECTION_STRING', value: insights.properties.ConnectionString }
]

resource webPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: '${namePrefix}-plan-${suffix}'
  location: location
  kind: 'linux'
  sku: { name: 'B1' }
  properties: { reserved: true }
}

resource web 'Microsoft.Web/sites@2024-04-01' = {
  name: '${namePrefix}-web-${suffix}'
  location: location
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: webPlan.id
    httpsOnly: true
    siteConfig: {
      linuxFxVersion: 'NODE|22-lts'
      appCommandLine: 'node api/server.js'
      alwaysOn: true
      minTlsVersion: '1.2'
      ftpsState: 'Disabled'
      healthCheckPath: '/ready'
      appSettings: concat(sharedSettings, [
        { name: 'NODE_ENV', value: 'production' }
        { name: 'COOKIE_SECURE', value: 'true' }
        { name: 'TRUST_PROXY', value: '1' }
        { name: 'JOBS_MODE', value: 'off' }
        { name: 'DEMO_MODE', value: 'false' }
        { name: 'SCM_DO_BUILD_DURING_DEPLOYMENT', value: 'false' }
      ])
    }
  }
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'st${take(suffix, 20)}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobs 'blobServices' = {
    name: 'default'

    resource deployments 'containers' = {
      name: 'deployments'
    }
  }
}

resource functionPlan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: '${namePrefix}-fnplan-${suffix}'
  location: location
  kind: 'functionapp'
  sku: { tier: 'FlexConsumption', name: 'FC1' }
  properties: { reserved: true }
}

resource functions 'Microsoft.Web/sites@2024-04-01' = {
  name: '${namePrefix}-fn-${suffix}'
  location: location
  kind: 'functionapp,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: functionPlan.id
    httpsOnly: true
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}deployments'
          authentication: { type: 'SystemAssignedIdentity' }
        }
      }
      // Jobs are short and safe to overlap, but the small database allows only about 50 connections and each instance opens up to 3: keep scale-out low.
      scaleAndConcurrency: { maximumInstanceCount: 2, instanceMemoryMB: 2048 }
      runtime: { name: 'node', version: '22' }
    }
    siteConfig: {
      minTlsVersion: '1.2'
      appSettings: concat(sharedSettings, [
        { name: 'AzureWebJobsStorage__accountName', value: storage.name }
      ])
    }
  }
}

resource webSecretAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, web.id, secretsUserRole)
  scope: vault
  properties: {
    principalId: web.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: secretsUserRole
  }
}

resource functionSecretAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, functions.id, secretsUserRole)
  scope: vault
  properties: {
    principalId: functions.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: secretsUserRole
  }
}

resource functionStorageAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, functions.id, blobOwnerRole)
  scope: storage
  properties: {
    principalId: functions.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: blobOwnerRole
  }
}

output webAppName string = web.name
output functionAppName string = functions.name
output webUrl string = 'https://${web.properties.defaultHostName}'
