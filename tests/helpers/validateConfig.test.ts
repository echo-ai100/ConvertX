import { describe, expect, test } from "bun:test";
import { validateProductionConfig } from "../../src/helpers/validateConfig";

describe("validateProductionConfig", () => {
  test("non-production always ok", () => {
    expect(validateProductionConfig({ NODE_ENV: "development" })).toEqual({ ok: true });
  });
  test("production requires a strong JWT_SECRET", () => {
    const r = validateProductionConfig({ NODE_ENV: "production", JWT_SECRET: "" });
    expect(r.ok).toBe(false);
    expect((r as { errors: string[] }).errors.join()).toContain("JWT_SECRET");
  });
  test("production rejects a too-short JWT_SECRET", () => {
    const r = validateProductionConfig({ NODE_ENV: "production", JWT_SECRET: "short" });
    expect(r.ok).toBe(false);
  });
  test("production with a strong secret is ok", () => {
    expect(
      validateProductionConfig({ NODE_ENV: "production", JWT_SECRET: "a".repeat(32) }),
    ).toEqual({ ok: true });
  });
  test("live payment requires https PUBLIC_URL", () => {
    const r = validateProductionConfig({
      NODE_ENV: "production",
      JWT_SECRET: "a".repeat(32),
      PAYMENT_PROVIDER: "live",
      PUBLIC_URL: "http://insecure.example",
    });
    expect(r.ok).toBe(false);
    expect((r as { errors: string[] }).errors.join()).toContain("PUBLIC_URL");
  });
  test("live payment with https PUBLIC_URL is ok", () => {
    expect(
      validateProductionConfig({
        NODE_ENV: "production",
        JWT_SECRET: "a".repeat(32),
        PAYMENT_PROVIDER: "live",
        PUBLIC_URL: "https://pay.example.com",
      }),
    ).toEqual({ ok: true });
  });
  test("live payment rejects an http Alipay gateway URL", () => {
    const result = validateProductionConfig({
      NODE_ENV: "production",
      JWT_SECRET: "a".repeat(32),
      PAYMENT_PROVIDER: "live",
      PUBLIC_URL: "https://pay.example.com",
      ALIPAY_GATEWAY_URL: "http://localhost:8080/gateway.do",
    });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors.join()).toContain("ALIPAY_GATEWAY_URL");
  });
  test("live payment rejects a malformed Alipay gateway URL", () => {
    const result = validateProductionConfig({
      NODE_ENV: "production",
      JWT_SECRET: "a".repeat(32),
      PAYMENT_PROVIDER: "live",
      PUBLIC_URL: "https://pay.example.com",
      ALIPAY_GATEWAY_URL: "https://",
    });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors.join()).toContain("ALIPAY_GATEWAY_URL");
  });
  test.each([
    ["an arbitrary HTTPS host", "https://example.com/gateway.do"],
    ["a private HTTPS host", "https://127.0.0.1/gateway.do"],
    ["credentials", "https://user:pass@openapi.alipay.com/gateway.do"],
    ["a non-default port", "https://openapi.alipay.com:8443/gateway.do"],
    ["a query string", "https://openapi.alipay.com/gateway.do?target=other"],
    ["a fragment", "https://openapi.alipay.com/gateway.do#other"],
  ])("live payment rejects %s in the Alipay gateway URL", (_description, gatewayUrl) => {
    const result = validateProductionConfig({
      NODE_ENV: "production",
      JWT_SECRET: "a".repeat(32),
      PAYMENT_PROVIDER: "live",
      PUBLIC_URL: "https://pay.example.com",
      ALIPAY_GATEWAY_URL: gatewayUrl,
    });
    expect(result.ok).toBe(false);
    expect((result as { errors: string[] }).errors.join()).toContain("ALIPAY_GATEWAY_URL");
  });
  test("live payment accepts an https Alipay sandbox gateway URL", () => {
    expect(
      validateProductionConfig({
        NODE_ENV: "production",
        JWT_SECRET: "a".repeat(32),
        PAYMENT_PROVIDER: "live",
        PUBLIC_URL: "https://pay.example.com",
        ALIPAY_GATEWAY_URL: "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
      }),
    ).toEqual({ ok: true });
  });
  test("live payment allows an empty Alipay gateway URL", () => {
    expect(
      validateProductionConfig({
        NODE_ENV: "production",
        JWT_SECRET: "a".repeat(32),
        PAYMENT_PROVIDER: "live",
        PUBLIC_URL: "https://pay.example.com",
        ALIPAY_GATEWAY_URL: "",
      }),
    ).toEqual({ ok: true });
  });
});
