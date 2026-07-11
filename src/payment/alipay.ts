import type {
  CreateOrderInput,
  CreateOrderResult,
  NotifyResult,
  PaymentGateway,
  QueryResult,
} from "./gateway";
import { buildAlipaySignContent, rsaSignSha256, rsaVerifySha256 } from "./crypto";

export type AlipayGatewayConfig = {
  appId: string;
  privateKeyPem: string;
  alipayPublicKeyPem: string;
  notifyUrl: string;
  returnUrl: string;
  gatewayUrl?: string;
};

const DEFAULT_GATEWAY_URL = "https://openapi.alipay.com/gateway.do";

type FetchFn = typeof fetch;

export class AlipayGateway implements PaymentGateway {
  private readonly config: AlipayGatewayConfig;
  private readonly fetchFn: FetchFn;

  constructor(config: AlipayGatewayConfig, fetchFn: FetchFn = globalThis.fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  private get gatewayUrl(): string {
    return this.config.gatewayUrl ?? DEFAULT_GATEWAY_URL;
  }

  private buildPublicParams(
    method: string,
    bizContent: Record<string, unknown>,
  ): Record<string, string> {
    return {
      app_id: this.config.appId,
      method,
      charset: "utf-8",
      sign_type: "RSA2",
      timestamp: new Date().toISOString().slice(0, 19).replace("T", " "),
      version: "1.0",
      notify_url: this.config.notifyUrl,
      biz_content: JSON.stringify(bizContent),
    };
  }

  private sign(params: Record<string, string>): string {
    return rsaSignSha256(buildAlipaySignContent(params), this.config.privateKeyPem);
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

    const outTradeNo = params.out_trade_no;
    const tradeNo = params.trade_no;
    if (!outTradeNo || !tradeNo) {
      return null;
    }
    const tradeStatus = params.trade_status;
    const success = tradeStatus === "TRADE_SUCCESS" || tradeStatus === "TRADE_FINISHED";
    return {
      orderNo: outTradeNo,
      success,
      gatewayTxnId: tradeNo,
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
    const data = (await response.json()) as Record<string, unknown>;
    const result = data["alipay_trade_query_response"] as Record<string, string> | undefined;
    const responseSign = data["sign"] as string | undefined;
    if (!result || !responseSign) {
      return "unknown";
    }
    const verified = rsaVerifySha256(
      JSON.stringify(result),
      responseSign,
      this.config.alipayPublicKeyPem,
    );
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
