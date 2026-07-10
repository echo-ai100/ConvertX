import { describe, expect, test } from "bun:test";
import { createRateLimiter, getClientIp } from "../../src/helpers/rateLimit";

describe("createRateLimiter", () => {
  test("allows up to capacity, then rejects", () => {
    let clock = 0;
    const limiter = createRateLimiter({ capacity: 3, refillPerMinute: 1 }, () => clock);
    expect(limiter.tryConsume("ip1")).toBe(true);
    expect(limiter.tryConsume("ip1")).toBe(true);
    expect(limiter.tryConsume("ip1")).toBe(true);
    expect(limiter.tryConsume("ip1")).toBe(false);
  });

  test("keys are independent", () => {
    const limiter = createRateLimiter({ capacity: 1, refillPerMinute: 1 }, () => 0);
    expect(limiter.tryConsume("a")).toBe(true);
    expect(limiter.tryConsume("b")).toBe(true);
    expect(limiter.tryConsume("a")).toBe(false);
  });

  test("refills over time", () => {
    let clock = 0;
    const limiter = createRateLimiter({ capacity: 1, refillPerMinute: 1 }, () => clock);
    expect(limiter.tryConsume("ip1")).toBe(true);
    expect(limiter.tryConsume("ip1")).toBe(false);
    clock += 60_000; // 1 分钟后回填 1 个
    expect(limiter.tryConsume("ip1")).toBe(true);
    expect(limiter.tryConsume("ip1")).toBe(false);
  });

  test("refill never exceeds capacity", () => {
    let clock = 0;
    const limiter = createRateLimiter({ capacity: 2, refillPerMinute: 60 }, () => clock);
    limiter.tryConsume("ip1");
    clock += 60 * 60_000; // 一小时后也只回到 capacity
    expect(limiter.tryConsume("ip1")).toBe(true);
    expect(limiter.tryConsume("ip1")).toBe(true);
    expect(limiter.tryConsume("ip1")).toBe(false);
  });
});

describe("getClientIp", () => {
  test("trustProxy=true takes rightmost hop of x-forwarded-for", () => {
    expect(getClientIp({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" }, "9.9.9.9", true)).toBe(
      "10.0.0.1",
    );
  });

  test("trustProxy=true with spoofed-then-appended header returns rightmost hop", () => {
    expect(getClientIp({ "x-forwarded-for": "6.6.6.6, 1.2.3.4" }, undefined, true)).toBe("1.2.3.4");
  });

  test("trustProxy=false ignores x-forwarded-for entirely and returns socket address", () => {
    expect(getClientIp({ "x-forwarded-for": "6.6.6.6, 1.2.3.4" }, "9.9.9.9", false)).toBe(
      "9.9.9.9",
    );
  });

  test("trustProxy=true with no x-forwarded-for falls back to socket address", () => {
    expect(getClientIp({}, "9.9.9.9", true)).toBe("9.9.9.9");
  });

  test("falls back to unknown when both x-forwarded-for and socket address are absent", () => {
    expect(getClientIp({}, undefined, false)).toBe("unknown");
    expect(getClientIp({}, undefined, true)).toBe("unknown");
  });

  test("x-real-ip is ignored", () => {
    expect(getClientIp({ "x-real-ip": "5.6.7.8" }, undefined, false)).toBe("unknown");
    expect(getClientIp({ "x-real-ip": "5.6.7.8" }, "9.9.9.9", true)).toBe("9.9.9.9");
  });
});
