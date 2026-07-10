type RateLimiterConfig = {
  capacity: number;
  refillPerMinute: number;
};

type Bucket = {
  tokens: number;
  last: number;
};

const MAX_TRACKED_KEYS = 10_000;

export type RateLimiter = {
  tryConsume(key: string): boolean;
};

export function createRateLimiter(
  config: RateLimiterConfig,
  now: () => number = Date.now,
): RateLimiter {
  const buckets = new Map<string, Bucket>();

  function evictIfNeeded() {
    if (buckets.size < MAX_TRACKED_KEYS) {
      return;
    }
    const t = now();
    for (const [key, bucket] of buckets) {
      const refilled = bucket.tokens + ((t - bucket.last) / 60_000) * config.refillPerMinute;
      if (refilled >= config.capacity) {
        buckets.delete(key); // 已回满的桶等价于新桶,可安全丢弃
      }
    }
    if (buckets.size >= MAX_TRACKED_KEYS) {
      const oldest = buckets.keys().next().value;
      if (oldest !== undefined) {
        buckets.delete(oldest);
      }
    }
  }

  return {
    tryConsume(key: string): boolean {
      const t = now();
      let bucket = buckets.get(key);
      if (!bucket) {
        evictIfNeeded();
        bucket = { tokens: config.capacity, last: t };
        buckets.set(key, bucket);
      }
      bucket.tokens = Math.min(
        config.capacity,
        bucket.tokens + ((t - bucket.last) / 60_000) * config.refillPerMinute,
      );
      bucket.last = t;
      if (bucket.tokens >= 1) {
        bucket.tokens -= 1;
        return true;
      }
      return false;
    },
  };
}

export function getClientIp(headers: Record<string, string | undefined>): string {
  const forwarded = headers["x-forwarded-for"];
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) {
      return first;
    }
  }
  const realIp = headers["x-real-ip"]?.trim();
  return realIp || "unknown";
}
