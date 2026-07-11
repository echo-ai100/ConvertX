import type { Database } from "bun:sqlite";
import { fulfillPayment } from "./fulfillment";
import type { PaymentGateway, PaymentMethod } from "./gateway";

const QUERY_AFTER_MS = 5 * 60 * 1000; // only bother the gateway once an order has had time to be paid
const EXPIRE_AFTER_MS = 2 * 60 * 60 * 1000; // give up on orders no one ever paid

interface PendingPaymentRow {
  order_no: string;
  payment_method: PaymentMethod;
  date_created: string;
}

/**
 * Reconciles orders left in 'pending' state (e.g. because the gateway's
 * async notification never arrived, was dropped, or the user paid but never
 * returned to the app). For each pending order older than QUERY_AFTER_MS,
 * asks the gateway for its current status:
 *  - "paid"  -> fulfillPayment (idempotent: safe even if a notify already
 *               landed concurrently and completed the order).
 *  - "closed", or any status once the order is older than EXPIRE_AFTER_MS
 *              -> mark 'expired' so it stops being reconciled and is
 *                 excluded from revenue.
 *  - "pending"/"unknown" (and still within EXPIRE_AFTER_MS) -> left alone,
 *              will be re-checked on the next run.
 */
export async function reconcilePendingOrders(
  database: Database,
  gatewayFor: (method: PaymentMethod) => PaymentGateway,
  now: () => number = () => Date.now(),
): Promise<{ fulfilled: number; expired: number }> {
  const rows = database
    .query(
      "SELECT order_no, payment_method, date_created FROM payments WHERE payment_status = 'pending' AND order_no IS NOT NULL",
    )
    .all() as PendingPaymentRow[];

  const nowMs = now();
  let fulfilled = 0;
  let expired = 0;

  for (const row of rows) {
    const ageMs = nowMs - Date.parse(row.date_created);
    if (ageMs < QUERY_AFTER_MS) {
      continue;
    }

    try {
      const gateway = gatewayFor(row.payment_method);
      const status = await gateway.queryOrder(row.order_no);

      if (status === "paid") {
        // QueryResult only reports status, not a gateway transaction id (unlike
        // the notify webhook payload), so there is no real txn id to record
        // here. Use a clearly-labeled placeholder so rows fulfilled via
        // reconciliation are distinguishable from ones fulfilled by a genuine
        // notify callback.
        const result = fulfillPayment(database, row.order_no, `reconcile:${row.order_no}`);
        if (result === "granted") {
          fulfilled++;
        }
        continue;
      }

      if (status === "closed" || ageMs > EXPIRE_AFTER_MS) {
        const updateResult = database
          .query(
            "UPDATE payments SET payment_status = 'expired' WHERE order_no = ? AND payment_status = 'pending'",
          )
          .run(row.order_no);
        if (updateResult.changes === 1) {
          expired++;
        }
        continue;
      }

      // "pending" or "unknown" and still within the expiry window: leave it be.
    } catch (err) {
      // A single row's gateway lookup (unconfigured gateway, transient API
      // error, ...) must never abort the whole batch: every other pending
      // row still needs to be reconciled on this tick, and this same row
      // needs another chance on the next one.
      console.error(`reconcile: failed to query order ${row.order_no}`, err);
      if (ageMs > EXPIRE_AFTER_MS) {
        // The order is already past the give-up window and we have no way
        // to ever query it successfully (e.g. gateway permanently
        // unconfigured) -- expire it so it doesn't get retried forever.
        const updateResult = database
          .query(
            "UPDATE payments SET payment_status = 'expired' WHERE order_no = ? AND payment_status = 'pending'",
          )
          .run(row.order_no);
        if (updateResult.changes === 1) {
          expired++;
        }
      }
      continue;
    }
  }

  return { fulfilled, expired };
}
