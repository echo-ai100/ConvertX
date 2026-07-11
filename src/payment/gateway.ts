export type PaymentMethod = "alipay" | "wechat";

export type CreateOrderInput = {
  orderNo: string;
  amountRmb: number;
  credits: number;
  subject: string;
};

export type CreateOrderResult =
  | { kind: "qr"; codeUrl: string }
  | { kind: "redirect"; url: string };

export type NotifyResult = {
  orderNo: string;
  success: boolean;
  gatewayTxnId: string;
} | null;

export type QueryResult = "paid" | "pending" | "closed" | "unknown";

export interface PaymentGateway {
  createOrder(input: CreateOrderInput): Promise<CreateOrderResult>;
  parseNotify(
    headers: Record<string, string | undefined>,
    rawBody: string,
  ): Promise<NotifyResult>;
  queryOrder(orderNo: string): Promise<QueryResult>;
}
