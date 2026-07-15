import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { AlipayGateway } from "../../src/payment/alipay";
import {
  buildAlipayRequestSignContent,
  buildAlipaySignContent,
  rsaSignSha256,
  rsaVerifySha256,
} from "../../src/payment/crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const appPriv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const appPub = publicKey.export({ type: "spki", format: "pem" }).toString();

const config = {
  appId: "2021000",
  sellerId: "2088000",
  privateKeyPem: appPriv,
  alipayPublicKeyPem: appPub, // 测试里用自己的公钥模拟支付宝公钥
  notifyUrl: "https://example.com/recharge/notify/alipay",
  returnUrl: "https://example.com/recharge",
};

test("createOrder returns a signed redirect url with total_amount in yuan and a bounded timeout", async () => {
  const gw = new AlipayGateway(config);
  const res = await gw.createOrder({
    orderNo: "CX2",
    amountRmb: 10,
    credits: 100,
    subject: "Credits",
  });
  expect(res.kind).toBe("redirect");
  const url = new URL((res as { url: string }).url);
  expect(url.searchParams.get("app_id")).toBe("2021000");
  expect(url.searchParams.get("sign")).toBeTruthy();
  const biz = JSON.parse(url.searchParams.get("biz_content")!);
  expect(biz.total_amount).toBe("10.00");
  expect(biz.out_trade_no).toBe("CX2");
  // Fix 2b: gateway-side expiry aligned with reconcile.ts's ~2h local expiry.
  expect(biz.timeout_express).toBe("120m");
});

test("createOrder uses the configured sandbox gateway origin", async () => {
  const gatewayUrl = "https://openapi-sandbox.dl.alipaydev.com/gateway.do";
  const gw = new AlipayGateway({ ...config, gatewayUrl });
  const res = await gw.createOrder({
    orderNo: "CX-SANDBOX",
    amountRmb: 10,
    credits: 100,
    subject: "Credits",
  });
  expect(res.kind).toBe("redirect");
  const url = new URL((res as { url: string }).url);
  expect(url.origin).toBe("https://openapi-sandbox.dl.alipaydev.com");
  expect(url.pathname).toBe("/gateway.do");
});

// Alipay's REQUEST signing rule (createOrder/queryOrder) keeps sign_type in
// the signed content, unlike the async NOTIFY verification rule
// (buildAlipaySignContent), which drops it. Before the fix, AlipayGateway.sign
// used the notify variant for requests, producing a signature the live
// gateway would reject.
test("createOrder signs the request with sign_type included (request-signing rule, not notify)", async () => {
  const gw = new AlipayGateway(config);
  const res = await gw.createOrder({
    orderNo: "CX3",
    amountRmb: 5,
    credits: 50,
    subject: "Credits",
  });
  const url = new URL((res as { url: string }).url);
  const params: Record<string, string> = {};
  for (const [k, v] of url.searchParams.entries()) {
    params[k] = v;
  }
  const sign = params.sign;
  expect(params.sign_type).toBe("RSA2");
  expect(rsaVerifySha256(buildAlipayRequestSignContent(params), sign, appPub)).toBe(true);
  // The notify-verification variant excludes sign_type from the signed
  // content, so re-verifying with it must fail: this pins down that the two
  // sign-content builders are genuinely different and createOrder uses the
  // request one.
  expect(rsaVerifySha256(buildAlipaySignContent(params), sign, appPub)).toBe(false);
});

test("parseNotify verifies a genuine notification and reports the paid amount in yuan", async () => {
  const params: Record<string, string> = {
    out_trade_no: "CX2",
    trade_status: "TRADE_SUCCESS",
    trade_no: "2026999",
    app_id: "2021000",
    seller_id: "2088000",
    total_amount: "10.00",
  };
  params.sign = rsaSignSha256(buildAlipaySignContent(params), appPriv);
  const body = new URLSearchParams(params).toString();
  const gw = new AlipayGateway(config);
  const result = await gw.parseNotify({}, body);
  expect(result).toEqual({
    orderNo: "CX2",
    success: true,
    gatewayTxnId: "2026999",
    amountRmb: 10,
  });
});

test("parseNotify rejects a signed notification for another Alipay application", async () => {
  const params: Record<string, string> = {
    out_trade_no: "CX2",
    trade_status: "TRADE_SUCCESS",
    trade_no: "2026999",
    app_id: "2021999",
    seller_id: "2088000",
    total_amount: "10.00",
  };
  params.sign = rsaSignSha256(buildAlipaySignContent(params), appPriv);

  const gw = new AlipayGateway(config);
  expect(await gw.parseNotify({}, new URLSearchParams(params).toString())).toBeNull();
});

test("parseNotify rejects a signed notification for another Alipay seller", async () => {
  const params: Record<string, string> = {
    out_trade_no: "CX2",
    trade_status: "TRADE_SUCCESS",
    trade_no: "2026999",
    app_id: "2021000",
    seller_id: "2088999",
    total_amount: "10.00",
  };
  params.sign = rsaSignSha256(buildAlipaySignContent(params), appPriv);

  const gw = new AlipayGateway(config);
  expect(await gw.parseNotify({}, new URLSearchParams(params).toString())).toBeNull();
});

test("parseNotify rejects a tampered amount", async () => {
  const params: Record<string, string> = {
    out_trade_no: "CX2",
    trade_status: "TRADE_SUCCESS",
    trade_no: "1",
  };
  params.sign = rsaSignSha256(buildAlipaySignContent(params), appPriv);
  params.trade_status = "TRADE_SUCCESS_TAMPERED";
  const body = new URLSearchParams(params).toString();
  const gw = new AlipayGateway(config);
  expect(await gw.parseNotify({}, body)).toBeNull();
});

// Alipay signs the RAW substring of the alipay_trade_query_response node exactly
// as it appears in the response body, not a re-serialized copy of the parsed
// object. These tests build a realistic envelope by hand (rather than via
// JSON.stringify(parsedObj)) so the raw node text intentionally differs in
// formatting from what JSON.stringify(JSON.parse(node)) would produce -
// verification must still succeed.
describe("queryOrder", () => {
  function signedEnvelope(node: string, signingKey = appPriv) {
    const sign = rsaSignSha256(node, signingKey);
    return `{"alipay_trade_query_response":${node},"sign":"${sign}"}`;
  }

  test("verifies a genuine response signed over the raw node text and maps TRADE_SUCCESS to paid", async () => {
    // Extra space after the first colon: a re-serialized JSON.stringify(parsed)
    // copy would drop this, so this also guards against the old (broken)
    // re-serialization based verification.
    const node =
      '{"code": "10000","msg":"Success","out_trade_no":"CX2","trade_no":"2026999","trade_status":"TRADE_SUCCESS"}';
    const body = signedEnvelope(node);
    const fakeFetch = async () => new Response(body, { status: 200 });
    const gw = new AlipayGateway(config, fakeFetch as typeof fetch);
    expect(await gw.queryOrder("CX2")).toBe("paid");
  });

  test("uses the configured sandbox gateway for query requests", async () => {
    const node =
      '{"code":"10000","msg":"Success","out_trade_no":"CX2","trade_no":"2026999","trade_status":"TRADE_SUCCESS"}';
    let requestedUrl = "";
    const fakeFetch = async (input: string | URL | Request) => {
      requestedUrl = String(input);
      return new Response(signedEnvelope(node), { status: 200 });
    };
    const gw = new AlipayGateway(
      {
        ...config,
        gatewayUrl: "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
      },
      fakeFetch as typeof fetch,
    );

    expect(await gw.queryOrder("CX2")).toBe("paid");
    const url = new URL(requestedUrl);
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
    );
  });

  test("maps TRADE_FINISHED to paid, WAIT_BUYER_PAY to pending, TRADE_CLOSED to closed", async () => {
    const gw = new AlipayGateway(
      config,
      (async () =>
        new Response(
          signedEnvelope(
            '{"code":"10000","msg":"Success","out_trade_no":"CX2","trade_no":"1","trade_status":"TRADE_FINISHED"}',
          ),
          { status: 200 },
        )) as typeof fetch,
    );
    expect(await gw.queryOrder("CX2")).toBe("paid");

    const gwPending = new AlipayGateway(
      config,
      (async () =>
        new Response(
          signedEnvelope(
            '{"code":"10000","msg":"Success","out_trade_no":"CX2","trade_no":"1","trade_status":"WAIT_BUYER_PAY"}',
          ),
          { status: 200 },
        )) as typeof fetch,
    );
    expect(await gwPending.queryOrder("CX2")).toBe("pending");

    const gwClosed = new AlipayGateway(
      config,
      (async () =>
        new Response(
          signedEnvelope(
            '{"code":"10000","msg":"Success","out_trade_no":"CX2","trade_no":"1","trade_status":"TRADE_CLOSED"}',
          ),
          { status: 200 },
        )) as typeof fetch,
    );
    expect(await gwClosed.queryOrder("CX2")).toBe("closed");
  });

  test("returns unknown when the response is tampered after signing", async () => {
    const node =
      '{"code":"10000","msg":"Success","out_trade_no":"CX2","trade_no":"2026999","trade_status":"TRADE_SUCCESS"}';
    const sign = rsaSignSha256(node, appPriv);
    const tamperedNode = node.replace("TRADE_SUCCESS", "TRADE_CLOSED");
    const body = `{"alipay_trade_query_response":${tamperedNode},"sign":"${sign}"}`;
    const fakeFetch = async () => new Response(body, { status: 200 });
    const gw = new AlipayGateway(config, fakeFetch as typeof fetch);
    expect(await gw.queryOrder("CX2")).toBe("unknown");
  });

  test("returns unknown when signed by a different key", async () => {
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const otherPriv = other.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const node =
      '{"code":"10000","msg":"Success","out_trade_no":"CX2","trade_no":"1","trade_status":"TRADE_SUCCESS"}';
    const body = signedEnvelope(node, otherPriv);
    const fakeFetch = async () => new Response(body, { status: 200 });
    const gw = new AlipayGateway(config, fakeFetch as typeof fetch);
    expect(await gw.queryOrder("CX2")).toBe("unknown");
  });
});
