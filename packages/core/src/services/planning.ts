import { round3, type PlanningSuggestion } from '@plantline/shared';
import { many, one, type Db, type Tx } from '../db/pool';
import { audit, lockSupply, type Actor } from './context';
import { createSupply } from './supply';

/**
 * Items ordered by BOM depth: a parent is always planned before its components, so the demand a
 * new work order creates is visible when the component's turn comes (low-level coding).
 */
async function planningSequence(tx: Tx): Promise<number[]> {
  const rows = await many<{ id: number }>(
    tx,
    `WITH RECURSIVE depth(id, level) AS (
       SELECT id, 0 FROM items
       UNION ALL
       SELECT b.component_item_id, d.level + 1
       FROM bom_components b JOIN depth d ON d.id = b.parent_item_id
       WHERE d.level < 20
     )
     SELECT i.id FROM items i JOIN depth d ON d.id = i.id
     WHERE i.is_active GROUP BY i.id ORDER BY MAX(d.level), i.id`,
  );
  return rows.map((r) => r.id);
}

async function plan(tx: Tx, actor: Actor, preview: boolean): Promise<PlanningSuggestion[]> {
  await lockSupply(tx);
  const result: PlanningSuggestion[] = [];
  for (const itemId of await planningSequence(tx)) {
    const row = await one<{
      sku: string;
      name: string;
      uom: string;
      reorderPoint: number;
      reorderQty: number;
      projected: number;
      dueDate: string;
    }>(
      tx,
      `SELECT i.sku, i.name, i.uom, i.reorder_point, i.reorder_qty, p.projected,
              CURRENT_DATE + i.lead_time_days AS due_date
       FROM items i JOIN item_positions p ON p.item_id = i.id WHERE i.id = $1`,
      [itemId],
    );
    if (!row || row.projected >= row.reorderPoint) continue;
    const qty = round3(Math.max(row.reorderQty, row.reorderPoint - row.projected));
    const supply = await createSupply(tx, actor, {
      itemId,
      qty,
      dueDate: row.dueDate,
      source: 'planning',
      preview,
    });
    result.push({
      itemId,
      sku: row.sku,
      name: row.name,
      uom: row.uom,
      kind: supply.kind,
      qty,
      dueDate: row.dueDate,
      projected: row.projected,
      reorderPoint: row.reorderPoint,
    });
  }
  return result;
}

/**
 * Material requirements planning. A preview runs the exact same code and rolls back,
 * so what a planner approves is what the run will do. Running twice creates nothing new.
 */
export async function runPlanning(
  db: Db,
  actor: Actor,
  options: { dryRun: boolean },
): Promise<PlanningSuggestion[]> {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const suggestions = await plan(tx, actor, options.dryRun);
    if (options.dryRun) {
      await tx.query('ROLLBACK');
    } else {
      await audit(tx, actor, 'planning.run', 'planning', null, { created: suggestions.length });
      await tx.query('COMMIT');
    }
    return suggestions;
  } catch (error) {
    await tx.query('ROLLBACK');
    throw error;
  } finally {
    tx.release();
  }
}
