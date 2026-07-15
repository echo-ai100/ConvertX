import {
  ALIPAY_APP_ID,
  ALIPAY_GATEWAY_URL,
  ALIPAY_PRIVATE_KEY,
  ALIPAY_PUBLIC_KEY,
  ALIPAY_SELLER_ID,
  PUBLIC_URL,
  WEBROOT,
  WECHAT_API_V3_KEY,
  WECHAT_APP_ID,
  WECHAT_CERT_SERIAL,
  WECHAT_MCH_ID,
  WECHAT_PLATFORM_CERT,
  WECHAT_PRIVATE_KEY,
} from "../helpers/env";
import { AlipayGateway, resolveAlipayGatewayUrl, type AlipayGatewayConfig } from "./alipay";
import type { PaymentGateway, PaymentMethod } from "./gateway";
import { WechatGateway, type WechatGatewayConfig } from "./wechat";

export { resolveAlipayGatewayUrl } from "./alipay";

export type GatewayRuntimeConfig = {
  publicUrl: string;
  webroot: string;
  wechatAppId: string;
  wechatMchId: string;
  wechatApiV3Key: string;
  wechatCertSerial: string;
  wechatPrivateKey: string;
  wechatPlatformCert: string;
  alipayAppId: string;
  alipaySellerId: string;
  alipayPrivateKey: string;
  alipayPublicKey: string;
  alipayGatewayUrl: string;
};

export type GatewayFactories = {
  createWechat(config: WechatGatewayConfig): PaymentGateway;
  createAlipay(config: AlipayGatewayConfig): PaymentGateway;
};

const defaultRuntimeConfig: GatewayRuntimeConfig = {
  publicUrl: PUBLIC_URL,
  webroot: WEBROOT,
  wechatAppId: WECHAT_APP_ID,
  wechatMchId: WECHAT_MCH_ID,
  wechatApiV3Key: WECHAT_API_V3_KEY,
  wechatCertSerial: WECHAT_CERT_SERIAL,
  wechatPrivateKey: WECHAT_PRIVATE_KEY,
  wechatPlatformCert: WECHAT_PLATFORM_CERT,
  alipayAppId: ALIPAY_APP_ID,
  alipaySellerId: ALIPAY_SELLER_ID,
  alipayPrivateKey: ALIPAY_PRIVATE_KEY,
  alipayPublicKey: ALIPAY_PUBLIC_KEY,
  alipayGatewayUrl: ALIPAY_GATEWAY_URL,
};

const defaultFactories: GatewayFactories = {
  createWechat: (config) => new WechatGateway(config),
  createAlipay: (config) => new AlipayGateway(config),
};

function requireConfig(value: string, name: string): string {
  if (!value) {
    throw new Error(`Missing required payment configuration: ${name}`);
  }
  return value;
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
export function getGateway(
  method: PaymentMethod,
  runtimeOverrides: Partial<GatewayRuntimeConfig> = {},
  factoryOverrides: Partial<GatewayFactories> = {},
): PaymentGateway {
  const runtime = { ...defaultRuntimeConfig, ...runtimeOverrides };
  const factories = { ...defaultFactories, ...factoryOverrides };
  const { notifyUrl, returnUrl } = buildGatewayUrls(method, runtime.publicUrl, runtime.webroot);

  if (method === "wechat") {
    return factories.createWechat({
      appId: requireConfig(runtime.wechatAppId, "WECHAT_APP_ID"),
      mchId: requireConfig(runtime.wechatMchId, "WECHAT_MCH_ID"),
      apiV3Key: requireConfig(runtime.wechatApiV3Key, "WECHAT_API_V3_KEY"),
      serial: requireConfig(runtime.wechatCertSerial, "WECHAT_CERT_SERIAL"),
      privateKeyPem: requireConfig(runtime.wechatPrivateKey, "WECHAT_PRIVATE_KEY"),
      platformCertPem: requireConfig(runtime.wechatPlatformCert, "WECHAT_PLATFORM_CERT"),
      notifyUrl,
    });
  }

  return factories.createAlipay({
    appId: requireConfig(runtime.alipayAppId, "ALIPAY_APP_ID"),
    sellerId: requireConfig(runtime.alipaySellerId, "ALIPAY_SELLER_ID"),
    privateKeyPem: requireConfig(runtime.alipayPrivateKey, "ALIPAY_PRIVATE_KEY"),
    alipayPublicKeyPem: requireConfig(runtime.alipayPublicKey, "ALIPAY_PUBLIC_KEY"),
    notifyUrl,
    returnUrl,
    gatewayUrl: resolveAlipayGatewayUrl(runtime.alipayGatewayUrl),
  });
}
