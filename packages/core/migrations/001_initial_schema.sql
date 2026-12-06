-- Plantline initial schema.
-- Design rule: invariants that protect stock and history live in the database,
-- so no code path (including a future one) can break them.

CREATE TABLE users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text        NOT NULL,
  name          text        NOT NULL,
  password_hash text        NOT NULL,
  role          text        NOT NULL CHECK (role IN ('admin','sales','planner','warehouse','viewer')),
  is_active     boolean     NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

-- Server-side sessions: revocable, and only a hash of the token is stored.
CREATE TABLE sessions (
  token_hash text        PRIMARY KEY,
  user_id    integer     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE customers (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code         text          NOT NULL UNIQUE,
  name         text          NOT NULL,
  city         text          NOT NULL DEFAULT '',
  country      text          NOT NULL DEFAULT '',
  credit_limit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),
  is_active    boolean       NOT NULL DEFAULT true,
  created_at   timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE items (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sku             text          NOT NULL UNIQUE,
  name            text          NOT NULL,
  type            text          NOT NULL CHECK (type IN ('raw','semi','finished')),
  uom             text          NOT NULL,
  list_price      numeric(14,2) NOT NULL DEFAULT 0 CHECK (list_price >= 0),
  reorder_point   numeric(14,3) NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  reorder_qty     numeric(14,3) NOT NULL DEFAULT 0 CHECK (reorder_qty >= 0),
  lead_time_days  integer       NOT NULL DEFAULT 0 CHECK (lead_time_days >= 0),
  shelf_life_days integer       CHECK (shelf_life_days > 0),
  is_active       boolean       NOT NULL DEFAULT true,
  created_at      timestamptz   NOT NULL DEFAULT now()
);

CREATE TABLE bom_components (
  parent_item_id    integer       NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  component_item_id integer       NOT NULL REFERENCES items(id),
  qty_per           numeric(14,4) NOT NULL CHECK (qty_per > 0),
  PRIMARY KEY (parent_item_id, component_item_id),
  CHECK (parent_item_id <> component_item_id)
);
CREATE INDEX bom_component_idx ON bom_components (component_item_id);

CREATE SEQUENCE order_no_seq;
CREATE SEQUENCE work_order_no_seq;
CREATE SEQUENCE requisition_no_seq;
CREATE SEQUENCE shipment_no_seq;
CREATE SEQUENCE lot_no_seq;

CREATE TABLE sales_orders (
  id             integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_no       text        NOT NULL UNIQUE,
  customer_id    integer     NOT NULL REFERENCES customers(id),
  status         text        NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','confirmed','allocated','shipped','delivered','cancelled')),
  requested_date date        NOT NULL,
  customer_ref   text        NOT NULL DEFAULT '',
  notes          text        NOT NULL DEFAULT '',
  version        integer     NOT NULL DEFAULT 1,
  created_by     integer     REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  confirmed_at   timestamptz
);
CREATE INDEX sales_orders_status_date_idx ON sales_orders (status, requested_date);
CREATE INDEX sales_orders_customer_idx ON sales_orders (customer_id);
-- The same customer purchase order cannot be entered twice.
CREATE UNIQUE INDEX sales_orders_customer_ref_key ON sales_orders (customer_id, lower(customer_ref))
  WHERE customer_ref <> '' AND status <> 'cancelled';

CREATE TABLE sales_order_lines (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id   integer       NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
  line_no    integer       NOT NULL,
  item_id    integer       NOT NULL REFERENCES items(id),
  qty        numeric(14,3) NOT NULL CHECK (qty > 0),
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  UNIQUE (order_id, line_no),
  UNIQUE (order_id, item_id)
);
CREATE INDEX sales_order_lines_item_idx ON sales_order_lines (item_id);

CREATE TABLE production_orders (
  id                  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  wo_no               text          NOT NULL UNIQUE,
  item_id             integer       NOT NULL REFERENCES items(id),
  status              text          NOT NULL DEFAULT 'planned'
                      CHECK (status IN ('planned','released','completed','cancelled')),
  qty_planned         numeric(14,3) NOT NULL CHECK (qty_planned > 0),
  qty_good            numeric(14,3) CHECK (qty_good > 0),
  qty_scrap           numeric(14,3) CHECK (qty_scrap >= 0),
  due_date            date          NOT NULL,
  sales_order_line_id integer       REFERENCES sales_order_lines(id) ON DELETE SET NULL,
  source              text          NOT NULL CHECK (source IN ('manual','sales_order','planning')),
  created_at          timestamptz   NOT NULL DEFAULT now(),
  released_at         timestamptz,
  completed_at        timestamptz
);
CREATE INDEX production_orders_status_idx ON production_orders (status, due_date);
CREATE INDEX production_orders_item_idx ON production_orders (item_id);

CREATE TABLE purchase_requisitions (
  id                  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pr_no               text          NOT NULL UNIQUE,
  item_id             integer       NOT NULL REFERENCES items(id),
  status              text          NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open','ordered','received','cancelled')),
  qty                 numeric(14,3) NOT NULL CHECK (qty > 0),
  qty_received        numeric(14,3) CHECK (qty_received > 0),
  due_date            date          NOT NULL,
  supplier            text          NOT NULL DEFAULT '',
  sales_order_line_id integer       REFERENCES sales_order_lines(id) ON DELETE SET NULL,
  source              text          NOT NULL CHECK (source IN ('manual','sales_order','planning')),
  created_at          timestamptz   NOT NULL DEFAULT now(),
  received_at         timestamptz
);
CREATE INDEX purchase_requisitions_status_idx ON purchase_requisitions (status, due_date);
CREATE INDEX purchase_requisitions_item_idx ON purchase_requisitions (item_id);

CREATE TABLE lots (
  id                  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lot_number          text          NOT NULL UNIQUE,
  item_id             integer       NOT NULL REFERENCES items(id),
  source              text          NOT NULL CHECK (source IN ('opening','purchase','production')),
  supplier_lot        text          NOT NULL DEFAULT '',
  production_order_id integer       REFERENCES production_orders(id),
  produced_on         date          NOT NULL DEFAULT CURRENT_DATE,
  expires_on          date,
  -- Maintained by triggers below; application code never writes these two columns.
  qty_on_hand         numeric(14,3) NOT NULL DEFAULT 0,
  qty_reserved        numeric(14,3) NOT NULL DEFAULT 0,
  created_at          timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT lots_on_hand_non_negative  CHECK (qty_on_hand >= 0),
  CONSTRAINT lots_reserved_non_negative CHECK (qty_reserved >= 0),
  CONSTRAINT lots_no_over_reservation   CHECK (qty_reserved <= qty_on_hand)
);
CREATE INDEX lots_item_expiry_idx ON lots (item_id, expires_on) WHERE qty_on_hand > 0;
CREATE INDEX lots_production_order_idx ON lots (production_order_id);

CREATE TABLE stock_movements (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lot_id         integer       NOT NULL REFERENCES lots(id),
  type           text          NOT NULL CHECK (type IN
                 ('opening','purchase_receipt','production_receipt','production_issue','shipment','adjustment')),
  qty            numeric(14,3) NOT NULL CHECK (qty <> 0),
  reference_type text,
  reference_id   integer,
  note           text          NOT NULL DEFAULT '',
  user_id        integer       REFERENCES users(id),
  created_at     timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_lot_idx ON stock_movements (lot_id, id DESC);
CREATE INDEX stock_movements_reference_idx ON stock_movements (reference_type, reference_id);

CREATE TABLE reservations (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_line_id integer       NOT NULL REFERENCES sales_order_lines(id) ON DELETE CASCADE,
  lot_id        integer       NOT NULL REFERENCES lots(id),
  qty           numeric(14,3) NOT NULL CHECK (qty > 0),
  created_at    timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX reservations_line_idx ON reservations (order_line_id);
CREATE INDEX reservations_lot_idx ON reservations (lot_id);

CREATE TABLE shipments (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shipment_no  text        NOT NULL UNIQUE,
  order_id     integer     NOT NULL UNIQUE REFERENCES sales_orders(id),
  carrier      text        NOT NULL,
  tracking_no  text        NOT NULL DEFAULT '',
  shipped_on   date        NOT NULL DEFAULT CURRENT_DATE,
  delivered_on date,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shipment_lines (
  shipment_id   integer       NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  order_line_id integer       NOT NULL REFERENCES sales_order_lines(id),
  lot_id        integer       NOT NULL REFERENCES lots(id),
  qty           numeric(14,3) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (shipment_id, order_line_id, lot_id)
);
CREATE INDEX shipment_lines_lot_idx ON shipment_lines (lot_id);

-- Transactional outbox: events are committed together with the business change
-- and delivered to the ERP afterwards, so neither side can silently miss one.
CREATE TABLE outbox_events (
  seq             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id              uuid        NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  aggregate_type  text        NOT NULL,
  aggregate_id    integer     NOT NULL,
  event_type      text        NOT NULL,
  payload         jsonb       NOT NULL,
  status          text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','dead')),
  attempts        integer     NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  erp_reference   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE INDEX outbox_due_idx ON outbox_events (next_attempt_at) WHERE status = 'pending';
CREATE INDEX outbox_aggregate_idx ON outbox_events (aggregate_type, aggregate_id, seq);

CREATE TABLE audit_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     integer     REFERENCES users(id),
  action      text        NOT NULL,
  entity_type text        NOT NULL,
  entity_id   integer,
  details     jsonb       NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_entity_idx ON audit_log (entity_type, entity_id, id DESC);

CREATE TABLE job_runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job         text        NOT NULL,
  ok          boolean     NOT NULL,
  summary     jsonb       NOT NULL DEFAULT '{}',
  started_at  timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_runs_job_idx ON job_runs (job, id DESC);

CREATE TABLE idempotency_keys (
  user_id      integer     NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key          text        NOT NULL,
  request_hash text        NOT NULL,
  resource_id  integer,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- ---------------------------------------------------------------------------
-- Invariants
-- ---------------------------------------------------------------------------

-- A lot balance changes only by recording a movement in the ledger.
CREATE FUNCTION apply_stock_movement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE lots SET qty_on_hand = qty_on_hand + NEW.qty WHERE id = NEW.lot_id;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movements_apply AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();

-- A lot's reserved quantity follows its reservation rows.
CREATE FUNCTION apply_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE lots SET qty_reserved = qty_reserved + NEW.qty WHERE id = NEW.lot_id;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE lots SET qty_reserved = qty_reserved - OLD.qty WHERE id = OLD.lot_id;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'reservations are immutable: delete and insert instead';
END $$;
CREATE TRIGGER reservations_apply AFTER INSERT OR UPDATE OR DELETE ON reservations
  FOR EACH ROW EXECUTE FUNCTION apply_reservation();

-- History is append-only.
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ---------------------------------------------------------------------------
-- Reporting views
-- ---------------------------------------------------------------------------

-- One row per item: what we have, what is owed, and what is on the way.
CREATE VIEW item_positions AS
WITH stock AS (
  SELECT item_id,
         SUM(qty_on_hand) AS on_hand,
         SUM(qty_reserved) AS reserved,
         SUM(CASE WHEN expires_on <= CURRENT_DATE THEN qty_on_hand ELSE 0 END) AS expired,
         SUM(CASE WHEN expires_on IS NULL OR expires_on > CURRENT_DATE
                  THEN qty_on_hand - qty_reserved ELSE 0 END) AS available
  FROM lots GROUP BY item_id
),
order_demand AS (
  SELECT l.item_id, SUM(l.qty - COALESCE(r.qty, 0)) AS qty
  FROM sales_order_lines l
  JOIN sales_orders o ON o.id = l.order_id AND o.status = 'confirmed'
  LEFT JOIN LATERAL (SELECT SUM(qty) AS qty FROM reservations WHERE order_line_id = l.id) r ON true
  GROUP BY l.item_id
),
component_demand AS (
  SELECT b.component_item_id AS item_id, SUM(ROUND(p.qty_planned * b.qty_per, 3)) AS qty
  FROM production_orders p
  JOIN bom_components b ON b.parent_item_id = p.item_id
  WHERE p.status IN ('planned','released')
  GROUP BY b.component_item_id
),
supply AS (
  SELECT item_id, SUM(qty) AS qty FROM (
    SELECT item_id, qty_planned AS qty FROM production_orders WHERE status IN ('planned','released')
    UNION ALL
    SELECT item_id, qty FROM purchase_requisitions WHERE status IN ('open','ordered')
  ) s GROUP BY item_id
)
SELECT i.id AS item_id,
       COALESCE(s.on_hand, 0)    AS on_hand,
       COALESCE(s.reserved, 0)   AS reserved,
       COALESCE(s.expired, 0)    AS expired,
       COALESCE(s.available, 0)  AS available,
       COALESCE(od.qty, 0)       AS order_demand,
       COALESCE(cd.qty, 0)       AS component_demand,
       COALESCE(su.qty, 0)       AS incoming,
       COALESCE(s.available, 0) + COALESCE(su.qty, 0)
         - COALESCE(od.qty, 0) - COALESCE(cd.qty, 0) AS projected,
       EXISTS (SELECT 1 FROM bom_components b WHERE b.parent_item_id = i.id) AS has_bom
FROM items i
LEFT JOIN stock s             ON s.item_id = i.id
LEFT JOIN order_demand od     ON od.item_id = i.id
LEFT JOIN component_demand cd ON cd.item_id = i.id
LEFT JOIN supply su           ON su.item_id = i.id;

CREATE VIEW order_totals AS
SELECT order_id, SUM(ROUND(qty * unit_price, 2)) AS total, COUNT(*)::int AS line_count
FROM sales_order_lines GROUP BY order_id;
