// Stand-in for an ERP such as SAP S/4HANA: accepts business events, returns document numbers,
// honours idempotency keys and can be told to fail so the retry path can be exercised.
import express from 'express';

/** Event type to the SAP-style document it would become, with its number range. */
const DOCUMENTS: Record<string, { type: string; range: number }> = {
  'sales_order.confirmed': { type: 'ORDERS05 sales order', range: 4_500_000_000 },
  'sales_order.cancelled': { type: 'ORDCHG sales order change', range: 4_600_000_000 },
  'shipment.posted': { type: 'DESADV outbound delivery', range: 8_000_000_000 },
  'delivery.confirmed': { type: 'STPPOD proof of delivery', range: 8_100_000_000 },
  'production.completed': { type: 'MBGMCR production confirmation', range: 5_000_000_000 },
  'goods.received': { type: 'MBGMCR goods receipt', range: 5_100_000_000 },
};

export type Mode = 'up' | 'down' | 'reject';

export interface ErpDocument {
  documentNumber: string;
  documentType: string;
  idempotencyKey: string;
  eventType: string;
  payload: unknown;
  receivedAt: string;
}

export function createErpMock(apiKey: string) {
  const documents = new Map<string, ErpDocument>();
  let mode: Mode = 'up';
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.get('/health', (_req, res) => void res.json({ status: 'ok', mode }));

  app.use((req, res, next) => {
    if (req.get('x-api-key') !== apiKey) return void res.status(401).json({ error: 'bad api key' });
    next();
  });
  app.post('/admin/mode', (req, res) => {
    const wanted = req.body?.mode;
    if (!['up', 'down', 'reject'].includes(wanted)) return void res.status(400).end();
    mode = wanted as Mode;
    res.json({ mode });
  });
  app.get('/api/v1/documents', (_req, res) => void res.json([...documents.values()]));
  app.post('/api/v1/documents', (req, res) => {
    if (mode === 'down') return void res.status(503).json({ error: 'maintenance window' });
    const key = req.get('idempotency-key');
    const kind = DOCUMENTS[req.body?.eventType];
    if (mode === 'reject' || !key || !kind) {
      return void res.status(422).json({ error: 'document rejected' });
    }
    const existing = documents.get(key);
    if (existing) return void res.json({ documentNumber: existing.documentNumber });
    const document: ErpDocument = {
      documentNumber: String(kind.range + documents.size + 1),
      documentType: kind.type,
      idempotencyKey: key,
      eventType: req.body.eventType,
      payload: req.body.payload,
      receivedAt: new Date().toISOString(),
    };
    documents.set(key, document);
    res.status(201).json({ documentNumber: document.documentNumber });
  });
  return app;
}
