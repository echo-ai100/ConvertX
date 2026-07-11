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
