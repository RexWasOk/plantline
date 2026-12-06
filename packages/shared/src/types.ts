// Response shapes of the REST API. Dates are ISO strings; quantities and money are numbers.
import type {
  ItemType,
  OrderStatus,
  OutboxStatus,
  ProductionStatus,
  RequisitionStatus,
  Role,
} from './domain';

export interface Page<T> {
  rows: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface User {
  id: number;
  email: string;
  name: string;
  role: Role;
  isActive: boolean;
}

export interface Customer {
  id: number;
  code: string;
  name: string;
  city: string;
  country: string;
  creditLimit: number;
  isActive: boolean;
  /** Value of orders confirmed but not yet delivered. */
  exposure: number;
}

export interface ItemPosition {
  id: number;
  sku: string;
  name: string;
  type: ItemType;
  uom: string;
  listPrice: number;
  reorderPoint: number;
  reorderQty: number;
  leadTimeDays: number;
  shelfLifeDays: number | null;
  isActive: boolean;
  onHand: number;
  reserved: number;
  expired: number;
  available: number;
  orderDemand: number;
  componentDemand: number;
  incoming: number;
  projected: number;
  hasBom: boolean;
}

export interface Lot {
  id: number;
  lotNumber: string;
  itemId: number;
  sku: string;
  uom: string;
  source: 'opening' | 'purchase' | 'production';
  supplierLot: string;
  producedOn: string;
  expiresOn: string | null;
  qtyOnHand: number;
  qtyReserved: number;
}

export interface Movement {
  id: number;
  lotNumber: string;
  type: string;
  qty: number;
  note: string;
  userName: string | null;
  createdAt: string;
}

export interface BomComponent {
  itemId: number;
  sku: string;
  name: string;
  uom: string;
  qtyPer: number;
  available: number;
}

export interface ItemDetail extends ItemPosition {
  components: BomComponent[];
  lots: Lot[];
  movements: Movement[];
}

export interface OrderSummary {
  id: number;
  orderNo: string;
  customerId: number;
  customerName: string;
  status: OrderStatus;
  requestedDate: string;
  customerRef: string;
  total: number;
  lineCount: number;
  /** True when the requested date is near or past and the goods have not shipped. */
  atRisk: boolean;
}

export interface OrderLine {
  id: number;
  lineNo: number;
  itemId: number;
  sku: string;
  name: string;
  uom: string;
  qty: number;
  unitPrice: number;
  reservedQty: number;
  reservations: { lotNumber: string; qty: number; expiresOn: string | null }[];
  supply: { kind: 'production' | 'requisition'; id: number; number: string; status: string }[];
}

export interface Shipment {
  shipmentNo: string;
  carrier: string;
  trackingNo: string;
  shippedOn: string;
  deliveredOn: string | null;
  lines: { sku: string; lotNumber: string; qty: number }[];
}

export interface HistoryEntry {
  id: number;
  action: string;
  entityType: string;
  entityId: number | null;
  userName: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface OutboxEvent {
  seq: number;
  id: string;
  eventType: string;
  aggregateType: string;
  aggregateId: number;
  status: OutboxStatus;
  attempts: number;
  lastError: string | null;
  erpReference: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface OrderDetail extends OrderSummary {
  notes: string;
  version: number;
  createdByName: string | null;
  createdAt: string;
  lines: OrderLine[];
  shipment: Shipment | null;
  history: HistoryEntry[];
  integration: OutboxEvent[];
}

export interface ProductionOrder {
  id: number;
  woNo: string;
  itemId: number;
  sku: string;
  itemName: string;
  uom: string;
  status: ProductionStatus;
  qtyPlanned: number;
  qtyGood: number | null;
  qtyScrap: number | null;
  dueDate: string;
  source: string;
  salesOrderId: number | null;
  salesOrderNo: string | null;
}

export interface ProductionDetail extends ProductionOrder {
  components: { sku: string; name: string; uom: string; required: number; available: number }[];
  outputLot: string | null;
}

export interface Requisition {
  id: number;
  prNo: string;
  itemId: number;
  sku: string;
  itemName: string;
  uom: string;
  status: RequisitionStatus;
  qty: number;
  qtyReceived: number | null;
  dueDate: string;
  supplier: string;
  source: string;
  salesOrderId: number | null;
  salesOrderNo: string | null;
}

export interface PlanningSuggestion {
  itemId: number;
  sku: string;
  name: string;
  uom: string;
  kind: 'production' | 'requisition';
  qty: number;
  dueDate: string;
  projected: number;
  reorderPoint: number;
}

export interface TraceNode {
  lotId: number;
  lotNumber: string;
  sku: string;
  itemName: string;
  uom: string;
  supplierLot: string;
  source: string;
  /** Quantity that flowed between this node and its parent. */
  qty: number | null;
  workOrder: string | null;
  children: TraceNode[];
}

export interface TraceResult {
  lot: TraceNode;
  /** What went into the lot. */
  upstream: TraceNode[];
  /** What the lot went into. */
  downstream: TraceNode[];
  /** Every customer who received this lot or something made from it. */
  affectedShipments: {
    shipmentNo: string;
    orderId: number;
    orderNo: string;
    customerName: string;
    lotNumber: string;
    uom: string;
    qty: number;
    shippedOn: string;
  }[];
}

export interface Dashboard {
  openOrders: number;
  openOrderValue: number;
  atRiskOrders: OrderSummary[];
  onTimeDeliveryPct: number | null;
  lowStockCount: number;
  lowStock: ItemPosition[];
  expiringLots: Lot[];
  openProduction: number;
  openRequisitions: number;
  erpPending: number;
  erpDead: number;
  ordersByStatus: { status: OrderStatus; count: number }[];
  weeklyShipments: { weekStart: string; count: number; value: number }[];
}

export interface ImportResult {
  dryRun: boolean;
  orders: { customerCode: string; customerRef: string; lines: number; orderNo?: string }[];
  errors: { row: number; message: string }[];
}

export interface JobRun {
  id: number;
  job: string;
  ok: boolean;
  summary: Record<string, unknown>;
  startedAt: string;
  finishedAt: string;
}
