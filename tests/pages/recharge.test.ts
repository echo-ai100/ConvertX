import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  insertLivePayment,
  isOrderNoCollision,
  shouldShowSuccessBanner,
} from "../../src/pages/recharge";

function makeDb(): Database {
  const testDb = new Database(":memory:");
  testDb.exec(`
    CREATE TABLE payments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount_rmb REAL,
      credits_granted INTEGER, payment_method TEXT, payment_status TEXT DEFAULT 'pending',
      order_no TEXT, paid_at TEXT, gateway_txn_id TEXT, transaction_id TEXT, date_created TEXT);
    CREATE UNIQUE INDEX idx_payments_order_no ON payments(order_no) WHERE order_no IS NOT NULL;
  `);
  return testDb;
}

// Fix 6: order_no is Math.random-based and only unique to the second, so a
// collision with a concurrently-created order (both landing in the same
// second, same random draw) is rare but possible under the unique index.
// Before the fix, that collision threw an uncaught SQLite error out of the
// route handler (a 500), orphaning the request instead of retrying.
describe("insertLivePayment (Fix 6: order_no collision retry)", () => {
  test("regenerates order_no once and succeeds when the first draw collides", () => {
    const db = makeDb();
    let calls = 0;
    const genOrderNo = () => (++calls === 1 ? "CX-DUP" : "CX-RETRY");
    // Pre-seed a row that occupies the first order_no the generator will hand out.
    db.query(
      "INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created) VALUES (1, 5, 50, 'alipay', 'pending', 'CX-DUP', '2026-01-01')",
    ).run();

    const orderNo = insertLivePayment("2", 5, 50, "alipay", db, genOrderNo);

    expect(orderNo).toBe("CX-RETRY");
    expect(calls).toBe(2);
    const row = db.query("SELECT * FROM payments WHERE order_no = 'CX-RETRY'").get() as {
      user_id: string;
      payment_status: string;
    };
    expect(row.payment_status).toBe("pending");
  });

  test("inserts on the first try when there is no collision", () => {
    const db = makeDb();
    const orderNo = insertLivePayment("1", 10, 100, "wechat", db, () => "CX-FRESH");
    expect(orderNo).toBe("CX-FRESH");
    expect(db.query("SELECT COUNT(*) c FROM payments").get()).toEqual({ c: 1 });
  });

  test("propagates a second collision (astronomically unlikely) instead of retrying forever", () => {
    const db = makeDb();
    db.query(
      "INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created) VALUES (1, 5, 50, 'alipay', 'pending', 'CX-ALWAYS', '2026-01-01')",
    ).run();

    expect(() => insertLivePayment("1", 5, 50, "alipay", db, () => "CX-ALWAYS")).toThrow();
  });

  test("propagates non-collision errors without retrying", () => {
    const db = makeDb();
    db.close(); // any query against a closed db throws, but not a UNIQUE constraint error
    expect(() => insertLivePayment("1", 5, 50, "alipay", db, () => "CX-X")).toThrow();
  });
});

describe("isOrderNoCollision", () => {
  test("recognizes a UNIQUE constraint violation on order_no", () => {
    const err = new Error("UNIQUE constraint failed: payments.order_no");
    expect(isOrderNoCollision(err)).toBe(true);
  });

  test("does not misclassify an unrelated UNIQUE violation", () => {
    const err = new Error("UNIQUE constraint failed: users.email");
    expect(isOrderNoCollision(err)).toBe(false);
  });

  test("does not misclassify a non-Error throw", () => {
    expect(isOrderNoCollision("boom")).toBe(false);
  });
});

// Fix 7: success banner on GET /recharge
describe("shouldShowSuccessBanner", () => {
  test("true when query.success is present (live pay-wait poller redirect)", () => {
    expect(shouldShowSuccessBanner({ success: "1" })).toBe(true);
  });

  test("true when query.payment is 'completed' (mock-pay redirect)", () => {
    expect(shouldShowSuccessBanner({ payment: "completed" })).toBe(true);
  });

  test("false with neither query param", () => {
    expect(shouldShowSuccessBanner({})).toBe(false);
  });

  test("false when payment is present but not 'completed'", () => {
    expect(shouldShowSuccessBanner({ payment: "pending" })).toBe(false);
  });
});
