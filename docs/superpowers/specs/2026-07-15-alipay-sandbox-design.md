# Alipay Sandbox Integration Design

## Goal

Allow the existing recharge flow to be validated against Alipay's sandbox before production credentials are used, without changing production defaults or weakening callback verification.

## Configuration

- Add `ALIPAY_GATEWAY_URL` to `src/helpers/env.ts`.
- Default it to `https://openapi.alipay.com/gateway.do` so existing production deployments behave exactly as before.
- Pass the configured URL into `AlipayGateway` from `src/payment/index.ts`.
- For sandbox testing, operators set the URL supplied by the Alipay sandbox console together with the sandbox AppID, application private key, and Alipay sandbox public key.

The callback and return URLs continue to come from `PUBLIC_URL` and `WEBROOT`. Sandbox mode is therefore a gateway/configuration choice, not a separate payment provider with divergent behavior.

## Payment Flow

The existing flow remains unchanged:

1. User selects a recharge package and Alipay on `/recharge`.
2. ConvertX creates a pending order with a server-selected RMB amount and credit amount.
3. `AlipayGateway.createOrder` signs the request with RSA2 and redirects to the configured gateway.
4. Alipay posts a signed notification to `/recharge/notify/alipay`.
5. ConvertX verifies the signature and reported amount, then atomically marks the order completed and adds credits.
6. Duplicate callbacks are acknowledged without adding credits twice; reconciliation remains the fallback.

## Safety

- The production URL remains the default and is never inferred from credentials.
- Arbitrary browser input cannot select the gateway URL; it is server-side configuration only.
- Notification signatures are always checked with `ALIPAY_PUBLIC_KEY`, including sandbox notifications.
- The credited amount comes from the local order, not callback parameters, and callback amount must match the order.
- `ALIPAY_GATEWAY_URL` must use HTTPS in production configuration.

## Tests And Documentation

- Unit test that the gateway factory forwards a configured gateway URL.
- Unit test that an Alipay order URL uses the configured sandbox origin.
- Production configuration validation rejects a non-HTTPS Alipay gateway URL.
- Add the variable to `.env.production.example`, `README.md`, and `docs/payment-setup.md` with sandbox setup steps.
- Run payment tests, full tests, TypeScript, ESLint, and Prettier.

## External Acceptance

Code completion does not prove Alipay connectivity. Final acceptance requires sandbox credentials and one end-to-end sandbox payment demonstrating redirect, signed callback receipt, completed order status, and increased user credits.
