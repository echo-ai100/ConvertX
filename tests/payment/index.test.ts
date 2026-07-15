import { describe, expect, test } from "bun:test";
import { buildGatewayUrls, resolveAlipayGatewayUrl } from "../../src/payment";
import { DEFAULT_ALIPAY_GATEWAY_URL } from "../../src/payment/alipay";

describe("resolveAlipayGatewayUrl", () => {
  test("uses the production gateway by default", () => {
    expect(resolveAlipayGatewayUrl("")).toBe(DEFAULT_ALIPAY_GATEWAY_URL);
  });

  test("uses a configured sandbox gateway", () => {
    expect(resolveAlipayGatewayUrl("https://openapi-sandbox.dl.alipaydev.com/gateway.do")).toBe(
      "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
    );
  });
});

/**
 * getGateway() itself reads PUBLIC_URL/WEBROOT from helpers/env at module
 * import time, which (per the note in tests/payment/paymentNotify.test.ts)
 * is not safely mutable per-test-file once the whole suite shares a module
 * cache. buildGatewayUrls is the pure seam factored out of getGateway
 * specifically so the fail-safe-config behavior (Fix 3) is directly
 * unit-testable without touching process.env.
 */
describe("buildGatewayUrls", () => {
  test("throws when publicUrl is missing", () => {
    expect(() => buildGatewayUrls("alipay", "", "")).toThrow(/PUBLIC_URL/);
  });

  test("throws when publicUrl is not https", () => {
    expect(() => buildGatewayUrls("alipay", "http://example.com", "")).toThrow(/https/);
  });

  test("builds notify/return URLs from a valid https publicUrl and webroot", () => {
    const urls = buildGatewayUrls("wechat", "https://example.com", "/convertx");
    expect(urls).toEqual({
      notifyUrl: "https://example.com/convertx/recharge/notify/wechat",
      returnUrl: "https://example.com/convertx/recharge",
    });
  });

  test("builds correct notify URL per method", () => {
    expect(buildGatewayUrls("alipay", "https://example.com", "").notifyUrl).toBe(
      "https://example.com/recharge/notify/alipay",
    );
  });
});
