export function validateProductionConfig(
  env: Record<string, string | undefined>,
): { ok: true } | { ok: false; errors: string[] } {
  if ((env.NODE_ENV ?? "").toLowerCase() !== "production") {
    return { ok: true };
  }
  const errors: string[] = [];
  const jwt = env.JWT_SECRET ?? "";
  if (jwt.length < 16) {
    errors.push(
      "JWT_SECRET must be set to a strong value (>=16 chars) in production; otherwise tokens are invalidated on every restart.",
    );
  }
  if ((env.PAYMENT_PROVIDER ?? "").toLowerCase() === "live") {
    const publicUrl = env.PUBLIC_URL ?? "";
    if (!publicUrl.startsWith("https://")) {
      errors.push("PUBLIC_URL must be set to an https:// address when PAYMENT_PROVIDER=live.");
    }
    const alipayGatewayUrl = env.ALIPAY_GATEWAY_URL?.trim() ?? "";
    if (alipayGatewayUrl) {
      try {
        if (new URL(alipayGatewayUrl).protocol !== "https:") {
          errors.push("ALIPAY_GATEWAY_URL must be a valid https:// address when configured.");
        }
      } catch {
        errors.push("ALIPAY_GATEWAY_URL must be a valid https:// address when configured.");
      }
    }
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

export function assertProductionConfig(
  env: Record<string, string | undefined> = process.env,
): void {
  const result = validateProductionConfig(env);
  if (!result.ok) {
    for (const err of result.errors) {
      console.error(`[config] ${err}`);
    }
    process.exit(1);
  }
}
