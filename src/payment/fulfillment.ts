import type { Database } from "bun:sqlite";

export type FulfillResult = "granted" | "already" | "not_found";

interface PaymentRow {
  id: number;
  user_id: number;
  credits_granted: number;
  payment_status: string;
}

/**
 * Idempotently fulfill a payment: on the first successful call for a given
 * order, atomically marks the order completed and grants credits to the
 * user. Concurrent or duplicate calls (e.g. repeated gateway webhook
 * notifications) are safe: only the caller whose UPDATE actually flips the
 * order from 'pending' to 'completed' (changes === 1) performs the grant.
 */
export function fulfillPayment(
  database: Database,
  orderNo: string,
  gatewayTxnId: string,
  now: () => string = () => new Date().toISOString(),
): FulfillResult {
  const run = database.transaction((): FulfillResult => {
    const payment = database
      .query("SELECT id, user_id, credits_granted, payment_status FROM payments WHERE order_no = ?")
      .get(orderNo) as PaymentRow | null;

    if (!payment) {
      return "not_found";
    }

    const paidAt = now();
    const updateResult = database
      .query(
        "UPDATE payments SET payment_status = 'completed', paid_at = ?, gateway_txn_id = ? WHERE order_no = ? AND payment_status = 'pending'",
      )
      .run(paidAt, gatewayTxnId, orderNo);

    if (updateResult.changes !== 1) {
      // Either already completed by this or a concurrent call, or in some
      // other non-pending state. Either way, do not grant again.
      return "already";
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
