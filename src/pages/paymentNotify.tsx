import { Elysia } from "elysia";
import db from "../db/db";
import { getGateway } from "../payment";
import { fulfillPayment } from "../payment/fulfillment";

/**
 * Gateway webhook callbacks (WeChat Pay / Alipay). These are unauthenticated
 * (the gateways call them directly, not the logged-in browser) and their
 * security relies entirely on cryptographic signature verification of the
 * request body, so it is critical that we hand the gateway SDK the *exact*
 * bytes the gateway signed. Elysia's default body parser may re-serialize
 * JSON/form bodies (breaking whitespace-sensitive signatures), so this
 * plugin overrides parsing to always hand back the raw request text.
 */
export const paymentNotify = new Elysia()
  .onParse(({ request }) => request.text())
  .post("/recharge/notify/wechat", async ({ headers, body, set }) => {
    const rawBody = typeof body === "string" ? body : "";

    let result;
    try {
      result = await getGateway("wechat").parseNotify(headers, rawBody);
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
      const outcome = fulfillPayment(db, result.orderNo, result.gatewayTxnId);
      if (outcome === "not_found") {
        console.error(`WeChat notify for unknown order_no=${result.orderNo}`);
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
      result = await getGateway("alipay").parseNotify({}, rawBody);
    } catch (error) {
      console.error("Failed to parse Alipay payment notification", error);
      return "failure";
    }

    if (!result || !result.success) {
      return "failure";
    }

    const outcome = fulfillPayment(db, result.orderNo, result.gatewayTxnId);
    if (outcome === "not_found") {
      console.error(`Alipay notify for unknown order_no=${result.orderNo}`);
    }

    return "success";
  });
