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
  test("takes first hop of x-forwarded-for", () => {
    expect(getClientIp({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" })).toBe("1.2.3.4");
  });
  test("falls back to x-real-ip", () => {
    expect(getClientIp({ "x-real-ip": "5.6.7.8" })).toBe("5.6.7.8");
  });
  test("falls back to unknown", () => {
    expect(getClientIp({})).toBe("unknown");
  });
});
