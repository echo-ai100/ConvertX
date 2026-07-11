import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, createCipheriv } from "node:crypto";
import {
  aesGcmDecrypt,
  buildAlipayRequestSignContent,
  buildAlipaySignContent,
  extractSignedJsonNode,
  rsaSignSha256,
  rsaVerifySha256,
} from "../../src/payment/crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();

describe("rsa sign/verify", () => {
  test("verify accepts a genuine signature", () => {
    const sig = rsaSignSha256("hello", privPem);
    expect(rsaVerifySha256("hello", sig, pubPem)).toBe(true);
  });
  test("verify rejects a tampered message", () => {
    const sig = rsaSignSha256("hello", privPem);
    expect(rsaVerifySha256("hello-evil", sig, pubPem)).toBe(false);
  });
  test("verify rejects garbage signature without throwing", () => {
    expect(rsaVerifySha256("hello", "not-base64!!", pubPem)).toBe(false);
  });
});

describe("aesGcmDecrypt (WeChat APIv3 callback)", () => {
  test("decrypts what the gateway would encrypt", () => {
    const key = "12345678901234567890123456789012"; // 32 bytes utf8
    const nonce = "abcdefghijkl"; // 12 bytes
    const aad = "transaction";
    const plaintext = '{"out_trade_no":"CX1"}';
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(key), Buffer.from(nonce));
    cipher.setAAD(Buffer.from(aad));
    let enc = cipher.update(plaintext, "utf8");
    enc = Buffer.concat([enc, cipher.final()]);
    const combined = Buffer.concat([enc, cipher.getAuthTag()]).toString("base64");
    expect(aesGcmDecrypt(key, nonce, aad, combined)).toBe(plaintext);
  });
});

describe("buildAlipaySignContent", () => {
  test("sorts keys, skips empty and sign fields", () => {
    const content = buildAlipaySignContent({
      app_id: "2021",
      biz_content: "{}",
      sign: "xxx",
      sign_type: "RSA2",
      charset: "",
      method: "alipay.trade.page.pay",
    });
    expect(content).toBe("app_id=2021&biz_content={}&method=alipay.trade.page.pay");
  });
  test("sorts out-of-order keys ascending", () => {
    const content = buildAlipaySignContent({
      timestamp: "2026-01-01",
      app_id: "2021",
      method: "alipay.trade.page.pay",
      biz_content: "{}",
    });
    expect(content).toBe(
      "app_id=2021&biz_content={}&method=alipay.trade.page.pay&timestamp=2026-01-01",
    );
  });
});

// Alipay's request-signing rule (used for createOrder/queryOrder REQUESTS)
// differs from the async-notify verification rule above: requests must keep
// sign_type=RSA2 in the signed content, only sign itself is excluded. Using
// the notify variant (which drops sign_type too) for requests produces a
// signature the gateway rejects.
describe("buildAlipayRequestSignContent", () => {
  test("keeps sign_type in the signed content (unlike buildAlipaySignContent)", () => {
    const params = {
      app_id: "2021",
      biz_content: "{}",
      sign: "xxx",
      sign_type: "RSA2",
      charset: "",
      method: "alipay.trade.page.pay",
    };
    const requestContent = buildAlipayRequestSignContent(params);
    const notifyContent = buildAlipaySignContent(params);
    expect(requestContent).toBe(
      "app_id=2021&biz_content={}&method=alipay.trade.page.pay&sign_type=RSA2",
    );
    expect(notifyContent).toBe("app_id=2021&biz_content={}&method=alipay.trade.page.pay");
    expect(requestContent).not.toBe(notifyContent);
  });

  test("still excludes sign itself and sorts ASCII ascending, skipping empty values", () => {
    const content = buildAlipayRequestSignContent({
      timestamp: "2026-01-01",
      app_id: "2021",
      sign: "should-be-excluded",
      charset: "",
      sign_type: "RSA2",
    });
    expect(content).toBe("app_id=2021&sign_type=RSA2&timestamp=2026-01-01");
  });
});

describe("extractSignedJsonNode", () => {
  test("extracts the raw substring of a nested node's object value", () => {
    const raw =
      '{"alipay_trade_query_response":{"code":"10000","trade_status":"TRADE_SUCCESS"},"sign":"abc"}';
    expect(extractSignedJsonNode(raw, "alipay_trade_query_response")).toBe(
      '{"code":"10000","trade_status":"TRADE_SUCCESS"}',
    );
  });
  test("ignores braces inside string values", () => {
    const raw = '{"alipay_trade_query_response":{"subject":"a{b}c","code":"10000"},"sign":"x"}';
    expect(extractSignedJsonNode(raw, "alipay_trade_query_response")).toBe(
      '{"subject":"a{b}c","code":"10000"}',
    );
  });
  test("ignores escaped quotes inside string values", () => {
    const raw = '{"alipay_trade_query_response":{"subject":"a\\"}b","code":"1"},"sign":"x"}';
    expect(extractSignedJsonNode(raw, "alipay_trade_query_response")).toBe(
      '{"subject":"a\\"}b","code":"1"}',
    );
  });
  test("skips a newline (and other JSON whitespace) between the key and the opening brace", () => {
    const raw = '{"alipay_trade_query_response":\n\r\n  {"code":"10000"},"sign":"x"}';
    expect(extractSignedJsonNode(raw, "alipay_trade_query_response")).toBe('{"code":"10000"}');
  });
  test("returns null when the node key is absent", () => {
    expect(extractSignedJsonNode('{"sign":"x"}', "alipay_trade_query_response")).toBeNull();
  });
  test("preserves whitespace/formatting exactly as in the raw text", () => {
    const raw = '{"alipay_trade_query_response": {\n  "code": "10000"\n},"sign":"x"}';
    expect(extractSignedJsonNode(raw, "alipay_trade_query_response")).toBe(
      '{\n  "code": "10000"\n}',
    );
  });
});
