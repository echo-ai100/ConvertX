# 支付对接 实施计划(SaaS 生产化 3/4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用微信支付 Native(APIv3 扫码)和支付宝电脑网站支付替换现有 mock 支付,包含签名/验签、幂等发放积分、订单对账兜底。

**Architecture:** 直接用 Node crypto 实现两家网关的签名与验签(不依赖第三方 SDK,规避 Bun 兼容风险,且纯函数可单测)。网关的 HTTP 传输层通过注入的 `fetch` 抽象,单测用 mock transport + 自签测试密钥;发放积分的money 核心走 SQLite 事务并对 in-memory DB 单测。真实网关联调需商户资质,列为唯一的人工延后项。

**Tech Stack:** Bun + Elysia、bun:test、Bun SQLite、node:crypto(已验证支持 RSA-SHA256 / AES-256-GCM)、qrcode(SVG 生成,任务内验证 Bun 导入)。

**设计文档:** `docs/superpowers/specs/2026-07-10-saas-production-design.md` 第一节。

## Global Constraints

- 分支 `feat/payment-integration`(基于 feat/conversion-hardening)
- 运行时 Bun,测试 `bun test`;每任务 `bun run lint:tsc` 干净;提交 conventional commits
- 商户订单号格式:`CX` + 14位时间戳(YYYYMMDDHHmmss)+ 6位随机数字;`payments.order_no` 唯一
- 幂等铁律:通知回调只在订单 `pending` 时发放积分并置 `completed`;发放积分、改订单状态、写 credit_transactions 必须在同一 SQLite 事务内;重复通知返回成功应答不重复发放
- 金额:内部积分与人民币比例沿用 RECHARGE_PACKAGES;传给网关的金额单位——微信用「分」(整数),支付宝用「元」(两位小数字符串)
- 回调接口免登录鉴权(auth: false),安全性完全依赖验签
- 新增文案同时加 `enDefaults`(扁平)与 `zh-CN.json`(嵌套)
- 不修改工作区已有的未提交文件

## 前置结论(已核实)

- `payments` 表现有列:id, user_id, amount_rmb(REAL), credits_granted, payment_method, payment_status(默认 pending), transaction_id, date_created。DB 迁移用 `PRAGMA user_version`,当前版本 3,本计划加 version 4。
- 现有 mock 流程:POST /recharge/pay 建单 → createPaymentRequest 返回 paymentUrl → 跳 mock-pay 页 → POST mock-pay 置 completed。保留 mock 作为 `PAYMENT_PROVIDER=mock` 分支不动,live 分支走真实网关。
- `addCredits(userId, amount, type, description, referenceId)` 与 `recordCreditTransaction` 已存在于 billing.ts;但它们各自独立 UPDATE+INSERT,非事务——本计划新增专用的事务化发放函数,不复用。
- Bun `node:crypto` 已验证:RSA-SHA256 sign/verify、AES-256-GCM decrypt 均可用。

---

### Task 1: DB 迁移 v4 + 商户订单号生成器

**Files:**
- Modify: `src/db/db.ts`(追加 version 4 迁移块)
- Create: `src/payment/orderNo.ts`
- Test: `tests/payment/orderNo.test.ts`

**Interfaces:**
- Produces: `generateOrderNo(now?: Date, rand?: () => number): string`(格式 `CX`+14位时间+6位随机);payments 新增列 `order_no TEXT`、`paid_at TEXT DEFAULT NULL`、`gateway_txn_id TEXT DEFAULT NULL`,并建唯一索引 `idx_payments_order_no`

- [ ] **Step 1: 写失败的测试**

创建 `tests/payment/orderNo.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { generateOrderNo } from "../../src/payment/orderNo";

describe("generateOrderNo", () => {
  test("formats CX + 14-digit timestamp + 6-digit random", () => {
    const fixed = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
    const no = generateOrderNo(fixed, () => 0.123456);
    expect(no).toMatch(/^CX\d{14}\d{6}$/);
    expect(no.startsWith("CX20260102030405")).toBe(true);
  });
  test("random segment is zero-padded to 6 digits", () => {
    const no = generateOrderNo(new Date(Date.UTC(2026, 0, 1)), () => 0);
    expect(no.slice(-6)).toBe("000000");
  });
  test("two calls differ", () => {
    let r = 0.1;
    const a = generateOrderNo(new Date(Date.UTC(2026, 0, 1)), () => (r += 0.01));
    const b = generateOrderNo(new Date(Date.UTC(2026, 0, 1)), () => (r += 0.01));
    expect(a).not.toBe(b);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `bun test tests/payment/orderNo.test.ts`
Expected: FAIL,模块不存在

- [ ] **Step 3: 实现**

创建 `src/payment/orderNo.ts`:

```ts
export function generateOrderNo(now: Date = new Date(), rand: () => number = Math.random): string {
  const pad = (n: number, len: number) => String(n).padStart(len, "0");
  const ts =
    now.getUTCFullYear().toString() +
    pad(now.getUTCMonth() + 1, 2) +
    pad(now.getUTCDate(), 2) +
    pad(now.getUTCHours(), 2) +
    pad(now.getUTCMinutes(), 2) +
    pad(now.getUTCSeconds(), 2);
  const random = pad(Math.floor(rand() * 1_000_000), 6);
  return `CX${ts}${random}`;
}
```

`src/db/db.ts` 末尾 version 3 块之后追加:

```ts
if (dbVersion === 3) {
  db.exec(`
    ALTER TABLE payments ADD COLUMN order_no TEXT DEFAULT NULL;
    ALTER TABLE payments ADD COLUMN paid_at TEXT DEFAULT NULL;
    ALTER TABLE payments ADD COLUMN gateway_txn_id TEXT DEFAULT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_order_no ON payments(order_no) WHERE order_no IS NOT NULL;
    PRAGMA user_version = 4;
  `);
  console.log("Updated database to version 4.");
  dbVersion = 4;
}
```

(部分唯一索引 `WHERE order_no IS NOT NULL` 允许历史 mock 单的 NULL 共存。)

- [ ] **Step 4: 确认通过 + 迁移冒烟**

Run: `bun test tests/payment/orderNo.test.ts && bun run lint:tsc`
迁移冒烟(用临时 DB 验证 version 到 4 且列存在):
```bash
JWT_SECRET=test bun -e 'import db from "./src/db/db"; const v=db.query("PRAGMA user_version").get(); console.log(v); console.log(db.query("PRAGMA table_info(payments)").all().map(c=>c.name).join(","))'
```
Expected: user_version 4;列含 order_no,paid_at,gateway_txn_id。(注意:这会写实际 ./data/mydb.sqlite,冒烟后如需回滚可无视——迁移幂等。)

- [ ] **Step 5: 提交**

```bash
git add src/payment/orderNo.ts src/db/db.ts tests/payment/orderNo.test.ts
git commit -m "feat(payment): add order_no schema migration and order number generator"
```

---

### Task 2: 支付环境配置 + 网关接口类型

**Files:**
- Modify: `src/helpers/env.ts`
- Create: `src/payment/gateway.ts`(接口与共享类型)
- Modify: `src/helpers/recharge.ts`(废弃旧占位类型,保留 mock 相关)

**Interfaces:**
- Produces: env 新增 `PUBLIC_URL`、微信(`WECHAT_APP_ID`/`WECHAT_MCH_ID`/`WECHAT_API_V3_KEY`/`WECHAT_CERT_SERIAL`/`WECHAT_PRIVATE_KEY`/`WECHAT_PLATFORM_CERT`)、支付宝(`ALIPAY_APP_ID`/`ALIPAY_PRIVATE_KEY`/`ALIPAY_PUBLIC_KEY`)。`gateway.ts` 导出:
  - `type CreateOrderInput = { orderNo: string; amountRmb: number; credits: number; subject: string }`
  - `type CreateOrderResult = { kind: "qr"; codeUrl: string } | { kind: "redirect"; url: string }`
  - `type NotifyResult = { orderNo: string; success: boolean; gatewayTxnId: string } | null`(null = 验签失败)
  - `type QueryResult = "paid" | "pending" | "closed" | "unknown"`
  - `interface PaymentGateway { createOrder(input): Promise<CreateOrderResult>; parseNotify(headers, rawBody): Promise<NotifyResult>; queryOrder(orderNo): Promise<QueryResult> }`

- [ ] **Step 1: env 追加**

`src/helpers/env.ts` 末尾追加(私钥/证书用文件路径或直接 PEM 内容,这里取 PEM 字符串,便于容器 env 注入;空字符串默认):

```ts
export const PUBLIC_URL = process.env.PUBLIC_URL ?? "";
export const WECHAT_APP_ID = process.env.WECHAT_APP_ID ?? "";
export const WECHAT_MCH_ID = process.env.WECHAT_MCH_ID ?? "";
export const WECHAT_API_V3_KEY = process.env.WECHAT_API_V3_KEY ?? "";
export const WECHAT_CERT_SERIAL = process.env.WECHAT_CERT_SERIAL ?? "";
export const WECHAT_PRIVATE_KEY = process.env.WECHAT_PRIVATE_KEY ?? "";
export const WECHAT_PLATFORM_CERT = process.env.WECHAT_PLATFORM_CERT ?? "";
export const ALIPAY_APP_ID = process.env.ALIPAY_APP_ID ?? "";
export const ALIPAY_PRIVATE_KEY = process.env.ALIPAY_PRIVATE_KEY ?? "";
export const ALIPAY_PUBLIC_KEY = process.env.ALIPAY_PUBLIC_KEY ?? "";
```

- [ ] **Step 2: 网关接口**

创建 `src/payment/gateway.ts`,仅类型/接口(无实现):

```ts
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
```

- [ ] **Step 3: 校验**

Run: `bun run lint:tsc`(仅类型改动,无测试)
Expected: 干净

- [ ] **Step 4: 提交**

```bash
git add src/helpers/env.ts src/payment/gateway.ts
git commit -m "feat(payment): add gateway interface and payment env config"
```

---

### Task 3: 签名与加解密纯函数

**Files:**
- Create: `src/payment/crypto.ts`
- Test: `tests/payment/crypto.test.ts`

**Interfaces:**
- Produces:
  - `rsaSignSha256(message: string, privateKeyPem: string): string`(返回 base64,微信/支付宝签名同原语)
  - `rsaVerifySha256(message: string, signatureB64: string, publicKeyPem: string): boolean`
  - `aesGcmDecrypt(keyUtf8: string, nonce: string, associatedData: string, ciphertextB64: string): string`(微信回调 resource 解密,key 是 APIv3Key 的 32 字节 utf8)
  - `buildAlipaySignContent(params: Record<string, string>): string`(按 key 字典序、跳过空值与 sign/sign_type,拼 `k=v&...`)

- [ ] **Step 1: 写失败的测试**

创建 `tests/payment/crypto.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, createCipheriv, randomBytes } from "node:crypto";
import {
  aesGcmDecrypt,
  buildAlipaySignContent,
  rsaSignSha256,
  rsaVerifySha256,
} from "../../src/payment/crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const pubPem = publicKey.export({ type: "spki", format: "pem" }).toString();

describe("rsa sign/verify", () => {
  test("verify accepts a genuine signature", () => {
    const sig = rsaSignSha256("hello", privPem);
    expect(rsaVerifySha256("hello", sig, pubPem)).toBe(true);
  });
  test("verify rejects a tampered message", () => {
    const sig = rsaSignSha256("hello", privPem);
    expect(rsaVerifySha256("hello-evil", sig, pubPem)).toBe(false);
  });
  test("verify rejects garbage signature without throwing", () => {
    expect(rsaVerifySha256("hello", "not-base64!!", pubPem)).toBe(false);
  });
});

describe("aesGcmDecrypt (WeChat APIv3 callback)", () => {
  test("decrypts what the gateway would encrypt", () => {
    const key = "12345678901234567890123456789012"; // 32 bytes utf8
    const nonce = "abcdefghijkl"; // 12 bytes
    const aad = "transaction";
    const plaintext = '{"out_trade_no":"CX1"}';
    const cipher = createCipheriv("aes-256-gcm", Buffer.from(key), Buffer.from(nonce));
    cipher.setAAD(Buffer.from(aad));
    let enc = cipher.update(plaintext, "utf8");
    enc = Buffer.concat([enc, cipher.final()]);
    const combined = Buffer.concat([enc, cipher.getAuthTag()]).toString("base64");
    expect(aesGcmDecrypt(key, nonce, aad, combined)).toBe(plaintext);
  });
});

describe("buildAlipaySignContent", () => {
  test("sorts keys, skips empty and sign fields", () => {
    const content = buildAlipaySignContent({
      app_id: "2021",
      biz_content: "{}",
      sign: "xxx",
      sign_type: "RSA2",
      charset: "",
      method: "alipay.trade.page.pay",
    });
    expect(content).toBe("app_id=2021&biz_content={}&method=alipay.trade.page.pay");
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `bun test tests/payment/crypto.test.ts`
Expected: FAIL,模块不存在

- [ ] **Step 3: 实现**

创建 `src/payment/crypto.ts`:

```ts
import { createDecipheriv, createSign, createVerify } from "node:crypto";

export function rsaSignSha256(message: string, privateKeyPem: string): string {
  const signer = createSign("RSA-SHA256");
  signer.update(message, "utf8");
  signer.end();
  return signer.sign(privateKeyPem, "base64");
}

export function rsaVerifySha256(
  message: string,
  signatureB64: string,
  publicKeyPem: string,
): boolean {
  try {
    const verifier = createVerify("RSA-SHA256");
    verifier.update(message, "utf8");
    verifier.end();
    return verifier.verify(publicKeyPem, signatureB64, "base64");
  } catch {
    return false;
  }
}

// WeChat APIv3: resource.ciphertext 是 AES-256-GCM,末 16 字节为 auth tag
export function aesGcmDecrypt(
  keyUtf8: string,
  nonce: string,
  associatedData: string,
  ciphertextB64: string,
): string {
  const data = Buffer.from(ciphertextB64, "base64");
  const authTag = data.subarray(data.length - 16);
  const body = data.subarray(0, data.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyUtf8, "utf8"), Buffer.from(nonce, "utf8"));
  decipher.setAAD(Buffer.from(associatedData, "utf8"));
  decipher.setAuthTag(authTag);
  return decipher.update(body) + decipher.final("utf8");
}

// 支付宝待签名串:按参数名 ASCII 升序,跳过空值、sign、sign_type
export function buildAlipaySignContent(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((k) => k !== "sign" && k !== "sign_type" && params[k] !== "" && params[k] != null)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("&");
}
```

- [ ] **Step 4: 确认通过**

Run: `bun test tests/payment/crypto.test.ts && bun run lint:tsc`
Expected: 全绿

- [ ] **Step 5: 提交**

```bash
git add src/payment/crypto.ts tests/payment/crypto.test.ts
git commit -m "feat(payment): add RSA signing and AES-GCM helpers for gateways"
```

---

### Task 4: 微信支付 Native 网关

**Files:**
- Create: `src/payment/wechat.ts`
- Test: `tests/payment/wechat.test.ts`

**Interfaces:**
- Consumes: Task 2 类型、Task 3 crypto、Task 1 无关。构造函数注入配置与 `fetch`(默认 globalThis.fetch)以便 mock 传输。
- Produces: `class WechatGateway implements PaymentGateway`,构造 `new WechatGateway(config, fetchFn?)`;`config` 含 appId/mchId/apiV3Key/serial/privateKeyPem/platformCertPem/notifyUrl

**要点(APIv3 Native):**
- createOrder:POST `https://api.mch.weixin.qq.com/v3/pay/transactions/native`,body 含 appid/mchid/description/out_trade_no/notify_url/amount.total(分,`Math.round(amountRmb*100)`)。Authorization 头是 `WECHATPAY2-SHA256-RSA2048 mchid="..",nonce_str="..",timestamp="..",serial_no="..",signature=".."`,签名串为 `METHOD\nURL_PATH\ntimestamp\nnonce\nbody\n`,用 rsaSignSha256。返回 `{ kind: "qr", codeUrl: <code_url> }`。
- parseNotify:body 是 JSON,取 `resource`(含 ciphertext/nonce/associated_data),用 aesGcmDecrypt(apiV3Key) 解出交易明文,读 out_trade_no、trade_state(`SUCCESS`)、transaction_id。**验签**:用 headers 的 `Wechatpay-Timestamp/Nonce/Signature` 与 rawBody 拼 `timestamp\nnonce\nbody\n`,rsaVerifySha256(platformCertPem);验签失败返回 null。
- queryOrder:GET `/v3/pay/transactions/out-trade-no/{orderNo}?mchid=..`,同样带签名头,读 trade_state 映射到 QueryResult。

- [ ] **Step 1: 写失败的测试**

创建 `tests/payment/wechat.test.ts`(用生成密钥对模拟商户私钥与平台证书;mock fetch 返回构造好的响应;验证 createOrder 发出的请求带签名头且 body 金额是分、parseNotify 能解密+验签+幂等信息、篡改签名被拒):

```ts
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, createCipheriv } from "node:crypto";
import { WechatGateway } from "../../src/payment/wechat";
import { rsaSignSha256 } from "../../src/payment/crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const merchantPriv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const platformPriv = generateKeyPairSync("rsa", { modulusLength: 2048 });
const platformPrivPem = platformPriv.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const platformPubPem = platformPriv.publicKey.export({ type: "spki", format: "pem" }).toString();
const apiV3Key = "12345678901234567890123456789012";

const config = {
  appId: "wxapp",
  mchId: "160000",
  apiV3Key,
  serial: "SERIAL123",
  privateKeyPem: merchantPriv,
  platformCertPem: platformPubPem,
  notifyUrl: "https://example.com/recharge/notify/wechat",
};

test("createOrder posts amount in fen with a signed auth header and returns code_url", async () => {
  let captured: { url: string; init: RequestInit } | null = null;
  const fakeFetch = async (url: string, init: RequestInit) => {
    captured = { url, init };
    return new Response(JSON.stringify({ code_url: "weixin://wxpay/bizpayurl?pr=abc" }), { status: 200 });
  };
  const gw = new WechatGateway(config, fakeFetch as typeof fetch);
  const res = await gw.createOrder({ orderNo: "CX1", amountRmb: 5, credits: 50, subject: "Credits" });
  expect(res).toEqual({ kind: "qr", codeUrl: "weixin://wxpay/bizpayurl?pr=abc" });
  const body = JSON.parse((captured!.init.body as string));
  expect(body.amount.total).toBe(500);
  expect(body.out_trade_no).toBe("CX1");
  expect(String((captured!.init.headers as Record<string,string>).Authorization)).toContain("WECHATPAY2-SHA256-RSA2048");
});

test("parseNotify decrypts, verifies platform signature, returns success", async () => {
  const plaintext = JSON.stringify({ out_trade_no: "CX1", trade_state: "SUCCESS", transaction_id: "4200001" });
  const nonce = "abcdefghijkl";
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(apiV3Key), Buffer.from(nonce));
  cipher.setAAD(Buffer.from("transaction"));
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]).toString("base64");
  const rawBody = JSON.stringify({ resource: { ciphertext: enc, nonce, associated_data: "transaction" } });
  const ts = "1700000000", wxNonce = "xyz";
  const signature = rsaSignSha256(`${ts}\n${wxNonce}\n${rawBody}\n`, platformPrivPem);
  const gw = new WechatGateway(config, (async () => new Response("")) as typeof fetch);
  const result = await gw.parseNotify(
    { "wechatpay-timestamp": ts, "wechatpay-nonce": wxNonce, "wechatpay-signature": signature },
    rawBody,
  );
  expect(result).toEqual({ orderNo: "CX1", success: true, gatewayTxnId: "4200001" });
});

test("parseNotify returns null on bad signature", async () => {
  const rawBody = JSON.stringify({ resource: { ciphertext: "x", nonce: "y", associated_data: "transaction" } });
  const gw = new WechatGateway(config, (async () => new Response("")) as typeof fetch);
  const result = await gw.parseNotify(
    { "wechatpay-timestamp": "1", "wechatpay-nonce": "n", "wechatpay-signature": "AAAA" },
    rawBody,
  );
  expect(result).toBeNull();
});
```

- [ ] **Step 2: 运行确认失败**

Run: `bun test tests/payment/wechat.test.ts`
Expected: FAIL,模块不存在

- [ ] **Step 3: 实现**

创建 `src/payment/wechat.ts`。关键:验签**先于**解密(避免对未验证密文做处理),trade_state 非 SUCCESS 时 `success:false`。实现 createOrder/parseNotify/queryOrder。签名 nonce 用 `crypto.randomBytes(16).toString("hex")`,timestamp 用 `Math.floor(Date.now()/1000)`。queryOrder 的 trade_state 映射:`SUCCESS→paid`,`NOTPAY/USERPAYING→pending`,`CLOSED/REVOKED/PAYERROR→closed`,其他→unknown。

（实现者按接口与测试补全;若微信响应体字段名与测试假设不符,以官方 APIv3 文档字段为准并同步调整测试。）

- [ ] **Step 4: 确认通过**

Run: `bun test tests/payment/wechat.test.ts && bun run lint:tsc`
Expected: 全绿

- [ ] **Step 5: 提交**

```bash
git add src/payment/wechat.ts tests/payment/wechat.test.ts
git commit -m "feat(payment): implement WeChat Pay Native gateway with signed callbacks"
```

---

### Task 5: 支付宝电脑网站支付网关

**Files:**
- Create: `src/payment/alipay.ts`
- Test: `tests/payment/alipay.test.ts`

**Interfaces:**
- Consumes: Task 2 类型、Task 3 crypto。构造 `new AlipayGateway(config, fetchFn?)`;config 含 appId/privateKeyPem/alipayPublicKeyPem/notifyUrl/returnUrl/gatewayUrl(默认 `https://openapi.alipay.com/gateway.do`)
- Produces: `class AlipayGateway implements PaymentGateway`

**要点(电脑网站支付 alipay.trade.page.pay):**
- createOrder:构造公共参数(app_id/method=`alipay.trade.page.pay`/charset=utf-8/sign_type=RSA2/timestamp/version=1.0/notify_url/return_url)+ biz_content(JSON:out_trade_no/total_amount(元,两位小数字符串)/subject/product_code=`FAST_INSTANT_TRADE_PAY`)。用 buildAlipaySignContent 拼串、rsaSignSha256 签名,追加 `sign`。返回 `{ kind:"redirect", url: gatewayUrl + "?" + querystring(含 URL 编码的各参数与 sign) }`。
- parseNotify:body 是 form-urlencoded 字符串,解析成 params;取出 `sign`,用 buildAlipaySignContent(剩余参数)+ rsaVerifySha256(alipayPublicKeyPem, sign) 验签;验签失败返回 null。读 out_trade_no、trade_status(`TRADE_SUCCESS`/`TRADE_FINISHED`→success)、trade_no。
- queryOrder:调用 alipay.trade.query,验签响应,映射 trade_status。

- [ ] **Step 1: 写失败的测试**

创建 `tests/payment/alipay.test.ts`(用生成密钥对;createOrder 返回的 url 含 sign 且能被公钥验;parseNotify 对自签的 form body 验签通过、篡改被拒):

```ts
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { AlipayGateway } from "../../src/payment/alipay";
import { buildAlipaySignContent, rsaSignSha256 } from "../../src/payment/crypto";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const appPriv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const appPub = publicKey.export({ type: "spki", format: "pem" }).toString();

const config = {
  appId: "2021000",
  privateKeyPem: appPriv,
  alipayPublicKeyPem: appPub, // 测试里用自己的公钥模拟支付宝公钥
  notifyUrl: "https://example.com/recharge/notify/alipay",
  returnUrl: "https://example.com/recharge",
};

test("createOrder returns a signed redirect url with total_amount in yuan", async () => {
  const gw = new AlipayGateway(config);
  const res = await gw.createOrder({ orderNo: "CX2", amountRmb: 10, credits: 100, subject: "Credits" });
  expect(res.kind).toBe("redirect");
  const url = new URL((res as { url: string }).url);
  expect(url.searchParams.get("app_id")).toBe("2021000");
  expect(url.searchParams.get("sign")).toBeTruthy();
  const biz = JSON.parse(url.searchParams.get("biz_content")!);
  expect(biz.total_amount).toBe("10.00");
  expect(biz.out_trade_no).toBe("CX2");
});

test("parseNotify verifies a genuine notification", async () => {
  const params: Record<string, string> = {
    out_trade_no: "CX2", trade_status: "TRADE_SUCCESS", trade_no: "2026999", app_id: "2021000",
  };
  params.sign = rsaSignSha256(buildAlipaySignContent(params), appPriv);
  const body = new URLSearchParams(params).toString();
  const gw = new AlipayGateway(config);
  const result = await gw.parseNotify({}, body);
  expect(result).toEqual({ orderNo: "CX2", success: true, gatewayTxnId: "2026999" });
});

test("parseNotify rejects a tampered amount", async () => {
  const params: Record<string, string> = { out_trade_no: "CX2", trade_status: "TRADE_SUCCESS", trade_no: "1" };
  params.sign = rsaSignSha256(buildAlipaySignContent(params), appPriv);
  params.trade_status = "TRADE_SUCCESS_TAMPERED";
  const body = new URLSearchParams(params).toString();
  const gw = new AlipayGateway(config);
  expect(await gw.parseNotify({}, body)).toBeNull();
});
```

- [ ] **Step 2: 运行确认失败** → **Step 3: 实现** → **Step 4: 确认通过**

Run 每步 `bun test tests/payment/alipay.test.ts`;实现遵循接口与要点,最终 `bun test && bun run lint:tsc` 全绿。

- [ ] **Step 5: 提交**

```bash
git add src/payment/alipay.ts tests/payment/alipay.test.ts
git commit -m "feat(payment): implement Alipay page-pay gateway with signed notifications"
```

---

### Task 6: 幂等发放积分服务

**Files:**
- Create: `src/payment/fulfillment.ts`
- Test: `tests/payment/fulfillment.test.ts`

**Interfaces:**
- Produces: `fulfillPayment(database, orderNo: string, gatewayTxnId: string, now?: () => string): "granted" | "already" | "not_found"` — 事务内:仅当订单 `pending` 时,给用户加 credits_granted、写 credit_transactions(type `recharge`)、置 payment_status=`completed`+paid_at+gateway_txn_id;已完成返回 `already`(不重复发放);订单不存在返回 `not_found`

- [ ] **Step 1: 写失败的测试**

创建 `tests/payment/fulfillment.test.ts`(in-memory DB,建 users/payments/credit_transactions 最小表;验证首次发放加分、二次调用不重复加分、并发/重复通知幂等、未知订单):

```ts
import { describe, expect, test, beforeEach } from "bun:test";
import { Database } from "bun:sqlite";
import { fulfillPayment } from "../../src/payment/fulfillment";

function makeDb() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, credits INTEGER DEFAULT 0);
    CREATE TABLE payments (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount_rmb REAL,
      credits_granted INTEGER, payment_method TEXT, payment_status TEXT DEFAULT 'pending',
      order_no TEXT, paid_at TEXT, gateway_txn_id TEXT, date_created TEXT);
    CREATE TABLE credit_transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, amount INTEGER,
      type TEXT, reference_id INTEGER, description TEXT, date_created TEXT);
    INSERT INTO users (id, credits) VALUES (1, 0);
    INSERT INTO payments (user_id, amount_rmb, credits_granted, payment_method, payment_status, order_no, date_created)
      VALUES (1, 5, 50, 'wechat', 'pending', 'CX1', '2026-01-01');
  `);
  return db;
}

test("first fulfillment grants credits and completes the order", () => {
  const db = makeDb();
  expect(fulfillPayment(db, "CX1", "TXN9", () => "2026-01-02")).toBe("granted");
  expect((db.query("SELECT credits FROM users WHERE id=1").get() as any).credits).toBe(50);
  const p = db.query("SELECT * FROM payments WHERE order_no='CX1'").get() as any;
  expect(p.payment_status).toBe("completed");
  expect(p.gateway_txn_id).toBe("TXN9");
  expect((db.query("SELECT COUNT(*) c FROM credit_transactions").get() as any).c).toBe(1);
});

test("duplicate notification does not double-grant", () => {
  const db = makeDb();
  fulfillPayment(db, "CX1", "TXN9");
  expect(fulfillPayment(db, "CX1", "TXN9")).toBe("already");
  expect((db.query("SELECT credits FROM users WHERE id=1").get() as any).credits).toBe(50);
  expect((db.query("SELECT COUNT(*) c FROM credit_transactions").get() as any).c).toBe(1);
});

test("unknown order returns not_found", () => {
  expect(fulfillPayment(makeDb(), "NOPE", "T")).toBe("not_found");
});
```

- [ ] **Step 2: 失败 → Step 3: 实现**

创建 `src/payment/fulfillment.ts`,用 `database.transaction(() => {...})()` 包裹;先 `SELECT` 订单锁定判断状态(SQLite 事务串行化足够),`UPDATE payments SET payment_status='completed' WHERE order_no=? AND payment_status='pending'`,用 `.changes` 判断是否本次抢到;抢到才加分+写流水。类型用 bun:sqlite 的 `Database`。

- [ ] **Step 4: 确认通过 → Step 5: 提交**

```bash
git add src/payment/fulfillment.ts tests/payment/fulfillment.test.ts
git commit -m "feat(payment): add idempotent transactional credit fulfillment"
```

---

### Task 7: 网关工厂 + 路由接线(建单/二维码/回调/轮询)

**Files:**
- Create: `src/payment/index.ts`(工厂 `getGateway(method): PaymentGateway`,读 env 组装配置)
- Modify: `src/pages/recharge.tsx`(POST /recharge/pay live 分支、二维码等待页、GET /recharge/status/:id)
- Create: `src/pages/paymentNotify.tsx`(POST /recharge/notify/wechat、/recharge/notify/alipay,免登录)
- Modify: `src/index.tsx`(挂载 paymentNotify)
- Modify: `src/locales/index.ts`、`src/locales/zh-CN.json`
- Add dependency: `qrcode`

**Interfaces:**
- Consumes: Task 4/5 网关、Task 6 fulfillment、Task 1 generateOrderNo
- Produces: 完整的真实支付下单→展示→回调→发放→轮询跳转闭环

- [ ] **Step 1: 验证 qrcode 可在 Bun 服务端生成 SVG**

```bash
bun add qrcode @types/qrcode
bun -e 'import QRCode from "qrcode"; QRCode.toString("weixin://test",{type:"svg"}).then(s=>console.log(s.slice(0,40)))'
```
Expected: 输出 SVG 头 `<svg ...`。若失败,改用 `QRCode.toDataURL`(PNG dataURL)嵌 `<img>`;两者皆不行则 STOP 报告。

- [ ] **Step 2: 网关工厂**

创建 `src/payment/index.ts`:`getGateway(method: PaymentMethod): PaymentGateway`——method=wechat 时用 env 的微信配置 new WechatGateway,alipay 时 new AlipayGateway;notifyUrl 用 `${PUBLIC_URL}/recharge/notify/{method}`,returnUrl 用 `${PUBLIC_URL}/recharge`。缺关键配置时 throw(路由 catch 后回 `?error=payment-config`)。

- [ ] **Step 3: 建单接入(recharge.tsx POST /recharge/pay 的 live 分支)**

当前 live 分支走 createPaymentRequest(mock 风格)。改为:`PAYMENT_PROVIDER==="live"` 时:生成 order_no、INSERT payment(带 order_no)、调 `getGateway(method).createOrder(...)`;wechat 结果 `kind:"qr"` → 存 code_url 到内存/直接带进等待页 URL 参数(简单起见:重定向到 `/recharge/pay-wait/:id`,该页用 order 的 code_url……但 code_url 未落库)。**决定:payments 增列不必要,改为把 code_url 存到一个内存 Map(orderNo→codeUrl,TTL 10 分钟)**,由等待页读取;alipay 结果 `kind:"redirect"` → 直接 302 到该 url。`mock` 分支保持原样。

（实现者:内存 Map 方案避免再加库列;若倾向落库可加 `payments.code_url` 列并在 Task 1 迁移补——但本任务不改迁移,用内存 Map。TTL 用 setTimeout 删除。）

- [ ] **Step 4: 二维码等待页 + 轮询**

新增 GET `/recharge/pay-wait/:paymentId`(auth):校验属主,从内存 Map 取 code_url,用 qrcode 生成 SVG 内联展示;页面含 JS 每 3 秒 `fetch("/recharge/status/:id")`,completed 则 `location = "/recharge?success=1"`。
新增 GET `/recharge/status/:paymentId`(auth):返回 `{ status: payment.payment_status }`。

- [ ] **Step 5: 回调端点**

创建 `src/pages/paymentNotify.tsx`,两个免登录 POST(`auth` 不加,body 取原始文本——Elysia 用 `body` 可能已解析,需拿 rawBody:对 wechat 用 `t.String()` 或从 request 读 `await request.text()`;实现者确认 Elysia 取原始 body 的方式):
- `/recharge/notify/wechat`:读 headers + rawBody → `getGateway("wechat").parseNotify` → null 则返回 401/`{code:"FAIL"}`;非 null 且 success → `fulfillPayment(db, orderNo, txnId)` → 返回微信要求的 `{code:"SUCCESS"}`(HTTP 200);success=false 也返回 200 SUCCESS(已收到,不重试)。
- `/recharge/notify/alipay`:同理,验签成功且 TRADE_SUCCESS → fulfill → 返回纯文本 `success`(支付宝要求);失败返回 `failure`。
挂载到 index.tsx。

- [ ] **Step 6: 文案 + 全量验证**

新增 `recharge.scanToPay`(“请使用微信扫码支付”)、`recharge.waiting`(“等待支付…”)、`recharge.paySuccess` 等,双语。
Run: `bun test && bun run lint:tsc`
冒烟(mock provider 仍可用,不回归):`JWT_SECRET=test BILLING_ENABLED=true bun run dev` 起服务,GET /recharge 正常渲染。

- [ ] **Step 7: 提交**

```bash
git add src/payment/index.ts src/pages/recharge.tsx src/pages/paymentNotify.tsx src/index.tsx src/locales/ package.json bun.lock
git commit -m "feat(payment): wire live gateway ordering, QR wait page and callbacks"
```

---

### Task 8: 订单对账与过期兜底

**Files:**
- Create: `src/payment/reconcile.ts`
- Modify: `src/index.tsx`(定时任务接线,复用 auto-delete 调度模式)
- Test: `tests/payment/reconcile.test.ts`

**Interfaces:**
- Produces: `reconcilePendingOrders(database, gatewayFor: (m) => PaymentGateway, now?: () => number): Promise<{ fulfilled: number; expired: number }>` — 对创建超 5 分钟仍 pending 的订单调 queryOrder:`paid`→fulfillPayment;`closed` 或创建超 2 小时→置 `expired`;`pending`/`unknown` 跳过

- [ ] **Step 1: 写失败的测试**

创建 `tests/payment/reconcile.test.ts`(in-memory DB + 注入假网关返回不同 QueryResult;验证 paid 补单发积分、超时置 expired、近期 pending 不动)。

- [ ] **Step 2: 失败 → Step 3: 实现**

`reconcile.ts` 查 `payment_status='pending' AND order_no IS NOT NULL`,按 date_created 判断年龄,调对应网关 queryOrder,paid 走 fulfillPayment(复用 Task 6,天然幂等),closed/过老置 expired。

- [ ] **Step 4: 定时接线**

`src/index.tsx` 中 auto-delete 调度附近,加一个 `setInterval` 每 2 分钟跑 `reconcilePendingOrders(db, getGateway)`(仅 `PAYMENT_PROVIDER==="live"` 时启用);错误 catch 只 log 不崩。

- [ ] **Step 5: 确认通过 + 提交**

Run: `bun test && bun run lint:tsc`
```bash
git add src/payment/reconcile.ts src/index.tsx tests/payment/reconcile.test.ts
git commit -m "feat(payment): reconcile and expire stale pending orders"
```

---

### Task 9: 环境变量文档 + 商户配置指南

**Files:**
- Modify: `README.md`(env 表追加支付变量——注意工作区 README 有未提交改动,只暂存本任务 hunk)
- Create: `docs/payment-setup.md`(中文:微信商户平台/支付宝开放平台配置步骤、回调地址、密钥/证书获取、PUBLIC_URL 要求、mock↔live 切换)

- [ ] **Step 1: README env 行**

追加 `PUBLIC_URL`、`PAYMENT_PROVIDER`(已存在则更新说明)、微信/支付宝各变量行。用 `git add -p` 只暂存本任务 hunk,`git diff --cached README.md` 验证不含用户既有改动。

- [ ] **Step 2: 配置指南**

`docs/payment-setup.md` 覆盖:两家平台申请与密钥配置、`PUBLIC_URL` 必须是回调可达的 https 公网地址、证书序列号/APIv3Key/应用私钥/平台证书的取得、如何从 mock 切到 live、联调自测清单(下单→扫码/跳转→回调→积分到账→轮询跳转)。

- [ ] **Step 3: 提交**

```bash
git add docs/payment-setup.md README.md
git commit -m "docs(payment): document gateway env vars and merchant setup"
```

---

## 收尾

- [ ] 全量:`bun test && bun run lint:tsc`
- [ ] 推送分支创建 PR
- [ ] **人工延后项(需商户资质,本计划无法自动化)**:用真实微信/支付宝商户号做一次端到端联调(1元小额),验证下单、扫码/跳转、回调验签、积分到账、对账补单。文档见 docs/payment-setup.md。

## 后续计划

4. 生产部署套件(`2026-07-10-production-deploy.md`,待写)——将消费 PUBLIC_URL、回调 https、备份等。
