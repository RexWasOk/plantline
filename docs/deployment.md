# Deploying to Azure

> The template compiles with the Bicep CLI, but it has not been deployed to a live subscription.
> Expect to adjust region availability, quotas or permissions on the first run.

## What is created

App Service (Linux B1), Azure Functions (Flex Consumption), PostgreSQL Flexible Server (B1ms),
Key Vault, Storage, Application Insights and Log Analytics. B1 App Service and PostgreSQL bill by
the hour even when idle; check the Azure pricing calculator and delete the resource group when you
are done.

## One-time setup

```bash
az group create -n plantline-rg -l centralindia
az ad app create --display-name plantline-deploy        # note appId
az ad sp create --id <appId>
az role assignment create --assignee <appId> --role Owner \
  --scope $(az group show -n plantline-rg --query id -o tsv)
```

`Owner` on this one resource group is needed because the template creates role assignments.

Add a federated credential to the app registration with issuer
`https://token.actions.githubusercontent.com`, audience `api://AzureADTokenExchange` and subject
`repo:<you>/<repo>:environment:production`.

In GitHub, create the environment `production` with:

| Kind     | Name                                                                                                  |
| -------- | ----------------------------------------------------------------------------------------------------- |
| Variable | `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, `ERP_BASE_URL` |
| Secret   | `DB_ADMIN_PASSWORD` (letters and digits, 16+), `ERP_API_KEY`                                          |

Then run **Actions → Deploy to Azure**.

## After the first deployment

1. Open the web app's SSH console and create the first administrator:
   ```bash
   cd /home/site/wwwroot
   ADMIN_EMAIL=you@company.com ADMIN_PASSWORD='...' node api/create-admin.js
   ```
2. If settings show unresolved Key Vault references, wait for the role assignment to propagate and
   restart the apps.

## The ERP

`ERP_BASE_URL` must point to something that accepts `POST /api/v1/documents`. For a demo, host
`dist/erp-mock/server.js` anywhere reachable over HTTPS with the same `ERP_API_KEY`. Without one,
events queue, fail and can be retried later.

## Before real production use

- Private networking for the database instead of the "Azure services" firewall rule.
- A least-privilege database role instead of the administrator login; run migrations separately.
- Microsoft Entra ID sign-in.
- Zone redundancy, longer backup retention, a restore drill, alerts.
