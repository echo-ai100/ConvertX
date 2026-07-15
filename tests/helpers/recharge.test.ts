import { expect, test } from "bun:test";
import { createPaymentRequest, getPaymentConfig } from "../../src/helpers/recharge";

test("mock Alipay payment points to the mounted recharge route", () => {
  const result = createPaymentRequest({
    config: getPaymentConfig("mock"),
    method: "alipay",
    paymentId: 42,
    amountRmb: 1,
    credits: 10,
    webroot: "/app",
  });

  expect(result.paymentUrl).toBe("/app/recharge/mock-pay/42?method=alipay");
});
