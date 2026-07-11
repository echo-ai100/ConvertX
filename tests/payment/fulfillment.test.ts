import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { fulfillPayment } from "../../src/payment/fulfillment";

function makeDb() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, credits INTEGER DEFAULT 0);
    CREATE TABLE payments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount_rmb REAL,
      credits_granted INTEGER, payment_method TEXT, payment_status TEXT DEFAULT 'pending',
      order_no TEXT, paid_at TEXT, gateway_txn_id TEXT, date_created TEXT);
    CREATE TABLE credit_transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount INTEGER,
      type TEXT, reference_id INTEGER, description TEXT, date_created TEXT);
    INSERT INTO users (id, credits) VALUES (1, 0);
    INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created)
      VALUES (1, 5, 50, 'wechat', 'pending', 'CX1', '2026-01-01');
  `);
  return db;
}

test("first fulfillment grants credits and completes the order", () => {
  const db = makeDb();
  expect(fulfillPayment(db, "CX1", "TXN9", 5, () => "2026-01-02")).toBe("granted");
  expect(
    (db.query("SELECT credits FROM users WHERE id=1").get() as { credits: number }).credits,
  ).toBe(50);
  const p = db.query("SELECT * FROM payments WHERE order_no='CX1'").get() as {
    payment_status: string;
    gateway_txn_id: string;
  };
  expect(p.payment_status).toBe("completed");
  expect(p.gateway_txn_id).toBe("TXN9");
  expect((db.query("SELECT COUNT(*) c FROM credit_transactions").get() as { c: number }).c).toBe(1);
});

test("duplicate notification does not double-grant", () => {
  const db = makeDb();
  fulfillPayment(db, "CX1", "TXN9");
  expect(fulfillPayment(db, "CX1", "TXN9")).toBe("already");
  expect(
    (db.query("SELECT credits FROM users WHERE id=1").get() as { credits: number }).credits,
  ).toBe(50);
  expect((db.query("SELECT COUNT(*) c FROM credit_transactions").get() as { c: number }).c).toBe(1);
});

test("unknown order returns not_found", () => {
  expect(fulfillPayment(makeDb(), "NOPE", "T")).toBe("not_found");
});

// Fix 2a: reconcile.ts expires orders that have been pending for >2h so they
// stop being polled, but a valid signed success notify can still arrive
// after that (the customer actually paid). Before the fix, fulfillPayment's
// idempotency UPDATE only matched payment_status='pending', so this late
// notify would hit "already", ACK the gateway, and silently strand the
// customer's payment with no credits granted.
describe("recovering a payment that completes after local expiry", () => {
  test("an 'expired' order is still granted by a later valid fulfillment", () => {
    const db = makeDb();
    db.query("UPDATE payments SET payment_status = 'expired' WHERE order_no = 'CX1'").run();

    expect(fulfillPayment(db, "CX1", "TXN9", 5, () => "2026-01-02")).toBe("granted");

    expect(
      (db.query("SELECT credits FROM users WHERE id=1").get() as { credits: number }).credits,
    ).toBe(50);
    const p = db.query("SELECT payment_status FROM payments WHERE order_no='CX1'").get() as {
      payment_status: string;
    };
    expect(p.payment_status).toBe("completed");
    expect((db.query("SELECT COUNT(*) c FROM credit_transactions").get() as { c: number }).c).toBe(
      1,
    );
  });

  test("a 'completed' order is not granted again (idempotent even across the wider status match)", () => {
    const db = makeDb();
    db.query("UPDATE payments SET payment_status = 'completed' WHERE order_no = 'CX1'").run();

    expect(fulfillPayment(db, "CX1", "TXN9", 5)).toBe("already");
    expect(
      (db.query("SELECT credits FROM users WHERE id=1").get() as { credits: number }).credits,
    ).toBe(0);
  });
});

// Fix 5: bind the gateway-reported notify amount to the order so a
// validly-signed notify for the wrong amount cannot grant credits.
describe("amount binding", () => {
  test("a matching reported amount grants credits as usual", () => {
    const db = makeDb();
    expect(fulfillPayment(db, "CX1", "TXN9", 5)).toBe("granted");
    expect(
      (db.query("SELECT credits FROM users WHERE id=1").get() as { credits: number }).credits,
    ).toBe(50);
  });

  test("a mismatched reported amount does not grant credits and leaves the order untouched", () => {
    const db = makeDb();
    expect(fulfillPayment(db, "CX1", "TXN9", 1)).toBe("amount_mismatch");
    expect(
      (db.query("SELECT credits FROM users WHERE id=1").get() as { credits: number }).credits,
    ).toBe(0);
    const p = db.query("SELECT payment_status FROM payments WHERE order_no='CX1'").get() as {
      payment_status: string;
    };
    expect(p.payment_status).toBe("pending");
    expect((db.query("SELECT COUNT(*) c FROM credit_transactions").get() as { c: number }).c).toBe(
      0,
    );
  });

  test("omitting the reported amount (e.g. reconcile's queryOrder path) skips the check", () => {
    const db = makeDb();
    expect(fulfillPayment(db, "CX1", "TXN9")).toBe("granted");
  });
});
