import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { reconcilePendingOrders } from "../../src/payment/reconcile";
import type { PaymentGateway, PaymentMethod, QueryResult } from "../../src/payment/gateway";

const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const RECENT = new Date(NOW - 1 * 60 * 1000).toISOString(); // 1 min ago: below 5 min threshold
const STALE = new Date(NOW - 10 * 60 * 1000).toISOString(); // 10 min ago: past 5 min threshold
const VERY_OLD = new Date(NOW - 3 * 60 * 60 * 1000).toISOString(); // 3 hours ago: past 2h expiry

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
  `);
  return db;
}

function insertPayment(
  db: Database,
  orderNo: string,
  dateCreated: string,
  method: PaymentMethod = "alipay",
) {
  db.query(
    `INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created)
     VALUES (1, 5, 50, ?, 'pending', ?, ?)`,
  ).run(method, orderNo, dateCreated);
}

function paymentStatus(db: Database, orderNo: string): string {
  return (
    db.query("SELECT payment_status FROM payments WHERE order_no = ?").get(orderNo) as {
      payment_status: string;
    }
  ).payment_status;
}

function credits(db: Database): number {
  return (db.query("SELECT credits FROM users WHERE id = 1").get() as { credits: number }).credits;
}

// A fake gateway whose queryOrder is scripted per test via a map of orderNo -> QueryResult.
function fakeGatewayFor(script: Record<string, QueryResult>): (m: PaymentMethod) => PaymentGateway {
  const gateway: PaymentGateway = {
    createOrder: () => {
      throw new Error("not used in reconcile tests");
    },
    parseNotify: () => {
      throw new Error("not used in reconcile tests");
    },
    queryOrder: async (orderNo: string) => script[orderNo] ?? "unknown",
  };
  return () => gateway;
}

describe("reconcilePendingOrders", () => {
  let db: Database;

  beforeEach(() => {
    db = makeDb();
  });

  test("paid gateway result fulfills the order and grants credits", async () => {
    insertPayment(db, "CX-PAID", STALE);
    const result = await reconcilePendingOrders(
      db,
      fakeGatewayFor({ "CX-PAID": "paid" }),
      () => NOW,
    );
    expect(result).toEqual({ fulfilled: 1, expired: 0 });
    expect(paymentStatus(db, "CX-PAID")).toBe("completed");
    expect(credits(db)).toBe(50);
  });

  test("closed gateway result marks the order expired without granting credits", async () => {
    insertPayment(db, "CX-CLOSED", STALE);
    const result = await reconcilePendingOrders(
      db,
      fakeGatewayFor({ "CX-CLOSED": "closed" }),
      () => NOW,
    );
    expect(result).toEqual({ fulfilled: 0, expired: 1 });
    expect(paymentStatus(db, "CX-CLOSED")).toBe("expired");
    expect(credits(db)).toBe(0);
  });

  test("order older than 2 hours is expired even when the gateway still reports pending", async () => {
    insertPayment(db, "CX-VERYOLD", VERY_OLD);
    const result = await reconcilePendingOrders(
      db,
      fakeGatewayFor({ "CX-VERYOLD": "pending" }),
      () => NOW,
    );
    expect(result).toEqual({ fulfilled: 0, expired: 1 });
    expect(paymentStatus(db, "CX-VERYOLD")).toBe("expired");
  });

  test("order older than 2 hours is expired when the gateway reports unknown", async () => {
    insertPayment(db, "CX-VERYOLD2", VERY_OLD);
    const result = await reconcilePendingOrders(
      db,
      fakeGatewayFor({ "CX-VERYOLD2": "unknown" }),
      () => NOW,
    );
    expect(result).toEqual({ fulfilled: 0, expired: 1 });
    expect(paymentStatus(db, "CX-VERYOLD2")).toBe("expired");
  });

  test("recent pending order (under 5 minutes old) is left untouched and gateway is not queried", async () => {
    insertPayment(db, "CX-RECENT", RECENT);
    let queried = false;
    const gatewayFor = () => ({
      createOrder: () => {
        throw new Error("not used");
      },
      parseNotify: () => {
        throw new Error("not used");
      },
      queryOrder: async () => {
        queried = true;
        return "closed" as QueryResult;
      },
    });
    const result = await reconcilePendingOrders(db, gatewayFor, () => NOW);
    expect(result).toEqual({ fulfilled: 0, expired: 0 });
    expect(paymentStatus(db, "CX-RECENT")).toBe("pending");
    expect(queried).toBe(false);
  });

  test("stale pending order still reported pending by the gateway (under 2h) is left untouched", async () => {
    insertPayment(db, "CX-STILLPENDING", STALE);
    const result = await reconcilePendingOrders(
      db,
      fakeGatewayFor({ "CX-STILLPENDING": "pending" }),
      () => NOW,
    );
    expect(result).toEqual({ fulfilled: 0, expired: 0 });
    expect(paymentStatus(db, "CX-STILLPENDING")).toBe("pending");
  });

  test("non-pending orders and orders without an order_no are ignored", async () => {
    db.query(
      `INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created)
       VALUES (1, 5, 50, 'alipay', 'completed', 'CX-DONE', ?)`,
    ).run(STALE);
    db.query(
      `INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created)
       VALUES (1, 5, 50, 'alipay', 'pending', NULL, ?)`,
    ).run(STALE);
    const result = await reconcilePendingOrders(db, fakeGatewayFor({}), () => NOW);
    expect(result).toEqual({ fulfilled: 0, expired: 0 });
  });

  test("processes multiple pending orders and aggregates counts, routing to each order's payment method gateway", async () => {
    insertPayment(db, "CX-A", STALE, "alipay");
    insertPayment(db, "CX-B", STALE, "wechat");
    const seenMethods: PaymentMethod[] = [];
    const gatewayFor = (method: PaymentMethod): PaymentGateway => {
      seenMethods.push(method);
      return {
        createOrder: () => {
          throw new Error("not used");
        },
        parseNotify: () => {
          throw new Error("not used");
        },
        queryOrder: async (orderNo: string) => (orderNo === "CX-A" ? "paid" : "closed"),
      };
    };
    const result = await reconcilePendingOrders(db, gatewayFor, () => NOW);
    expect(result).toEqual({ fulfilled: 1, expired: 1 });
    expect(paymentStatus(db, "CX-A")).toBe("completed");
    expect(paymentStatus(db, "CX-B")).toBe("expired");
    expect(seenMethods.sort()).toEqual(["alipay", "wechat"]);
  });

  test("a gatewayFor that throws for one payment_method does not block other rows, still expires an old row, and leaves a recent row pending", async () => {
    insertPayment(db, "CX-OLD-BROKEN", VERY_OLD, "wechat");
    insertPayment(db, "CX-RECENT-BROKEN", STALE, "wechat");
    insertPayment(db, "CX-OK", STALE, "alipay");

    const gatewayFor = (method: PaymentMethod): PaymentGateway => {
      if (method === "wechat") {
        throw new Error("WECHAT_MCH_ID is not configured");
      }
      return {
        createOrder: () => {
          throw new Error("not used");
        },
        parseNotify: () => {
          throw new Error("not used");
        },
        queryOrder: async () => "paid" as QueryResult,
      };
    };

    const result = await reconcilePendingOrders(db, gatewayFor, () => NOW);

    // (a) the alipay row is unaffected by the wechat row throwing.
    expect(result.fulfilled).toBe(1);
    expect(paymentStatus(db, "CX-OK")).toBe("completed");
    // (b) an old order whose gateway throws still gets expired.
    expect(paymentStatus(db, "CX-OLD-BROKEN")).toBe("expired");
    // (c) a recent (but stale-enough-to-query) order whose gateway throws is
    // left pending rather than crashing the batch.
    expect(paymentStatus(db, "CX-RECENT-BROKEN")).toBe("pending");
    expect(result.expired).toBe(1);
  });

  test("duplicate reconcile runs after a paid fulfillment do not double-grant credits (idempotent)", async () => {
    insertPayment(db, "CX-PAID2", STALE);
    const gw = fakeGatewayFor({ "CX-PAID2": "paid" });
    await reconcilePendingOrders(db, gw, () => NOW);
    const second = await reconcilePendingOrders(db, gw, () => NOW);
    // second run: order is now 'completed', so it's no longer selected as pending.
    expect(second).toEqual({ fulfilled: 0, expired: 0 });
    expect(credits(db)).toBe(50);
  });
});
