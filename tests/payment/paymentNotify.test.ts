import { beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createCipheriv, generateKeyPairSync } from "node:crypto";
import { makePaymentNotify, type PaymentNotifyDeps } from "../../src/pages/paymentNotify";
import { WechatGateway } from "../../src/payment/wechat";
import { AlipayGateway } from "../../src/payment/alipay";
import { fulfillPayment } from "../../src/payment/fulfillment";
import { buildAlipaySignContent, rsaSignSha256 } from "../../src/payment/crypto";
import type { PaymentGateway, PaymentMethod } from "../../src/payment/gateway";

/**
 * End-to-end tests for the /recharge/notify/* Elysia routes, exercising the
 * full crypto verification -> route -> fulfillment path via app.handle().
 *
 * The routes are wired through makePaymentNotify(deps), a seam added
 * specifically so tests can supply synthetic gateways (built from
 * in-test-generated keypairs, so real signatures can be forged and verified)
 * and an isolated in-memory sqlite database, instead of depending on
 * process.env (which src/helpers/env.ts reads once at module import time
 * and is therefore not safely mutable per-test-file when the whole suite
 * runs in one process) or the real ./data/mydb.sqlite file.
 */

// ---- synthetic WeChat keypairs (mirrors tests/payment/wechat.test.ts) ----
const merchantKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const merchantPrivPem = merchantKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const platformKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const platformPrivPem = platformKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const platformPubPem = platformKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
const apiV3Key = "12345678901234567890123456789012";

const wechatConfig = {
  appId: "wxapp",
  mchId: "160000",
  apiV3Key,
  serial: "SERIAL123",
  privateKeyPem: merchantPrivPem,
  platformCertPem: platformPubPem,
  notifyUrl: "https://example.com/recharge/notify/wechat",
};
const realWechatGateway = new WechatGateway(
  wechatConfig,
  (async () => new Response("")) as typeof fetch,
);

function buildWechatNotifyBody(
  orderNo: string,
  transactionId: string,
  tradeState: string,
  totalFen = 500,
) {
  const plaintext = JSON.stringify({
    out_trade_no: orderNo,
    trade_state: tradeState,
    transaction_id: transactionId,
    amount: { total: totalFen },
  });
  const nonce = "abcdefghijkl";
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(apiV3Key), Buffer.from(nonce));
  cipher.setAAD(Buffer.from("transaction"));
  const enc = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
  return JSON.stringify({
    resource: { ciphertext: enc, nonce, associated_data: "transaction" },
  });
}

function signedWechatHeaders(rawBody: string) {
  const ts = "1700000000";
  const wxNonce = "xyz";
  const signature = rsaSignSha256(`${ts}\n${wxNonce}\n${rawBody}\n`, platformPrivPem);
  return {
    "wechatpay-timestamp": ts,
    "wechatpay-nonce": wxNonce,
    "wechatpay-signature": signature,
  };
}

// ---- synthetic Alipay keypair (mirrors tests/payment/alipay.test.ts) ----
const alipayKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const alipayAppPrivPem = alipayKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const alipayAppPubPem = alipayKeys.publicKey.export({ type: "spki", format: "pem" }).toString();
const alipayConfig = {
  appId: "2021000",
  sellerId: "2088000",
  privateKeyPem: alipayAppPrivPem,
  alipayPublicKeyPem: alipayAppPubPem,
  notifyUrl: "https://example.com/recharge/notify/alipay",
  returnUrl: "https://example.com/recharge",
};
const realAlipayGateway = new AlipayGateway(alipayConfig);

function fakeGetGateway(method: PaymentMethod): PaymentGateway {
  return method === "wechat" ? realWechatGateway : realAlipayGateway;
}

// ---- isolated in-memory db (mirrors tests/payment/fulfillment.test.ts) ----
function makeTestDb(): Database {
  const testDb = new Database(":memory:");
  testDb.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, credits INTEGER DEFAULT 0);
    CREATE TABLE payments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount_rmb REAL,
      credits_granted INTEGER, payment_method TEXT, payment_status TEXT DEFAULT 'pending',
      order_no TEXT, paid_at TEXT, gateway_txn_id TEXT, date_created TEXT);
    CREATE TABLE credit_transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount INTEGER,
      type TEXT, reference_id INTEGER, description TEXT, date_created TEXT);
    INSERT INTO users (id, credits) VALUES (1, 0);
    INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created)
      VALUES (1, 5, 50, 'wechat', 'pending', 'CX1', '2026-01-01');
    INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created)
      VALUES (1, 10, 100, 'alipay', 'pending', 'CX2', '2026-01-01');
  `);
  return testDb;
}

function creditsFor(testDb: Database): number {
  return (testDb.query("SELECT credits FROM users WHERE id=1").get() as { credits: number })
    .credits;
}

function statusFor(testDb: Database, orderNo: string): string {
  return (
    testDb.query("SELECT payment_status FROM payments WHERE order_no=?").get(orderNo) as {
      payment_status: string;
    }
  ).payment_status;
}

let testDb: Database;
let deps: PaymentNotifyDeps;
let app: ReturnType<typeof makePaymentNotify>;

beforeEach(() => {
  testDb = makeTestDb();
  deps = { getGateway: fakeGetGateway, db: testDb, fulfillPayment };
  app = makePaymentNotify(deps);
});

describe("POST /recharge/notify/wechat", () => {
  test("genuinely-signed successful notify grants credits and completes the order", async () => {
    const rawBody = buildWechatNotifyBody("CX1", "4200001", "SUCCESS");
    const res = await app.handle(
      new Request("http://localhost/recharge/notify/wechat", {
        method: "POST",
        headers: signedWechatHeaders(rawBody),
        body: rawBody,
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.code).toBe("SUCCESS");
    expect(statusFor(testDb, "CX1")).toBe("completed");
    expect(creditsFor(testDb)).toBe(50);
  });

  test("bad-signature body is rejected with 401, not a crash", async () => {
    const rawBody = buildWechatNotifyBody("CX1", "4200001", "SUCCESS");
    const res = await app.handle(
      new Request("http://localhost/recharge/notify/wechat", {
        method: "POST",
        headers: {
          "wechatpay-timestamp": "1700000000",
          "wechatpay-nonce": "xyz",
          "wechatpay-signature": "not-a-real-signature",
        },
        body: rawBody,
      }),
    );
    expect(res.status).toBe(401);
    expect(statusFor(testDb, "CX1")).toBe("pending");
    expect(creditsFor(testDb)).toBe(0);
  });

  test("malformed/garbage body does not 500", async () => {
    const res = await app.handle(
      new Request("http://localhost/recharge/notify/wechat", {
        method: "POST",
        headers: signedWechatHeaders("not even json{{{"),
        body: "not even json{{{",
      }),
    );
    expect(res.status).not.toBe(500);
    expect([200, 401]).toContain(res.status);
  });

  test("duplicate successful notify stays 200 SUCCESS without double-granting credits", async () => {
    const rawBody = buildWechatNotifyBody("CX1", "4200001", "SUCCESS");
    const headers = signedWechatHeaders(rawBody);

    const first = await app.handle(
      new Request("http://localhost/recharge/notify/wechat", {
        method: "POST",
        headers,
        body: rawBody,
      }),
    );
    expect(first.status).toBe(200);
    expect((await first.json()).code).toBe("SUCCESS");
    expect(creditsFor(testDb)).toBe(50);

    const second = await app.handle(
      new Request("http://localhost/recharge/notify/wechat", {
        method: "POST",
        headers,
        body: rawBody,
      }),
    );
    expect(second.status).toBe(200);
    expect((await second.json()).code).toBe("SUCCESS");
    expect(creditsFor(testDb)).toBe(50); // unchanged, not 100
  });

  // Fix 5: a genuinely-signed notify for the wrong amount must not grant
  // credits. The route still ACKs (SUCCESS) so the gateway doesn't retry,
  // but the order is left unfulfilled for manual review.
  test("genuinely-signed notify with a mismatched amount ACKs but does not grant credits", async () => {
    const rawBody = buildWechatNotifyBody("CX1", "4200001", "SUCCESS", 100); // CX1 expects 500 fen
    const res = await app.handle(
      new Request("http://localhost/recharge/notify/wechat", {
        method: "POST",
        headers: signedWechatHeaders(rawBody),
        body: rawBody,
      }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).code).toBe("SUCCESS");
    expect(statusFor(testDb, "CX1")).toBe("pending");
    expect(creditsFor(testDb)).toBe(0);
  });
});

describe("POST /recharge/notify/alipay", () => {
  function signedAlipayBody(
    orderNo: string,
    tradeNo: string,
    tradeStatus: string,
    totalAmount = "10.00",
  ): string {
    const params: Record<string, string> = {
      out_trade_no: orderNo,
      trade_status: tradeStatus,
      trade_no: tradeNo,
      app_id: "2021000",
      seller_id: "2088000",
      total_amount: totalAmount,
    };
    params.sign = rsaSignSha256(buildAlipaySignContent(params), alipayAppPrivPem);
    return new URLSearchParams(params).toString();
  }

  test("genuinely-signed successful notify grants credits", async () => {
    const rawBody = signedAlipayBody("CX2", "2026999", "TRADE_SUCCESS");
    const res = await app.handle(
      new Request("http://localhost/recharge/notify/alipay", {
        method: "POST",
        body: rawBody,
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("success");
    expect(statusFor(testDb, "CX2")).toBe("completed");
    expect(creditsFor(testDb)).toBe(100);
  });

  test("tampered/bad-signature body fails gracefully, not a 500", async () => {
    const params: Record<string, string> = {
      out_trade_no: "CX2",
      trade_status: "TRADE_SUCCESS",
      trade_no: "1",
    };
    params.sign = rsaSignSha256(buildAlipaySignContent(params), alipayAppPrivPem);
    params.trade_status = "TRADE_SUCCESS_TAMPERED";
    const rawBody = new URLSearchParams(params).toString();

    const res = await app.handle(
      new Request("http://localhost/recharge/notify/alipay", { method: "POST", body: rawBody }),
    );
    expect(res.status).not.toBe(500);
    expect(await res.text()).toBe("failure");
    expect(statusFor(testDb, "CX2")).toBe("pending");
  });

  // Fix 5: a genuinely-signed notify for the wrong amount must not grant
  // credits. Alipay's route still returns "success" (so the gateway doesn't
  // retry), but the order is left unfulfilled for manual review.
  test("genuinely-signed notify with a mismatched amount ACKs but does not grant credits", async () => {
    const rawBody = signedAlipayBody("CX2", "2026999", "TRADE_SUCCESS", "1.00"); // CX2 expects 10.00
    const res = await app.handle(
      new Request("http://localhost/recharge/notify/alipay", { method: "POST", body: rawBody }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("success");
    expect(statusFor(testDb, "CX2")).toBe("pending");
    expect(creditsFor(testDb)).toBe(0);
  });
});
