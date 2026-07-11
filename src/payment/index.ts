import {
  ALIPAY_APP_ID,
  ALIPAY_PRIVATE_KEY,
  ALIPAY_PUBLIC_KEY,
  PUBLIC_URL,
  WEBROOT,
  WECHAT_API_V3_KEY,
  WECHAT_APP_ID,
  WECHAT_CERT_SERIAL,
  WECHAT_MCH_ID,
  WECHAT_PLATFORM_CERT,
  WECHAT_PRIVATE_KEY,
} from "../helpers/env";
import { AlipayGateway } from "./alipay";
import type { PaymentGateway, PaymentMethod } from "./gateway";
import { WechatGateway } from "./wechat";

function requireConfig(value: string, name: string): string {
  if (!value) {
    throw new Error(`Missing required payment configuration: ${name}`);
  }
  return value;
}

/**
 * Assembles a live PaymentGateway for the given method from environment
 * configuration. Throws if required configuration is missing so callers can
 * redirect the user to a config-error page instead of crashing.
 */
export function getGateway(method: PaymentMethod): PaymentGateway {
  const notifyUrl = `${PUBLIC_URL}${WEBROOT}/recharge/notify/${method}`;
  const returnUrl = `${PUBLIC_URL}${WEBROOT}/recharge`;

  if (method === "wechat") {
    return new WechatGateway({
      appId: requireConfig(WECHAT_APP_ID, "WECHAT_APP_ID"),
      mchId: requireConfig(WECHAT_MCH_ID, "WECHAT_MCH_ID"),
      apiV3Key: requireConfig(WECHAT_API_V3_KEY, "WECHAT_API_V3_KEY"),
      serial: requireConfig(WECHAT_CERT_SERIAL, "WECHAT_CERT_SERIAL"),
      privateKeyPem: requireConfig(WECHAT_PRIVATE_KEY, "WECHAT_PRIVATE_KEY"),
      platformCertPem: requireConfig(WECHAT_PLATFORM_CERT, "WECHAT_PLATFORM_CERT"),
      notifyUrl,
    });
  }

  return new AlipayGateway({
    appId: requireConfig(ALIPAY_APP_ID, "ALIPAY_APP_ID"),
    privateKeyPem: requireConfig(ALIPAY_PRIVATE_KEY, "ALIPAY_PRIVATE_KEY"),
    alipayPublicKeyPem: requireConfig(ALIPAY_PUBLIC_KEY, "ALIPAY_PUBLIC_KEY"),
    notifyUrl,
    returnUrl,
  });
}
