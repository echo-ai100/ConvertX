import { expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { AlipayGateway } from "../../src/payment/alipay";
import { buildAlipaySignContent, rsaSignSha256 } from "../../src/payment/crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const appPriv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const appPub = publicKey.export({ type: "spki", format: "pem" }).toString();

const config = {
  appId: "2021000",
  privateKeyPem: appPriv,
  alipayPublicKeyPem: appPub, // 测试里用自己的公钥模拟支付宝公钥
  notifyUrl: "https://example.com/recharge/notify/alipay",
  returnUrl: "https://example.com/recharge",
};

test("createOrder returns a signed redirect url with total_amount in yuan", async () => {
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
});

test("parseNotify verifies a genuine notification", async () => {
  const params: Record<string, string> = {
    out_trade_no: "CX2",
    trade_status: "TRADE_SUCCESS",
    trade_no: "2026999",
    app_id: "2021000",
  };
  params.sign = rsaSignSha256(buildAlipaySignContent(params), appPriv);
  const body = new URLSearchParams(params).toString();
  const gw = new AlipayGateway(config);
  const result = await gw.parseNotify({}, body);
  expect(result).toEqual({ orderNo: "CX2", success: true, gatewayTxnId: "2026999" });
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
