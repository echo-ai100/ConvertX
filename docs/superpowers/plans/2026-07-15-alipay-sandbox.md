# Alipay Sandbox Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the existing Alipay recharge flow configurable for Alipay sandbox testing while preserving the production gateway as the default.

**Architecture:** Treat the gateway origin as server-side configuration. Parse it in `helpers/env`, validate HTTPS in production, and inject it into the existing `AlipayGateway`; all signing, callbacks, amount checks, and credit fulfillment remain unchanged.

**Tech Stack:** TypeScript, Bun, Elysia, Bun test, existing Alipay RSA2 gateway implementation.

---

### Task 1: Gateway URL Configuration And Injection

**Files:**
- Modify: `src/helpers/env.ts`
- Modify: `src/payment/index.ts`
- Modify: `tests/payment/index.test.ts`

- [ ] **Step 1: Write failing tests for gateway URL resolution**

Add a pure helper test to `tests/payment/index.test.ts`:

```ts
import { buildGatewayUrls, resolveAlipayGatewayUrl } from "../../src/payment";

describe("resolveAlipayGatewayUrl", () => {
  test("uses the production gateway by default", () => {
    expect(resolveAlipayGatewayUrl("")).toBe("https://openapi.alipay.com/gateway.do");
  });

  test("uses a configured sandbox gateway", () => {
    expect(resolveAlipayGatewayUrl("https://openapi-sandbox.dl.alipaydev.com/gateway.do")).toBe(
      "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
    );
  });
});
```

- [ ] **Step 2: Run the test and confirm RED**

Run: `bun test tests/payment/index.test.ts`

Expected: FAIL because `resolveAlipayGatewayUrl` is not exported.

- [ ] **Step 3: Add the environment variable and pure resolver**

Append to `src/helpers/env.ts`:

```ts
export const ALIPAY_GATEWAY_URL = process.env.ALIPAY_GATEWAY_URL ?? "";
```

In `src/payment/index.ts`, import `ALIPAY_GATEWAY_URL`, then add:

```ts
const DEFAULT_ALIPAY_GATEWAY_URL = "https://openapi.alipay.com/gateway.do";

export function resolveAlipayGatewayUrl(configuredUrl: string): string {
  return configuredUrl.trim() || DEFAULT_ALIPAY_GATEWAY_URL;
}
```

Pass it into the Alipay gateway factory:

```ts
return new AlipayGateway({
  appId: requireConfig(ALIPAY_APP_ID, "ALIPAY_APP_ID"),
  privateKeyPem: requireConfig(ALIPAY_PRIVATE_KEY, "ALIPAY_PRIVATE_KEY"),
  alipayPublicKeyPem: requireConfig(ALIPAY_PUBLIC_KEY, "ALIPAY_PUBLIC_KEY"),
  notifyUrl,
  returnUrl,
  gatewayUrl: resolveAlipayGatewayUrl(ALIPAY_GATEWAY_URL),
});
```

- [ ] **Step 4: Verify GREEN and commit**

Run: `bun test tests/payment/index.test.ts && bun run lint:tsc`

Expected: all tests pass and TypeScript exits 0.

Commit:

```bash
git add src/helpers/env.ts src/payment/index.ts tests/payment/index.test.ts
git commit -m "feat(payment): support configurable Alipay gateway URL"
```

### Task 2: Production Safety Validation

**Files:**
- Modify: `src/helpers/validateConfig.ts`
- Modify: `tests/helpers/validateConfig.test.ts`

- [ ] **Step 1: Add failing production validation tests**

Add to `tests/helpers/validateConfig.test.ts`:

```ts
test("live payment rejects a non-https Alipay gateway URL", () => {
  const result = validateProductionConfig({
    NODE_ENV: "production",
    JWT_SECRET: "a".repeat(32),
    PAYMENT_PROVIDER: "live",
    PUBLIC_URL: "https://pay.example.com",
    ALIPAY_GATEWAY_URL: "http://localhost:8080/gateway.do",
  });
  expect(result.ok).toBe(false);
  expect((result as { errors: string[] }).errors.join()).toContain("ALIPAY_GATEWAY_URL");
});

test("live payment accepts an https Alipay sandbox gateway URL", () => {
  expect(
    validateProductionConfig({
      NODE_ENV: "production",
      JWT_SECRET: "a".repeat(32),
      PAYMENT_PROVIDER: "live",
      PUBLIC_URL: "https://pay.example.com",
      ALIPAY_GATEWAY_URL: "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
    }),
  ).toEqual({ ok: true });
});
```

- [ ] **Step 2: Run tests and confirm RED**

Run: `bun test tests/helpers/validateConfig.test.ts`

Expected: the non-HTTPS test fails because the variable is not validated.

- [ ] **Step 3: Implement minimal validation**

Inside the live-payment block in `src/helpers/validateConfig.ts` add:

```ts
const alipayGatewayUrl = env.ALIPAY_GATEWAY_URL?.trim() ?? "";
if (alipayGatewayUrl && !alipayGatewayUrl.startsWith("https://")) {
  errors.push("ALIPAY_GATEWAY_URL must be an https:// address when configured.");
}
```

- [ ] **Step 4: Verify GREEN and commit**

Run: `bun test tests/helpers/validateConfig.test.ts && bun run lint:tsc`

Commit:

```bash
git add src/helpers/validateConfig.ts tests/helpers/validateConfig.test.ts
git commit -m "fix(payment): require HTTPS for configured Alipay gateway"
```

### Task 3: Sandbox Documentation And Full Verification

**Files:**
- Modify: `.env.production.example`
- Modify: `README.md`
- Modify: `docs/payment-setup.md`

- [ ] **Step 1: Document the environment variable**

Add to `.env.production.example` after `ALIPAY_PUBLIC_KEY`:

```dotenv
# Optional. Leave empty for production; set to the gateway URL shown by the Alipay sandbox console for sandbox testing.
ALIPAY_GATEWAY_URL=
```

Add an `ALIPAY_GATEWAY_URL` row to the README environment-variable table. State that it defaults to `https://openapi.alipay.com/gateway.do` and must be HTTPS when set.

- [ ] **Step 2: Add sandbox setup instructions**

Add an "支付宝沙箱联调" subsection to `docs/payment-setup.md` covering:

```dotenv
PAYMENT_PROVIDER=live
ALIPAY_APP_ID=<sandbox app id>
ALIPAY_PRIVATE_KEY=<sandbox application private key PEM>
ALIPAY_PUBLIC_KEY=<Alipay sandbox public key PEM>
ALIPAY_GATEWAY_URL=<HTTPS gateway URL displayed by the sandbox console>
PUBLIC_URL=https://<public callback domain>
```

Explicitly state that the application public key is not `ALIPAY_PUBLIC_KEY`, callback URLs must be publicly reachable, and the production URL should be restored by clearing `ALIPAY_GATEWAY_URL` before production deployment.

- [ ] **Step 3: Run complete verification**

Run:

```bash
JWT_SECRET=test bun test
bun run lint:tsc
bunx eslint src/helpers/env.ts src/helpers/validateConfig.ts src/payment/index.ts tests/payment/index.test.ts tests/helpers/validateConfig.test.ts
bunx prettier --check src/helpers/env.ts src/helpers/validateConfig.ts src/payment/index.ts tests/payment/index.test.ts tests/helpers/validateConfig.test.ts .env.production.example README.md docs/payment-setup.md
```

Expected: all tests pass; all static checks exit 0.

- [ ] **Step 4: Commit documentation**

```bash
git add .env.production.example README.md docs/payment-setup.md
git commit -m "docs(payment): add Alipay sandbox setup"
```

### External Acceptance

- [ ] Configure credentials supplied by the Alipay sandbox console.
- [ ] Complete one sandbox recharge from `/recharge`.
- [ ] Confirm the browser returns to `/recharge`, the payment row is `completed`, the user's credits increased once, and a `credit_transactions` row with type `recharge` exists.
