import { Elysia } from "elysia";
import type { Database } from "bun:sqlite";
import db from "../db/db";
import { getGateway as defaultGetGateway } from "../payment";
import { fulfillPayment as defaultFulfillPayment } from "../payment/fulfillment";
import type { PaymentGateway, PaymentMethod } from "../payment/gateway";

export type PaymentNotifyDeps = {
  getGateway: (method: PaymentMethod) => PaymentGateway;
  db: Database;
  fulfillPayment: typeof defaultFulfillPayment;
};

const defaultDeps: PaymentNotifyDeps = {
  getGateway: defaultGetGateway,
  db,
  fulfillPayment: defaultFulfillPayment,
};

/**
 * Gateway webhook callbacks (WeChat Pay / Alipay). These are unauthenticated
 * (the gateways call them directly, not the logged-in browser) and their
 * security relies entirely on cryptographic signature verification of the
 * request body, so it is critical that we hand the gateway SDK the *exact*
 * bytes the gateway signed. Elysia's default body parser may re-serialize
 * JSON/form bodies (breaking whitespace-sensitive signatures), so this
 * plugin overrides parsing to always hand back the raw request text.
 *
 * `deps` defaults to the real gateway factory/db/fulfillment service; it is
 * overridable so tests can drive the routes end-to-end against synthetic
 * gateways and an in-memory database without touching process env or the
 * production sqlite file.
 */
export function makePaymentNotify(deps: PaymentNotifyDeps = defaultDeps) {
  return new Elysia()
    .onParse(({ request }) => request.text())
    .post("/recharge/notify/wechat", async ({ headers, body, set }) => {
      const rawBody = typeof body === "string" ? body : "";

      let result;
      try {
        result = await deps.getGateway("wechat").parseNotify(headers, rawBody);
      } catch (error) {
        console.error("Failed to parse WeChat payment notification", error);
        set.status = 401;
        return { code: "FAIL", message: "invalid" };
      }

      if (!result) {
        set.status = 401;
        return { code: "FAIL", message: "invalid" };
      }

      if (result.success) {
        const outcome = deps.fulfillPayment(
          deps.db,
          result.orderNo,
          result.gatewayTxnId,
          result.amountRmb,
        );
        if (outcome === "not_found") {
          console.error(`WeChat notify for unknown order_no=${result.orderNo}`);
        } else if (outcome === "amount_mismatch") {
          console.error(
            `WeChat notify amount mismatch for order_no=${result.orderNo}: gateway reported ${result.amountRmb} RMB`,
          );
        }
      }

      // Whether or not the underlying trade succeeded, we have durably
      // recorded receipt of this notification, so tell WeChat not to retry.
      return { code: "SUCCESS" };
    })
    .post("/recharge/notify/alipay", async ({ body }) => {
      const rawBody = typeof body === "string" ? body : "";

      let result;
      try {
        result = await deps.getGateway("alipay").parseNotify({}, rawBody);
      } catch (error) {
        console.error("Failed to parse Alipay payment notification", error);
        return "failure";
      }

      if (!result || !result.success) {
        return "failure";
      }

      const outcome = deps.fulfillPayment(
        deps.db,
        result.orderNo,
        result.gatewayTxnId,
        result.amountRmb,
      );
      if (outcome === "not_found") {
        console.error(`Alipay notify for unknown order_no=${result.orderNo}`);
      } else if (outcome === "amount_mismatch") {
        console.error(
          `Alipay notify amount mismatch for order_no=${result.orderNo}: gateway reported ${result.amountRmb} RMB`,
        );
      }

      return "success";
    });
}

export const paymentNotify = makePaymentNotify();
