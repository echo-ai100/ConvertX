import type { Database } from "bun:sqlite";

export type FulfillResult = "granted" | "already" | "not_found" | "amount_mismatch";

interface PaymentRow {
  id: number;
  user_id: number;
  credits_granted: number;
  payment_status: string;
  amount_rmb: number;
}

const AMOUNT_EPSILON_RMB = 0.005;

/**
 * Idempotently fulfill a payment: on the first successful call for a given
 * order, atomically marks the order completed and grants credits to the
 * user. Concurrent or duplicate calls (e.g. repeated gateway webhook
 * notifications) are safe: only the caller whose UPDATE actually flips the
 * order to 'completed' (changes === 1) performs the grant.
 *
 * The UPDATE matches both 'pending' and 'expired' orders (not just
 * 'pending'): reconcile.ts expires orders that have been pending for over
 * 2 hours so they stop being polled, but a gateway notification for a
 * genuine late payment can still arrive after that. Matching 'expired' here
 * lets that late, validly-signed success still grant credits exactly once
 * (a 'completed' row still matches neither status, so changes stays 0 and
 * idempotency holds).
 *
 * If reportedAmountRmb is provided (from a gateway notify payload) it is
 * compared against the payments row's amount_rmb; on mismatch credits are
 * NOT granted, an error is logged, and the order is left as-is for manual
 * review. Reconcile's queryOrder path has no reported amount to compare
 * (QueryResult carries no amount), so it omits this argument and the check
 * is skipped.
 */
export function fulfillPayment(
  database: Database,
  orderNo: string,
  gatewayTxnId: string,
  reportedAmountRmb?: number,
  now: () => string = () => new Date().toISOString(),
): FulfillResult {
  const run = database.transaction((): FulfillResult => {
    const payment = database
      .query(
        "SELECT id, user_id, credits_granted, payment_status, amount_rmb FROM payments WHERE order_no = ?",
      )
      .get(orderNo) as PaymentRow | null;

    if (!payment) {
      return "not_found";
    }

    if (
      reportedAmountRmb !== undefined &&
      Math.abs(reportedAmountRmb - payment.amount_rmb) > AMOUNT_EPSILON_RMB
    ) {
      console.error(
        `fulfillPayment: amount mismatch for order ${orderNo}: expected ${payment.amount_rmb} RMB, gateway reported ${reportedAmountRmb} RMB. Leaving unfulfilled for manual review.`,
      );
      return "amount_mismatch";
    }

    const priorStatus = payment.payment_status;
    const paidAt = now();
    const updateResult = database
      .query(
        "UPDATE payments SET payment_status = 'completed', paid_at = ?, gateway_txn_id = ? WHERE order_no = ? AND payment_status IN ('pending', 'expired')",
      )
      .run(paidAt, gatewayTxnId, orderNo);

    if (updateResult.changes !== 1) {
      // Either already completed by this or a concurrent call, or in some
      // other state (e.g. 'closed'). Either way, do not grant again.
      return "already";
    }

    if (priorStatus === "expired") {
      console.warn(
        `fulfillPayment: order ${orderNo} recovered after local expiry - gateway confirmed payment for an order we had already marked 'expired'. Credits granted.`,
      );
    }

    const creditsUpdate = database
      .query("UPDATE users SET credits = credits + ? WHERE id = ?")
      .run(payment.credits_granted, payment.user_id);
    if (creditsUpdate.changes !== 1) {
      throw new Error(`fulfillPayment: user ${payment.user_id} not found while granting credits`);
    }
    database
      .query(
        "INSERT INTO credit_transactions (user_id, amount, type, reference_id, description, date_created) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        payment.user_id,
        payment.credits_granted,
        "recharge",
        payment.id,
        `Recharge for order ${orderNo}`,
        paidAt,
      );

    return "granted";
  });

  return run();
}
