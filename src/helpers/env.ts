export function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export const ACCOUNT_REGISTRATION =
  process.env.ACCOUNT_REGISTRATION?.toLowerCase() === "true" || false;

export const HTTP_ALLOWED = process.env.HTTP_ALLOWED?.toLowerCase() === "true" || false;

export const TRUST_PROXY = process.env.TRUST_PROXY?.toLowerCase() === "true" || false;

export const ALLOW_UNAUTHENTICATED =
  process.env.ALLOW_UNAUTHENTICATED?.toLowerCase() === "true" || false;

export const AUTO_DELETE_EVERY_N_HOURS = process.env.AUTO_DELETE_EVERY_N_HOURS
  ? Number(process.env.AUTO_DELETE_EVERY_N_HOURS)
  : 24;

export const HIDE_HISTORY = process.env.HIDE_HISTORY?.toLowerCase() === "true" || false;

export const ADMIN_EMAILS =
  process.env.ADMIN_EMAILS?.split(",").map((e) => e.trim().toLowerCase()) ?? [];
export const SMTP_HOST = process.env.SMTP_HOST ?? "";
export const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
export const SMTP_USER = process.env.SMTP_USER ?? "";
export const SMTP_PASS = process.env.SMTP_PASS ?? "";
export const SMTP_FROM = process.env.SMTP_FROM ?? "ConvertX <noreply@convertx.com>";
export const INITIAL_CREDITS = Number(process.env.INITIAL_CREDITS) || 0;
export const BILLING_ENABLED = process.env.BILLING_ENABLED?.toLowerCase() === "true" || false;
export const PAYMENT_PROVIDER =
  process.env.PAYMENT_PROVIDER?.toLowerCase() === "live" ? "live" : "mock";
export const ALIPAY_MERCHANT_ID = process.env.ALIPAY_MERCHANT_ID ?? "";
export const ALIPAY_ACCESS_KEY = process.env.ALIPAY_ACCESS_KEY ?? "";
export const WECHAT_MERCHANT_ID = process.env.WECHAT_MERCHANT_ID ?? "";
export const WECHAT_ACCESS_KEY = process.env.WECHAT_ACCESS_KEY ?? "";

export const WEBROOT = process.env.WEBROOT ?? "";

export const LANGUAGE = process.env.LANGUAGE?.toLowerCase() || "en";

export const MAX_CONVERT_PROCESS =
  process.env.MAX_CONVERT_PROCESS && Number(process.env.MAX_CONVERT_PROCESS) > 0
    ? Number(process.env.MAX_CONVERT_PROCESS)
    : 2;

export const UNAUTHENTICATED_USER_SHARING =
  process.env.UNAUTHENTICATED_USER_SHARING?.toLowerCase() === "true" || false;

export const TIMEZONE = process.env.TZ || undefined;

export const MAX_FILE_SIZE_MB = parsePositiveNumber(process.env.MAX_FILE_SIZE_MB, 100);

export const MAX_FILES_PER_JOB = parsePositiveNumber(process.env.MAX_FILES_PER_JOB, 20);

export const MIN_FREE_DISK_GB = parsePositiveNumber(process.env.MIN_FREE_DISK_GB, 5);

export const MAX_CONCURRENT_JOBS_PER_USER = parsePositiveNumber(
  process.env.MAX_CONCURRENT_JOBS_PER_USER,
  2,
);

export const CONVERSION_TIMEOUT_MINUTES = parsePositiveNumber(
  process.env.CONVERSION_TIMEOUT_MINUTES,
  10,
);

export const PUBLIC_URL = process.env.PUBLIC_URL ?? "";
export const WECHAT_APP_ID = process.env.WECHAT_APP_ID ?? "";
export const WECHAT_MCH_ID = process.env.WECHAT_MCH_ID ?? "";
export const WECHAT_API_V3_KEY = process.env.WECHAT_API_V3_KEY ?? "";
export const WECHAT_CERT_SERIAL = process.env.WECHAT_CERT_SERIAL ?? "";
export const WECHAT_PRIVATE_KEY = process.env.WECHAT_PRIVATE_KEY ?? "";
export const WECHAT_PLATFORM_CERT = process.env.WECHAT_PLATFORM_CERT ?? "";
export const ALIPAY_APP_ID = process.env.ALIPAY_APP_ID ?? "";
export const ALIPAY_SELLER_ID = process.env.ALIPAY_SELLER_ID ?? "";
export const ALIPAY_PRIVATE_KEY = process.env.ALIPAY_PRIVATE_KEY ?? "";
export const ALIPAY_PUBLIC_KEY = process.env.ALIPAY_PUBLIC_KEY ?? "";
export const ALIPAY_GATEWAY_URL = process.env.ALIPAY_GATEWAY_URL ?? "";
