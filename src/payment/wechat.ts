import { randomBytes } from "node:crypto";
import type {
  CreateOrderInput,
  CreateOrderResult,
  NotifyResult,
  PaymentGateway,
  QueryResult,
} from "./gateway";
import { aesGcmDecrypt, rsaSignSha256, rsaVerifySha256 } from "./crypto";

export type WechatGatewayConfig = {
  appId: string;
  mchId: string;
  apiV3Key: string;
  serial: string;
  privateKeyPem: string;
  platformCertPem: string;
  notifyUrl: string;
};

const API_BASE = "https://api.mch.weixin.qq.com";

// Align the gateway's own expiry with reconcile.ts's EXPIRE_AFTER_MS (2h), so
// WeChat itself stops accepting payment for an order close to when we give up
// on it locally, narrowing the window in which a payment can complete after
// we've already marked the order 'expired'.
const ORDER_EXPIRE_MS = 2 * 60 * 60 * 1000;

type FetchFn = typeof fetch;

// WeChat Pay APIv3 requires time_expire as RFC3339 (e.g.
// "2018-06-08T10:34:56+08:00"); any valid timezone offset is accepted, so we
// use +00:00 to avoid manual timezone arithmetic.
function formatWechatTimeExpire(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

export class WechatGateway implements PaymentGateway {
  private readonly config: WechatGatewayConfig;
  private readonly fetchFn: FetchFn;

  constructor(config: WechatGatewayConfig, fetchFn: FetchFn = globalThis.fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  private buildAuthHeader(method: string, urlPath: string, body: string): string {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonceStr = randomBytes(16).toString("hex");
    const signMessage = `${method}\n${urlPath}\n${timestamp}\n${nonceStr}\n${body}\n`;
    const signature = rsaSignSha256(signMessage, this.config.privateKeyPem);
    return `WECHATPAY2-SHA256-RSA2048 mchid="${this.config.mchId}",nonce_str="${nonceStr}",timestamp="${timestamp}",serial_no="${this.config.serial}",signature="${signature}"`;
  }

  async createOrder(input: CreateOrderInput): Promise<CreateOrderResult> {
    const urlPath = "/v3/pay/transactions/native";
    const body = JSON.stringify({
      appid: this.config.appId,
      mchid: this.config.mchId,
      description: input.subject,
      out_trade_no: input.orderNo,
      notify_url: this.config.notifyUrl,
      amount: {
        total: Math.round(input.amountRmb * 100),
      },
      time_expire: formatWechatTimeExpire(new Date(Date.now() + ORDER_EXPIRE_MS)),
    });
    const authorization = this.buildAuthHeader("POST", urlPath, body);
    const response = await this.fetchFn(`${API_BASE}${urlPath}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: authorization,
      },
      body,
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      throw new Error(
        `WeChat createOrder failed: HTTP ${response.status} ${response.statusText} ${errText}`,
      );
    }
    const data = (await response.json()) as { code_url?: string };
    if (!data.code_url) {
      throw new Error("WeChat createOrder response missing code_url");
    }
    return { kind: "qr", codeUrl: data.code_url };
  }

  async parseNotify(
    headers: Record<string, string | undefined>,
    rawBody: string,
  ): Promise<NotifyResult> {
    const timestamp = headers["wechatpay-timestamp"];
    const nonce = headers["wechatpay-nonce"];
    const signature = headers["wechatpay-signature"];
    if (!timestamp || !nonce || !signature) {
      return null;
    }
    const signMessage = `${timestamp}\n${nonce}\n${rawBody}\n`;
    const verified = rsaVerifySha256(signMessage, signature, this.config.platformCertPem);
    if (!verified) {
      return null;
    }

    const payload = JSON.parse(rawBody) as {
      resource: { ciphertext: string; nonce: string; associated_data: string };
    };
    const { ciphertext, nonce: resourceNonce, associated_data } = payload.resource;
    const plaintext = aesGcmDecrypt(
      this.config.apiV3Key,
      resourceNonce,
      associated_data,
      ciphertext,
    );
    const transaction = JSON.parse(plaintext) as {
      out_trade_no: string;
      trade_state: string;
      transaction_id: string;
      amount?: { total: number };
    };

    // amount.total is FEN (integer, 1/100 yuan); convert to yuan to compare
    // against the payments row's amount_rmb.
    const amountRmb = (transaction.amount?.total ?? NaN) / 100;
    if (!Number.isFinite(amountRmb)) {
      return null;
    }

    return {
      orderNo: transaction.out_trade_no,
      success: transaction.trade_state === "SUCCESS",
      gatewayTxnId: transaction.transaction_id,
      amountRmb,
    };
  }

  async queryOrder(orderNo: string): Promise<QueryResult> {
    const urlPath = `/v3/pay/transactions/out-trade-no/${orderNo}`;
    const query = `?mchid=${this.config.mchId}`;
    const authorization = this.buildAuthHeader("GET", `${urlPath}${query}`, "");
    const response = await this.fetchFn(`${API_BASE}${urlPath}${query}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: authorization,
      },
    });
    const timestamp = response.headers.get("wechatpay-timestamp");
    const nonce = response.headers.get("wechatpay-nonce");
    const signature = response.headers.get("wechatpay-signature");
    const rawBody = await response.text();
    if (!timestamp || !nonce || !signature) {
      return "unknown";
    }
    const signMessage = `${timestamp}\n${nonce}\n${rawBody}\n`;
    const verified = rsaVerifySha256(signMessage, signature, this.config.platformCertPem);
    if (!verified) {
      return "unknown";
    }

    const data = JSON.parse(rawBody) as { trade_state: string };
    switch (data.trade_state) {
      case "SUCCESS":
        return "paid";
      case "NOTPAY":
      case "USERPAYING":
        return "pending";
      case "CLOSED":
      case "REVOKED":
      case "PAYERROR":
        return "closed";
      default:
        return "unknown";
    }
  }
}
