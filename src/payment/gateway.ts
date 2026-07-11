export type PaymentMethod = "alipay" | "wechat";

export type CreateOrderInput = {
  orderNo: string;
  amountRmb: number;
  credits: number;
  subject: string;
};

export type CreateOrderResult = { kind: "qr"; codeUrl: string } | { kind: "redirect"; url: string };

export type NotifyResult = {
  orderNo: string;
  success: boolean;
  gatewayTxnId: string;
  // The amount the gateway reports as paid for this order, in RMB yuan.
  // Callers (fulfillPayment) compare this against the payments row's
  // amount_rmb before granting credits, so a forged/tampered notify that
  // still carries a validly-signed body cannot grant more credits than the
  // order was actually created for.
  amountRmb: number;
} | null;

export type QueryResult = "paid" | "pending" | "closed" | "unknown";

export interface PaymentGateway {
  createOrder(input: CreateOrderInput): Promise<CreateOrderResult>;
  parseNotify(headers: Record<string, string | undefined>, rawBody: string): Promise<NotifyResult>;
  queryOrder(orderNo: string): Promise<QueryResult>;
}
