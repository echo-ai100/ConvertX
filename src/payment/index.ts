import {
  ALIPAY_APP_ID,
  ALIPAY_GATEWAY_URL,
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

const DEFAULT_ALIPAY_GATEWAY_URL = "https://openapi.alipay.com/gateway.do";

function requireConfig(value: string, name: string): string {
  if (!value) {
    throw new Error(`Missing required payment configuration: ${name}`);
  }
  return value;
}

export function resolveAlipayGatewayUrl(configuredUrl: string): string {
  return configuredUrl.trim() || DEFAULT_ALIPAY_GATEWAY_URL;
}

/**
 * Builds the notify/return callback URLs for a live gateway from PUBLIC_URL.
 * Pure (no process.env access) so it's directly unit-testable, unlike
 * getGateway() below whose PUBLIC_URL/WEBROOT are read once at module import
 * time via helpers/env.
 *
 * Throws if publicUrl is missing (a relative callback URL would otherwise be
 * silently built and handed to the payment gateway, which cannot reach it)
 * or is not https (gateways refuse or the callback is insecure).
 */
export function buildGatewayUrls(
  method: PaymentMethod,
  publicUrl: string,
  webroot: string,
): { notifyUrl: string; returnUrl: string } {
  const url = requireConfig(publicUrl, "PUBLIC_URL");
  if (!url.startsWith("https://")) {
    throw new Error("PUBLIC_URL must be an https:// URL for live payment gateway callbacks");
  }
  return {
    notifyUrl: `${url}${webroot}/recharge/notify/${method}`,
    returnUrl: `${url}${webroot}/recharge`,
  };
}

/**
 * Assembles a live PaymentGateway for the given method from environment
 * configuration. Throws if required configuration is missing so callers can
 * redirect the user to a config-error page instead of crashing.
 */
export function getGateway(method: PaymentMethod): PaymentGateway {
  const { notifyUrl, returnUrl } = buildGatewayUrls(method, PUBLIC_URL, WEBROOT);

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
    gatewayUrl: resolveAlipayGatewayUrl(ALIPAY_GATEWAY_URL),
  });
}
