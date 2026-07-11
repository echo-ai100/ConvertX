import { expect, test } from "bun:test";
import { generateKeyPairSync, createCipheriv } from "node:crypto";
import { WechatGateway } from "../../src/payment/wechat";
import { rsaSignSha256 } from "../../src/payment/crypto";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const merchantPriv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const platformPriv = generateKeyPairSync("rsa", { modulusLength: 2048 });
const platformPrivPem = platformPriv.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const platformPubPem = platformPriv.publicKey.export({ type: "spki", format: "pem" }).toString();
const apiV3Key = "12345678901234567890123456789012";

const config = {
  appId: "wxapp",
  mchId: "160000",
  apiV3Key,
  serial: "SERIAL123",
  privateKeyPem: merchantPriv,
  platformCertPem: platformPubPem,
  notifyUrl: "https://example.com/recharge/notify/wechat",
};

test("createOrder posts amount in fen with a signed auth header and returns code_url", async () => {
  let captured: { url: string; init: RequestInit } | null = null;
  const fakeFetch = async (url: string, init: RequestInit) => {
    captured = { url, init };
    return new Response(JSON.stringify({ code_url: "weixin://wxpay/bizpayurl?pr=abc" }), {
      status: 200,
    });
  };
  const gw = new WechatGateway(config, fakeFetch as typeof fetch);
  const res = await gw.createOrder({
    orderNo: "CX1",
    amountRmb: 5,
    credits: 50,
    subject: "Credits",
  });
  expect(res).toEqual({ kind: "qr", codeUrl: "weixin://wxpay/bizpayurl?pr=abc" });
  const body = JSON.parse(captured!.init.body as string);
  expect(body.amount.total).toBe(500);
  expect(body.out_trade_no).toBe("CX1");
  expect(String((captured!.init.headers as Record<string, string>).Authorization)).toContain(
    "WECHATPAY2-SHA256-RSA2048",
  );
});

test("parseNotify decrypts, verifies platform signature, returns success", async () => {
  const plaintext = JSON.stringify({
    out_trade_no: "CX1",
    trade_state: "SUCCESS",
    transaction_id: "4200001",
  });
  const nonce = "abcdefghijkl";
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(apiV3Key), Buffer.from(nonce));
  cipher.setAAD(Buffer.from("transaction"));
  const enc = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
  const rawBody = JSON.stringify({
    resource: { ciphertext: enc, nonce, associated_data: "transaction" },
  });
  const ts = "1700000000",
    wxNonce = "xyz";
  const signature = rsaSignSha256(`${ts}\n${wxNonce}\n${rawBody}\n`, platformPrivPem);
  const gw = new WechatGateway(config, (async () => new Response("")) as typeof fetch);
  const result = await gw.parseNotify(
    { "wechatpay-timestamp": ts, "wechatpay-nonce": wxNonce, "wechatpay-signature": signature },
    rawBody,
  );
  expect(result).toEqual({ orderNo: "CX1", success: true, gatewayTxnId: "4200001" });
});

test("queryOrder verifies the platform signature on the response and returns the mapped status", async () => {
  const rawBody = JSON.stringify({ trade_state: "SUCCESS" });
  const ts = "1700000001",
    wxNonce = "query-nonce";
  const signature = rsaSignSha256(`${ts}\n${wxNonce}\n${rawBody}\n`, platformPrivPem);
  const fakeFetch = async () =>
    new Response(rawBody, {
      status: 200,
      headers: {
        "Wechatpay-Timestamp": ts,
        "Wechatpay-Nonce": wxNonce,
        "Wechatpay-Signature": signature,
      },
    });
  const gw = new WechatGateway(config, fakeFetch as typeof fetch);
  const result = await gw.queryOrder("CX1");
  expect(result).toBe("paid");
});

test("queryOrder returns unknown (fail closed) when the response signature is missing or invalid", async () => {
  const rawBody = JSON.stringify({ trade_state: "SUCCESS" });

  const unsignedFetch = async () => new Response(rawBody, { status: 200 });
  const gwUnsigned = new WechatGateway(config, unsignedFetch as typeof fetch);
  expect(await gwUnsigned.queryOrder("CX1")).toBe("unknown");

  const badSigFetch = async () =>
    new Response(rawBody, {
      status: 200,
      headers: {
        "Wechatpay-Timestamp": "1700000002",
        "Wechatpay-Nonce": "bad-nonce",
        "Wechatpay-Signature": "AAAA",
      },
    });
  const gwBadSig = new WechatGateway(config, badSigFetch as typeof fetch);
  expect(await gwBadSig.queryOrder("CX1")).toBe("unknown");
});

test("parseNotify returns null on bad signature", async () => {
  const rawBody = JSON.stringify({
    resource: { ciphertext: "x", nonce: "y", associated_data: "transaction" },
  });
  const gw = new WechatGateway(config, (async () => new Response("")) as typeof fetch);
  const result = await gw.parseNotify(
    { "wechatpay-timestamp": "1", "wechatpay-nonce": "n", "wechatpay-signature": "AAAA" },
    rawBody,
  );
  expect(result).toBeNull();
});
