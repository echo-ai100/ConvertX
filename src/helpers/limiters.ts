import { createRateLimiter } from "./rateLimit";

// 每 IP:突发 10 次,之后每分钟回填 1 次
export const loginLimiter = createRateLimiter({ capacity: 10, refillPerMinute: 1 });

// 每 IP 每小时 3 次(注册与发验证码共用)
export const registrationLimiter = createRateLimiter({ capacity: 3, refillPerMinute: 3 / 60 });

// 每用户每分钟 2 单
export const rechargeOrderLimiter = createRateLimiter({ capacity: 2, refillPerMinute: 2 });
