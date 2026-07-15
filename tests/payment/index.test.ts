import { describe, expect, test } from "bun:test";
import { buildGatewayUrls, getGateway, resolveAlipayGatewayUrl } from "../../src/payment";
import type { AlipayGatewayConfig } from "../../src/payment/alipay";
import type { PaymentGateway } from "../../src/payment/gateway";

describe("resolveAlipayGatewayUrl", () => {
  test("uses the production gateway by default", () => {
    expect(resolveAlipayGatewayUrl("")).toBe("https://openapi.alipay.com/gateway.do");
  });

  test("uses a configured production gateway unchanged", () => {
    expect(resolveAlipayGatewayUrl("https://openapi.alipay.com/gateway.do")).toBe(
      "https://openapi.alipay.com/gateway.do",
    );
  });

  test("uses a configured sandbox gateway", () => {
    expect(resolveAlipayGatewayUrl("https://openapi-sandbox.dl.alipaydev.com/gateway.do")).toBe(
      "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
    );
  });

  test.each([
    ["an arbitrary HTTPS host", "https://example.com/gateway.do"],
    ["a private HTTPS host", "https://127.0.0.1/gateway.do"],
    ["credentials", "https://user:pass@openapi.alipay.com/gateway.do"],
    ["a non-default port", "https://openapi.alipay.com:8443/gateway.do"],
    ["a query string", "https://openapi.alipay.com/gateway.do?target=other"],
    ["a fragment", "https://openapi.alipay.com/gateway.do#other"],
  ])("rejects %s", (_description, gatewayUrl) => {
    expect(() => resolveAlipayGatewayUrl(gatewayUrl)).toThrow(/ALIPAY_GATEWAY_URL/);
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

describe("getGateway", () => {
  test("forwards the configured Alipay gateway URL and seller ID to the gateway factory", () => {
    let capturedConfig: AlipayGatewayConfig | undefined;
    const fakeGateway = {} as PaymentGateway;

    const gateway = getGateway(
      "alipay",
      {
        publicUrl: "https://example.com",
        webroot: "",
        alipayAppId: "2021000",
        alipaySellerId: "2088000",
        alipayPrivateKey: "private-key",
        alipayPublicKey: "public-key",
        alipayGatewayUrl: "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
      },
      {
        createAlipay(config) {
          capturedConfig = config;
          return fakeGateway;
        },
      },
    );

    expect(gateway).toBe(fakeGateway);
    expect(capturedConfig?.gatewayUrl).toBe("https://openapi-sandbox.dl.alipaydev.com/gateway.do");
    expect(capturedConfig?.sellerId).toBe("2088000");
  });
});
