import { expect, test } from "bun:test";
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
  expect(fulfillPayment(db, "CX1", "TXN9", () => "2026-01-02")).toBe("granted");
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
