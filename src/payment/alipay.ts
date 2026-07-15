import type {
  CreateOrderInput,
  CreateOrderResult,
  NotifyResult,
  PaymentGateway,
  QueryResult,
} from "./gateway";
import {
  buildAlipayRequestSignContent,
  buildAlipaySignContent,
  extractSignedJsonNode,
  rsaSignSha256,
  rsaVerifySha256,
} from "./crypto";

export type AlipayGatewayConfig = {
  appId: string;
  sellerId: string;
  privateKeyPem: string;
  alipayPublicKeyPem: string;
  notifyUrl: string;
  returnUrl: string;
  gatewayUrl?: string;
};

export const DEFAULT_ALIPAY_GATEWAY_URL = "https://openapi.alipay.com/gateway.do";
export const ALIPAY_SANDBOX_GATEWAY_URL = "https://openapi-sandbox.dl.alipaydev.com/gateway.do";

export function resolveAlipayGatewayUrl(configuredUrl: string): string {
  if (configuredUrl === "") {
    return DEFAULT_ALIPAY_GATEWAY_URL;
  }
  if (
    configuredUrl === DEFAULT_ALIPAY_GATEWAY_URL ||
    configuredUrl === ALIPAY_SANDBOX_GATEWAY_URL
  ) {
    return configuredUrl;
  }
  throw new Error("ALIPAY_GATEWAY_URL must be an exact official production or sandbox gateway URL");
}

type FetchFn = typeof fetch;

export class AlipayGateway implements PaymentGateway {
  private readonly config: AlipayGatewayConfig;
  private readonly fetchFn: FetchFn;

  constructor(config: AlipayGatewayConfig, fetchFn: FetchFn = globalThis.fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  private get gatewayUrl(): string {
    return resolveAlipayGatewayUrl(this.config.gatewayUrl ?? "");
  }

  // 支付宝要求 timestamp 为中国标准时间(UTC+8),与服务器本地时区无关,
  // 因此手动加 8 小时偏移后再取 UTC 字段格式化,避免服务器 TZ 非 UTC+8 时出错。
  private buildPublicParams(
    method: string,
    bizContent: Record<string, unknown>,
  ): Record<string, string> {
    const cst = new Date(Date.now() + 8 * 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, "0");
    const timestamp =
      `${cst.getUTCFullYear()}-${pad(cst.getUTCMonth() + 1)}-${pad(cst.getUTCDate())} ` +
      `${pad(cst.getUTCHours())}:${pad(cst.getUTCMinutes())}:${pad(cst.getUTCSeconds())}`;
    return {
      app_id: this.config.appId,
      method,
      charset: "utf-8",
      sign_type: "RSA2",
      timestamp,
      version: "1.0",
      notify_url: this.config.notifyUrl,
      biz_content: JSON.stringify(bizContent),
    };
  }

  // 支付宝请求签名(用于 createOrder/queryOrder 等主动请求)必须把 sign_type 计入
  // 待签名串,与异步通知验签(排除 sign_type)的规则不同,因此这里使用
  // buildAlipayRequestSignContent 而不是 buildAlipaySignContent。
  private sign(params: Record<string, string>): string {
    return rsaSignSha256(buildAlipayRequestSignContent(params), this.config.privateKeyPem);
  }

  // 用 URLSearchParams 逐个 append,确保参数值被正确 URL 编码(包括 biz_content 中的 JSON 特殊字符)。
  private toQueryString(params: Record<string, string>): string {
    return new URLSearchParams(Object.entries(params)).toString();
  }

  async createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    const bizContent = {
      out_trade_no: input.orderNo,
      total_amount: input.amountRmb.toFixed(2),
      subject: input.subject,
      product_code: "FAST_INSTANT_TRADE_PAY",
      // 支付宝 biz_content.timeout_express:订单允许的最晚付款时间,超过此时间
      // 支付宝会关闭订单(格式为 数字+单位,单位 m 分钟/h 小时/d 天)。设为 120m 与
      // reconcile.ts 的 EXPIRE_AFTER_MS(2 小时)对齐,让网关自己尽早停止收款,
      // 收窄"本地已判定过期但网关仍放行支付"的窗口。
      timeout_express: "120m",
    };
    const params = {
      ...this.buildPublicParams("alipay.trade.page.pay", bizContent),
      return_url: this.config.returnUrl,
    };
    const sign = this.sign(params);
    const signedParams = { ...params, sign };
    const url = `${this.gatewayUrl}?${this.toQueryString(signedParams)}`;
    return { kind: "redirect", url };
  }

  // 支付宝回调是 form-urlencoded body:各参数值在传输时被 URL 编码。
  // 验签必须对"解码后的原始值"重新拼接待签名串(与下单时的明文一致),
  // 因此这里用 URLSearchParams 解析 body(它会自动 URL 解码每个 value),
  // 而不是手动 split("&")/split("=") 后仍保留编码状态,否则待签名串会与支付宝实际
  // 签名时使用的明文不一致,导致合法通知也验签失败。
  async parseNotify(
    _headers: Record<string, string | undefined>,
    rawBody: string,
  ): Promise<NotifyResult> {
    const parsed = new URLSearchParams(rawBody);
    const params: Record<string, string> = {};
    for (const [key, value] of parsed.entries()) {
      params[key] = value;
    }
    const sign = params.sign;
    if (!sign) {
      return null;
    }
    const signContent = buildAlipaySignContent(params);
    const verified = rsaVerifySha256(signContent, sign, this.config.alipayPublicKeyPem);
    if (!verified) {
      return null;
    }
    if (params.app_id !== this.config.appId || params.seller_id !== this.config.sellerId) {
      return null;
    }

    const outTradeNo = params.out_trade_no;
    const tradeNo = params.trade_no;
    if (!outTradeNo || !tradeNo) {
      return null;
    }
    // total_amount:本次交易支付的订单金额,单位为人民币元(字符串,如 "10.00")。
    const totalAmount = params.total_amount;
    const amountRmb = totalAmount != null ? Number(totalAmount) : NaN;
    if (!Number.isFinite(amountRmb)) {
      return null;
    }
    const tradeStatus = params.trade_status;
    const success = tradeStatus === "TRADE_SUCCESS" || tradeStatus === "TRADE_FINISHED";
    return {
      orderNo: outTradeNo,
      success,
      gatewayTxnId: tradeNo,
      amountRmb,
    };
  }

  async queryOrder(orderNo: string): Promise<QueryResult> {
    const bizContent = { out_trade_no: orderNo };
    const params = this.buildPublicParams("alipay.trade.query", bizContent);
    const sign = this.sign(params);
    const signedParams = { ...params, sign };
    const response = await this.fetchFn(`${this.gatewayUrl}?${this.toQueryString(signedParams)}`, {
      method: "GET",
    });
    // 用 text() 保留原始响应字节:验签必须针对 alipay_trade_query_response 节点在
    // 原文中的原样子串,而不是把解析后的对象重新 JSON.stringify(键顺序/转义可能与
    // 支付宝原文不同,那样验签永远会失败)。
    const rawText = await response.text();
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return "unknown";
    }
    const result = data["alipay_trade_query_response"] as Record<string, string> | undefined;
    const responseSign = data["sign"] as string | undefined;
    if (!result || !responseSign) {
      return "unknown";
    }
    const signedContent = extractSignedJsonNode(rawText, "alipay_trade_query_response");
    if (!signedContent) {
      return "unknown";
    }
    const verified = rsaVerifySha256(signedContent, responseSign, this.config.alipayPublicKeyPem);
    if (!verified) {
      return "unknown";
    }

    switch (result.trade_status) {
      case "TRADE_SUCCESS":
      case "TRADE_FINISHED":
        return "paid";
      case "WAIT_BUYER_PAY":
        return "pending";
      case "TRADE_CLOSED":
        return "closed";
      default:
        return "unknown";
    }
  }
}
