import { createErpMock } from './app';

const port = Number(process.env.ERP_MOCK_PORT ?? 4000);
createErpMock(process.env.ERP_API_KEY ?? 'local-erp-key').listen(port, () =>
  console.log(`Mock ERP listening on port ${port}`),
);
