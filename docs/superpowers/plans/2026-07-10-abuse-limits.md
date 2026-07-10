# 防滥用与配额 实施计划(SaaS 生产化 1/4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 ConvertX 加上上传限制、接口限流、并发/未付订单配额、转换超时与按失败文件退款,使其可以安全地对公网开放。

**Architecture:** 纯应用内实现,不引入 Redis。限额常量集中在 `src/helpers/env.ts`;纯校验函数、令牌桶限流器、磁盘检查各自独立成 helper 便于单测;转换超时通过统一的 execFile 包装器注入到全部 19 个转换器。

**Tech Stack:** Bun + Elysia 1.4、bun:test、Bun SQLite。

**设计文档:** `docs/superpowers/specs/2026-07-10-saas-production-design.md` 第二节。

## Global Constraints

- 运行时是 Bun,测试用 `bun test`(bun:test),不引入其他测试框架
- 提交遵循 conventional commits(如 `feat(limits): ...`)
- 每个任务结束运行 `bun run lint:tsc` 确认无类型错误
- 限额默认值(全部可用环境变量覆盖):`MAX_FILE_SIZE_MB=100`、`MAX_FILES_PER_JOB=20`、`MIN_FREE_DISK_GB=5`、`MAX_CONCURRENT_JOBS_PER_USER=2`、`CONVERSION_TIMEOUT_MINUTES=10`、`MAX_CONVERT_PROCESS` 默认从 0(不限)改为 2
- 限流数值:注册/发码 每 IP 每小时 3 次;登录 每 IP 突发 10 次后每分钟回填 1 次;充值下单 每用户每分钟 2 单、未付订单最多 5 笔
- 多语言:新增文案必须同时加到 `src/locales/index.ts` 的 `enDefaults`(扁平点号键)和 `src/locales/zh-CN.json`(嵌套结构)

---

### Task 1: 限额常量与纯校验函数

**Files:**
- Modify: `src/helpers/env.ts`
- Create: `src/helpers/limits.ts`
- Test: `tests/helpers/limits.test.ts`

**Interfaces:**
- Produces: `env.ts` 新增常量 `MAX_FILE_SIZE_MB: number`、`MAX_FILES_PER_JOB: number`、`MIN_FREE_DISK_GB: number`、`MAX_CONCURRENT_JOBS_PER_USER: number`、`CONVERSION_TIMEOUT_MINUTES: number`;`limits.ts` 导出 `isFileTooLarge(sizeBytes: number, maxMb: number): boolean`、`exceedsFileCount(fileCount: number, maxFiles: number): boolean`、`hasEnoughDisk(freeBytes: number, minFreeGb: number): boolean`

- [ ] **Step 1: 写失败的测试**

创建 `tests/helpers/limits.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { exceedsFileCount, hasEnoughDisk, isFileTooLarge } from "../../src/helpers/limits";

describe("isFileTooLarge", () => {
  test("under the limit is allowed", () => {
    expect(isFileTooLarge(99 * 1024 * 1024, 100)).toBe(false);
  });
  test("exactly at the limit is allowed", () => {
    expect(isFileTooLarge(100 * 1024 * 1024, 100)).toBe(false);
  });
  test("over the limit is rejected", () => {
    expect(isFileTooLarge(100 * 1024 * 1024 + 1, 100)).toBe(true);
  });
});

describe("exceedsFileCount", () => {
  test("at the limit is allowed", () => {
    expect(exceedsFileCount(20, 20)).toBe(false);
  });
  test("over the limit is rejected", () => {
    expect(exceedsFileCount(21, 20)).toBe(true);
  });
});

describe("hasEnoughDisk", () => {
  test("free space above watermark passes", () => {
    expect(hasEnoughDisk(6 * 1024 * 1024 * 1024, 5)).toBe(true);
  });
  test("free space below watermark fails", () => {
    expect(hasEnoughDisk(4 * 1024 * 1024 * 1024, 5)).toBe(false);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun test tests/helpers/limits.test.ts`
Expected: FAIL,报错找不到模块 `src/helpers/limits`

- [ ] **Step 3: 实现**

创建 `src/helpers/limits.ts`:

```ts
export function isFileTooLarge(sizeBytes: number, maxMb: number): boolean {
  return sizeBytes > maxMb * 1024 * 1024;
}

export function exceedsFileCount(fileCount: number, maxFiles: number): boolean {
  return fileCount > maxFiles;
}

export function hasEnoughDisk(freeBytes: number, minFreeGb: number): boolean {
  return freeBytes >= minFreeGb * 1024 * 1024 * 1024;
}
```

在 `src/helpers/env.ts` 末尾追加(沿用 `AUTO_DELETE_EVERY_N_HOURS` 的解析风格):

```ts
export const MAX_FILE_SIZE_MB = process.env.MAX_FILE_SIZE_MB
  ? Number(process.env.MAX_FILE_SIZE_MB)
  : 100;

export const MAX_FILES_PER_JOB = process.env.MAX_FILES_PER_JOB
  ? Number(process.env.MAX_FILES_PER_JOB)
  : 20;

export const MIN_FREE_DISK_GB = process.env.MIN_FREE_DISK_GB
  ? Number(process.env.MIN_FREE_DISK_GB)
  : 5;

export const MAX_CONCURRENT_JOBS_PER_USER = process.env.MAX_CONCURRENT_JOBS_PER_USER
  ? Number(process.env.MAX_CONCURRENT_JOBS_PER_USER)
  : 2;

export const CONVERSION_TIMEOUT_MINUTES = process.env.CONVERSION_TIMEOUT_MINUTES
  ? Number(process.env.CONVERSION_TIMEOUT_MINUTES)
  : 10;
```

同时把 `env.ts` 中 `MAX_CONVERT_PROCESS` 的默认值从 `: 0;` 改为 `: 2;`(0 表示不限并发,生产不安全):

```ts
export const MAX_CONVERT_PROCESS =
  process.env.MAX_CONVERT_PROCESS && Number(process.env.MAX_CONVERT_PROCESS) > 0
    ? Number(process.env.MAX_CONVERT_PROCESS)
    : 2;
```

- [ ] **Step 4: 运行测试确认通过**

Run: `bun test tests/helpers/limits.test.ts && bun run lint:tsc`
Expected: PASS,无类型错误

- [ ] **Step 5: 提交**

```bash
git add src/helpers/limits.ts src/helpers/env.ts tests/helpers/limits.test.ts
git commit -m "feat(limits): add quota env vars and pure limit predicates"
```

---

### Task 2: 磁盘剩余空间 helper

**Files:**
- Create: `src/helpers/diskSpace.ts`
- Test: `tests/helpers/diskSpace.test.ts`

**Interfaces:**
- Produces: `getFreeDiskBytes(path: string, statfsFn?: StatfsLike): Promise<number>`,statfs 失败时返回 `Number.MAX_SAFE_INTEGER`(检查不可用时放行上传,不因监控故障阻断业务)

- [ ] **Step 1: 先验证 Bun 支持 statfs**

Run: `bun -e 'import("node:fs/promises").then(async (fs) => { const s = await fs.statfs("."); console.log(s.bavail * s.bsize); })'`
Expected: 输出一个正整数(当前磁盘剩余字节)。若报错 statfs 不存在,记录到计划评审,改用 `execFile("df")` 方案(不要静默继续)。

- [ ] **Step 2: 写失败的测试**

创建 `tests/helpers/diskSpace.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { getFreeDiskBytes } from "../../src/helpers/diskSpace";

describe("getFreeDiskBytes", () => {
  test("multiplies available blocks by block size", async () => {
    const fake = () => Promise.resolve({ bavail: 1000, bsize: 4096 });
    expect(await getFreeDiskBytes("/data", fake)).toBe(4096000);
  });

  test("returns MAX_SAFE_INTEGER when statfs fails", async () => {
    const failing = () => Promise.reject(new Error("not supported"));
    expect(await getFreeDiskBytes("/data", failing)).toBe(Number.MAX_SAFE_INTEGER);
  });

  test("works against the real filesystem", async () => {
    const free = await getFreeDiskBytes(".");
    expect(free).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `bun test tests/helpers/diskSpace.test.ts`
Expected: FAIL,找不到模块

- [ ] **Step 4: 实现**

创建 `src/helpers/diskSpace.ts`:

```ts
import { statfs } from "node:fs/promises";

type StatfsLike = (path: string) => Promise<{ bavail: number; bsize: number }>;

export async function getFreeDiskBytes(
  path: string,
  statfsFn: StatfsLike = statfs,
): Promise<number> {
  try {
    const stats = await statfsFn(path);
    return stats.bavail * stats.bsize;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}
```

- [ ] **Step 5: 运行测试确认通过**

Run: `bun test tests/helpers/diskSpace.test.ts && bun run lint:tsc`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add src/helpers/diskSpace.ts tests/helpers/diskSpace.test.ts
git commit -m "feat(limits): add free disk space helper with injectable statfs"
```

---

### Task 3: 上传限制接入

**Files:**
- Modify: `src/pages/upload.tsx`(整文件重写,原文件仅 42 行)
- Modify: `src/index.tsx`(listen 增加 maxRequestBodySize)
- Modify: `src/locales/index.ts`、`src/locales/zh-CN.json`(新增文案)
- Modify: `public/script.js`(上传失败展示错误并移除文件)

**Interfaces:**
- Consumes: Task 1 的 `isFileTooLarge` / `exceedsFileCount` / `hasEnoughDisk` 与 env 常量;Task 2 的 `getFreeDiskBytes`
- Produces: `/upload` 在超限时返回 413(文件过大/过多)或 507(磁盘水位不足),body 为 `{ message: string }`

- [ ] **Step 1: 新增多语言文案**

`src/locales/index.ts` 的 `enDefaults` 中追加:

```ts
  "limits.fileTooLarge": "File {name} exceeds the {max} MB size limit.",
  "limits.tooManyFiles": "A job can contain at most {max} files.",
  "limits.diskFull": "Server storage is temporarily full. Please try again later.",
```

`src/locales/zh-CN.json` 中追加顶层键(与现有嵌套结构一致):

```json
  "limits": {
    "fileTooLarge": "文件 {name} 超过 {max} MB 大小限制。",
    "tooManyFiles": "单个任务最多包含 {max} 个文件。",
    "diskFull": "服务器存储空间暂时不足,请稍后再试。"
  }
```

- [ ] **Step 2: 重写 upload.tsx**

`src/pages/upload.tsx` 替换为:

```tsx
import { existsSync, readdirSync } from "node:fs";
import { Elysia, t } from "elysia";
import db from "../db/db";
import { getFreeDiskBytes } from "../helpers/diskSpace";
import {
  MAX_FILE_SIZE_MB,
  MAX_FILES_PER_JOB,
  MIN_FREE_DISK_GB,
  WEBROOT,
} from "../helpers/env";
import { exceedsFileCount, hasEnoughDisk, isFileTooLarge } from "../helpers/limits";
import { detectLocale, t as translate } from "../locales";
import { uploadsDir } from "../index";
import { userService } from "./user";
import sanitize from "sanitize-filename";

export const upload = new Elysia().use(userService).post(
  "/upload",
  async ({ body, redirect, set, headers, user, cookie: { jobId, locale } }) => {
    if (!jobId?.value) {
      return redirect(`${WEBROOT}/`, 302);
    }

    const existingJob = await db
      .query("SELECT * FROM jobs WHERE id = ? AND user_id = ?")
      .get(jobId.value, user.id);

    if (!existingJob) {
      return redirect(`${WEBROOT}/`, 302);
    }

    const userLocale = detectLocale(headers["accept-language"], locale?.value);
    const userUploadsDir = `${uploadsDir}${user.id}/${jobId.value}/`;
    const files = body?.file ? (Array.isArray(body.file) ? body.file : [body.file]) : [];

    const existingCount = existsSync(userUploadsDir) ? readdirSync(userUploadsDir).length : 0;
    if (exceedsFileCount(existingCount + files.length, MAX_FILES_PER_JOB)) {
      set.status = 413;
      return {
        message: translate("limits.tooManyFiles", userLocale, { max: MAX_FILES_PER_JOB }),
      };
    }

    for (const file of files) {
      if (isFileTooLarge(file.size, MAX_FILE_SIZE_MB)) {
        set.status = 413;
        return {
          message: translate("limits.fileTooLarge", userLocale, {
            name: file.name,
            max: MAX_FILE_SIZE_MB,
          }),
        };
      }
    }

    const freeBytes = await getFreeDiskBytes("./data");
    if (!hasEnoughDisk(freeBytes, MIN_FREE_DISK_GB)) {
      set.status = 507;
      return { message: translate("limits.diskFull", userLocale) };
    }

    for (const file of files) {
      const santizedFileName = sanitize(file.name);
      await Bun.write(`${userUploadsDir}${santizedFileName}`, file);
    }

    return {
      message: "Files uploaded successfully.",
    };
  },
  { body: t.Object({ file: t.Files() }), auth: true },
);
```

注意:`translate` 的插值签名以 `src/locales/index.ts` 实际导出为准——若 vars 只接受 `Record<string, string | number>` 则如上直接传数字即可;若类型报错改为 `String(MAX_FILES_PER_JOB)`。

- [ ] **Step 3: index.tsx 限制请求体大小**

`src/index.tsx` 中 `app.listen(process.env.PORT || 3000);` 改为(script.js 每个请求只传一个文件,上限设为单文件限额 + 表单开销):

```ts
app.listen({
  port: Number(process.env.PORT) || 3000,
  maxRequestBodySize: (MAX_FILE_SIZE_MB + 10) * 1024 * 1024,
});
```

并在 `src/index.tsx` 头部的 env import 中加入 `MAX_FILE_SIZE_MB`(该文件已从 `./helpers/env` 导入其他常量,在同一 import 语句中追加)。

- [ ] **Step 4: script.js 展示上传失败**

`public/script.js` 的 `xhr.onload = () => { ... }` 整体替换为:

```js
  xhr.onload = () => {
    pendingFiles -= 1;
    if (pendingFiles === 0) {
      if (formatSelected) {
        convertButton.disabled = false;
      }
      convertButton.textContent = "Convert";
    }

    //Remove the progress bar when upload is done
    let progressbar = file.htmlRow.getElementsByTagName("progress");
    progressbar[0].parentElement.remove();

    if (xhr.status >= 400) {
      let message = "Upload failed.";
      try {
        message = JSON.parse(xhr.responseText).message || message;
      } catch {
        // keep default message
      }
      const index = fileNames.indexOf(file.name);
      if (index !== -1) {
        fileNames.splice(index, 1);
      }
      const errorCell = document.createElement("td");
      errorCell.textContent = message;
      errorCell.style.color = "#f87171";
      file.htmlRow.appendChild(errorCell);
      return;
    }

    console.log(JSON.parse(xhr.responseText));
  };
```

- [ ] **Step 5: 手动验证**

```bash
bun run lint:tsc
bun run dev &
sleep 2
# 造一个 101MB 文件并验证 413(需先在浏览器登录拿到 cookie,或临时把 MAX_FILE_SIZE_MB 设小后用浏览器拖文件验证)
mkfile -n 101m /tmp/big.bin 2>/dev/null || dd if=/dev/zero of=/tmp/big.bin bs=1m count=101
```

浏览器验证:登录后拖入 `/tmp/big.bin`(改名 big.png),文件行应显示"文件 ... 超过 100 MB 大小限制",且点击 Convert 不会把该文件计入。完成后 kill dev server。

- [ ] **Step 6: 运行全部测试并提交**

Run: `bun test && bun run lint:tsc`
Expected: 全部 PASS

```bash
git add src/pages/upload.tsx src/index.tsx src/locales/index.ts src/locales/zh-CN.json public/script.js
git commit -m "feat(limits): enforce upload size, file count and disk watermark"
```

---

### Task 4: 内存令牌桶限流器

**Files:**
- Create: `src/helpers/rateLimit.ts`
- Test: `tests/helpers/rateLimit.test.ts`

**Interfaces:**
- Produces: `createRateLimiter(config: { capacity: number; refillPerMinute: number }, now?: () => number): { tryConsume(key: string): boolean }` 与 `getClientIp(headers: Record<string, string | undefined>): string`

- [ ] **Step 1: 写失败的测试**

创建 `tests/helpers/rateLimit.test.ts`:

```ts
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun test tests/helpers/rateLimit.test.ts`
Expected: FAIL,找不到模块

- [ ] **Step 3: 实现**

创建 `src/helpers/rateLimit.ts`:

```ts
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `bun test tests/helpers/rateLimit.test.ts && bun run lint:tsc`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add src/helpers/rateLimit.ts tests/helpers/rateLimit.test.ts
git commit -m "feat(limits): add in-memory token bucket rate limiter"
```

---

### Task 5: 登录/注册/发码限流接入

**Files:**
- Create: `src/helpers/limiters.ts`
- Modify: `src/pages/user.tsx`(POST /login、POST /register)
- Modify: `src/pages/emailVerification.tsx`(POST /verify-email/send)
- Modify: `src/pages/user.tsx`(GET /register 增加错误横幅)
- Modify: `src/locales/index.ts`、`src/locales/zh-CN.json`

**Interfaces:**
- Consumes: Task 4 的 `createRateLimiter` / `getClientIp`
- Produces: `src/helpers/limiters.ts` 导出共享实例 `loginLimiter`、`registrationLimiter`、`rechargeOrderLimiter`(Task 6 消费 `rechargeOrderLimiter`)

- [ ] **Step 1: 创建共享限流器实例**

创建 `src/helpers/limiters.ts`:

```ts
import { createRateLimiter } from "./rateLimit";

// 每 IP:突发 10 次,之后每分钟回填 1 次
export const loginLimiter = createRateLimiter({ capacity: 10, refillPerMinute: 1 });

// 每 IP 每小时 3 次(注册与发验证码共用)
export const registrationLimiter = createRateLimiter({ capacity: 3, refillPerMinute: 3 / 60 });

// 每用户每分钟 2 单
export const rechargeOrderLimiter = createRateLimiter({ capacity: 2, refillPerMinute: 2 });
```

- [ ] **Step 2: 新增多语言文案**

`src/locales/index.ts` 的 `enDefaults` 追加:

```ts
  "auth.rateLimited": "Too many attempts. Please try again later.",
```

`src/locales/zh-CN.json` 的 `"auth"` 对象内追加:

```json
    "rateLimited": "操作过于频繁,请稍后再试。"
```

- [ ] **Step 3: 接入 POST /login**

`src/pages/user.tsx` 顶部追加 import:

```ts
import { loginLimiter, registrationLimiter } from "../helpers/limiters";
import { getClientIp } from "../helpers/rateLimit";
```

POST `/login` 的 handler 签名补上 `headers`:

```ts
async function handler({ body, set, redirect, jwt, headers, cookie: { auth } }) {
```

handler 第一行(查询用户之前)加:

```ts
      if (!loginLimiter.tryConsume(getClientIp(headers))) {
        set.status = 429;
        return {
          message: "Too many attempts. Please try again later.",
        };
      }
```

- [ ] **Step 4: 接入 POST /register**

POST `/register` handler 签名补上 `headers`,在 `if (!ACCOUNT_REGISTRATION && !FIRST_RUN)` 之后、查询 existingUser 之前加(FIRST_RUN 建站首个账号不限流):

```ts
      if (!FIRST_RUN && !registrationLimiter.tryConsume(getClientIp(headers))) {
        set.status = 429;
        return {
          message: "Too many attempts. Please try again later.",
        };
      }
```

- [ ] **Step 5: 接入 POST /verify-email/send**

`src/pages/emailVerification.tsx` 顶部追加 import:

```ts
import { registrationLimiter } from "../helpers/limiters";
import { getClientIp } from "../helpers/rateLimit";
```

handler 中 `if (!ACCOUNT_REGISTRATION)` 检查之后加:

```ts
      if (!registrationLimiter.tryConsume(getClientIp(headers))) {
        return redirect(`${WEBROOT}/register?error=rate-limited`, 302);
      }
```

- [ ] **Step 6: GET /register 显示错误横幅**

现状:GET `/register` 完全忽略 `query.error`(连已有的 `invalid-password` 也被静默吞掉)。在 `<article class="article">` 内、`<form>` 之前加:

```tsx
              {typeof query.error === "string" && (
                <p class="mb-4 text-red-400" safe>
                  {query.error === "rate-limited"
                    ? translate("auth.rateLimited", userLocale)
                    : translate("auth.invalidPassword", userLocale)}
                </p>
              )}
```

`auth.invalidPassword` 键目前不存在(已核实),需一并添加——`enDefaults`:

```ts
  "auth.invalidPassword": "Password does not meet requirements.",
```

`zh-CN.json` 的 `"auth"` 对象内:

```json
    "invalidPassword": "密码不符合要求。"
```

- [ ] **Step 7: 手动验证**

```bash
bun run lint:tsc
bun run dev &
sleep 2
for i in $(seq 1 11); do
  curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:3000/login \
    -H "content-type: application/x-www-form-urlencoded" \
    --data "email=nobody@example.com&password=wrong";
done
```

Expected: 前 10 次输出 403,第 11 次输出 429。完成后 kill dev server。

- [ ] **Step 8: 运行全部测试并提交**

Run: `bun test && bun run lint:tsc`
Expected: PASS

```bash
git add src/helpers/limiters.ts src/pages/user.tsx src/pages/emailVerification.tsx src/locales/index.ts src/locales/zh-CN.json
git commit -m "feat(limits): rate limit login, registration and verification emails"
```

---

### Task 6: 充值下单限制

**Files:**
- Modify: `src/pages/recharge.tsx`(POST /recharge/pay + GET /recharge 错误横幅)
- Modify: `src/locales/index.ts`、`src/locales/zh-CN.json`

**Interfaces:**
- Consumes: Task 5 的 `rechargeOrderLimiter`
- Produces: POST `/recharge/pay` 在未付订单 ≥ 5 或下单过快时 302 回 `/recharge?error=...`

- [ ] **Step 1: 新增多语言文案**

`enDefaults` 追加:

```ts
  "recharge.tooManyPending": "You have too many unpaid orders. Please pay or wait for them to expire.",
  "recharge.rateLimited": "You are creating orders too quickly. Please wait a moment.",
```

`zh-CN.json` 的 `"recharge"` 对象(若无则新建)追加:

```json
    "tooManyPending": "未支付订单过多,请先完成支付或等待订单过期。",
    "rateLimited": "下单过于频繁,请稍候再试。"
```

- [ ] **Step 2: POST /recharge/pay 加限制**

`src/pages/recharge.tsx` 顶部追加 import:

```ts
import { rechargeOrderLimiter } from "../helpers/limiters";
```

在 `isPaymentMethod` 校验之后、`INSERT INTO payments` 之前加:

```ts
      const pendingCount = db
        .query(
          "SELECT COUNT(*) as count FROM payments WHERE user_id = ? AND payment_status = 'pending'",
        )
        .get(user.id) as { count: number };
      if (pendingCount.count >= 5) {
        return redirect(`${WEBROOT}/recharge?error=too-many-pending`, 302);
      }

      if (!rechargeOrderLimiter.tryConsume(String(user.id))) {
        return redirect(`${WEBROOT}/recharge?error=rate-limited`, 302);
      }
```

- [ ] **Step 3: GET /recharge 显示错误横幅**

GET `/recharge` 的 handler 签名补上 `query`,在页面主内容顶部(充值套餐区块之前)加:

```tsx
            {typeof query.error === "string" && (
              <p class="mb-4 text-red-400" safe>
                {query.error === "too-many-pending"
                  ? translate("recharge.tooManyPending", userLocale)
                  : translate("recharge.rateLimited", userLocale)}
              </p>
            )}
```

(其余 error 值——invalid-package / invalid-payment-method / payment-config——属既有静默行为,本任务不扩展,统一落到兜底文案即可。)

- [ ] **Step 4: 手动验证**

```bash
bun run lint:tsc
```

浏览器验证(需 BILLING_ENABLED=true 启动):登录后在充值页快速连点 3 次下单,第 3 次应回到充值页并显示"下单过于频繁";继续制造 5 笔 pending 订单后再下单,应显示"未支付订单过多"。

- [ ] **Step 5: 运行全部测试并提交**

Run: `bun test && bun run lint:tsc`
Expected: PASS

```bash
git add src/pages/recharge.tsx src/locales/index.ts src/locales/zh-CN.json
git commit -m "feat(limits): cap pending recharge orders and order creation rate"
```

---

### Task 7: 并发转换任务限制

**Files:**
- Modify: `src/pages/convert.tsx`
- Modify: `src/locales/index.ts`、`src/locales/zh-CN.json`

**Interfaces:**
- Consumes: Task 1 的 `MAX_CONCURRENT_JOBS_PER_USER`
- Produces: POST `/convert` 在用户已有 ≥ N 个 status='pending' 的 job 时返回提示页(复用积分不足页的版式)

- [ ] **Step 1: 新增多语言文案**

`enDefaults` 追加:

```ts
  "limits.tooManyJobs": "You already have {max} conversions in progress. Please wait for them to finish.",
```

`zh-CN.json` 的 `"limits"` 对象追加:

```json
    "tooManyJobs": "您已有 {max} 个转换任务进行中,请等待完成后再发起新任务。"
```

- [ ] **Step 2: convert.tsx 加并发检查**

`src/pages/convert.tsx` 的 env import 追加 `MAX_CONCURRENT_JOBS_PER_USER`。在 Billing check 注释之前加(新 job 此时 status 仍为建行时的默认值,不会把自己计入):

```tsx
    const activeJobs = db
      .query(
        "SELECT COUNT(*) as count FROM jobs WHERE user_id = ? AND status = 'pending' AND id != ?",
      )
      .get(user.id, jobId.value) as { count: number };
    if (activeJobs.count >= MAX_CONCURRENT_JOBS_PER_USER) {
      const userLocale = detectLocale(headers["accept-language"], undefined);
      return (
        <BaseHtml webroot={WEBROOT} title="ConvertX | Too Many Jobs" locale={userLocale}>
          <>
            <Header
              webroot={WEBROOT}
              accountRegistration={ACCOUNT_REGISTRATION}
              allowUnauthenticated={ALLOW_UNAUTHENTICATED}
              hideHistory={HIDE_HISTORY}
              loggedIn
              locale={userLocale}
              userRole={getUserRole(user.id)}
            />
            <main class="w-full flex-1 px-2 sm:px-4">
              <article class="article">
                <h1 class="mb-4 text-xl">
                  {translate("limits.tooManyJobs", userLocale, {
                    max: String(MAX_CONCURRENT_JOBS_PER_USER),
                  })}
                </h1>
                <a href={`${WEBROOT}/history`} class="btn-primary inline-block">
                  {translate("nav.history", userLocale)}
                </a>
              </article>
            </main>
          </>
        </BaseHtml>
      );
    }
```

- [ ] **Step 3: 手动验证**

```bash
bun run lint:tsc
```

浏览器验证:发起一个大视频转换(占住一个 pending job),`MAX_CONCURRENT_JOBS_PER_USER=1 bun run dev` 下再发起第二个任务,应看到"任务进行中"提示页。

- [ ] **Step 4: 运行全部测试并提交**

Run: `bun test && bun run lint:tsc`
Expected: PASS

```bash
git add src/pages/convert.tsx src/locales/index.ts src/locales/zh-CN.json
git commit -m "feat(limits): cap concurrent pending jobs per user"
```

---

### Task 8: 转换子进程超时

**Files:**
- Create: `src/converters/execFile.ts`
- Modify: 全部 19 个使用 `node:child_process` 的转换器(仅改第 1 行 import)
- Test: `tests/converters/execFile.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `CONVERSION_TIMEOUT_MINUTES`
- Produces: `makeExecFileWithTimeout(timeoutMs: number): ExecFileFn` 与默认实例 `execFileWithTimeout: ExecFileFn`;签名与 `src/converters/types.ts` 的 `ExecFileFn` 完全一致(cmd, args, callback, options?)

- [ ] **Step 1: 写失败的测试**

创建 `tests/converters/execFile.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { makeExecFileWithTimeout } from "../../src/converters/execFile";

describe("makeExecFileWithTimeout", () => {
  test("passes through a fast successful command", async () => {
    const execFile = makeExecFileWithTimeout(5_000);
    const result = await new Promise<{ err: Error | null; stdout: string }>((resolve) => {
      execFile("echo", ["hello"], (err, stdout) => resolve({ err, stdout }));
    });
    expect(result.err).toBeNull();
    expect(result.stdout.trim()).toBe("hello");
  });

  test("kills a command that exceeds the timeout", async () => {
    const execFile = makeExecFileWithTimeout(200);
    const start = Date.now();
    const err = await new Promise<Error | null>((resolve) => {
      execFile("sleep", ["10"], (e) => resolve(e));
    });
    expect(err).not.toBeNull();
    expect(Date.now() - start).toBeLessThan(5_000);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun test tests/converters/execFile.test.ts`
Expected: FAIL,找不到模块

- [ ] **Step 3: 实现包装器**

创建 `src/converters/execFile.ts`:

```ts
import { execFile as execFileOriginal } from "node:child_process";
import { CONVERSION_TIMEOUT_MINUTES } from "../helpers/env";
import type { ExecFileFn } from "./types";

export function makeExecFileWithTimeout(timeoutMs: number): ExecFileFn {
  return (cmd, args, callback, options) => {
    // detached: 让子进程成为独立进程组组长,超时可用 -pid 杀掉整棵进程树
    const child = execFileOriginal(
      cmd,
      args,
      { ...(options ?? {}), detached: true },
      (error, stdout, stderr) => callback(error, String(stdout), String(stderr)),
    );
    const timer = setTimeout(() => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }, timeoutMs);
    child.once("exit", () => clearTimeout(timer));
  };
}

export const execFileWithTimeout: ExecFileFn = makeExecFileWithTimeout(
  CONVERSION_TIMEOUT_MINUTES * 60 * 1000,
);
```

- [ ] **Step 4: 运行测试确认通过**

Run: `bun test tests/converters/execFile.test.ts`
Expected: PASS(第二个用例约 200ms 后收到被杀错误)

- [ ] **Step 5: 批量替换转换器 import**

所有转换器的第 1 行都是同一模式(libheif 用的是不带 `node:` 前缀的 `"child_process"`):

```bash
cd /Users/homemac/workspace/code/ConvertX
grep -rl 'import { execFile as execFileOriginal } from "node:child_process";' src/converters | \
  xargs sed -i '' 's|import { execFile as execFileOriginal } from "node:child_process";|import { execFileWithTimeout as execFileOriginal } from "./execFile";|'
sed -i '' 's|import { execFile as execFileOriginal } from "child_process";|import { execFileWithTimeout as execFileOriginal } from "./execFile";|' src/converters/libheif.ts
```

验证替换完整:

```bash
grep -rn 'child_process' src/converters
```

Expected: 只剩 `src/converters/types.ts`(类型 import)和 `src/converters/execFile.ts` 两处。

- [ ] **Step 6: 全量测试(转换器测试全部走 mock,不应受影响)**

Run: `bun test && bun run lint:tsc`
Expected: 全部 PASS。若个别转换器测试因 import 变化失败,检查该转换器是否用 `execFileOverride ?? execFileOriginal` 模式,修复方式是保持 override 优先级不变。

- [ ] **Step 7: 提交**

```bash
git add src/converters/ tests/converters/execFile.test.ts
git commit -m "feat(limits): enforce conversion timeout with process group kill"
```

---

### Task 9: 按失败文件退款

**Files:**
- Modify: `src/helpers/conversionStatus.ts`(导出失败状态集合)
- Modify: `src/helpers/billing.ts`(新增 `calculateRefundForFailedFiles`)
- Modify: `src/pages/convert.tsx`(catch 分支改为按失败文件退款)
- Test: `tests/helpers/billing.test.ts`

**Interfaces:**
- Consumes: 现有 `calculateFileCredits`、`normalizeFiletype`、`refundCredits`
- Produces: `FAILURE_STATUSES: string[]`(conversionStatus.ts)、`calculateRefundForFailedFiles(failedFileNames: string[], userUploadsDir: string, creditsCharged: number): number`

- [ ] **Step 1: 写失败的测试**

创建 `tests/helpers/billing.test.ts`:

```ts
import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateFileCredits, calculateRefundForFailedFiles } from "../../src/helpers/billing";

let dir: string;

beforeAll(async () => {
  dir = (await mkdtemp(join(tmpdir(), "convertx-billing-"))) + "/";
  await writeFile(`${dir}a.png`, Buffer.alloc(2 * 1024 * 1024)); // 2MB 图片
  await writeFile(`${dir}b.mp4`, Buffer.alloc(4 * 1024 * 1024)); // 4MB 视频
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("calculateRefundForFailedFiles", () => {
  test("sums per-file credits for failed files only", () => {
    const expected =
      calculateFileCredits(2 * 1024 * 1024, "png") + calculateFileCredits(4 * 1024 * 1024, "mp4");
    expect(calculateRefundForFailedFiles(["a.png", "b.mp4"], dir, 10_000)).toBe(expected);
  });

  test("is capped at credits actually charged", () => {
    expect(calculateRefundForFailedFiles(["a.png", "b.mp4"], dir, 3)).toBe(3);
  });

  test("missing files contribute zero", () => {
    expect(calculateRefundForFailedFiles(["gone.png"], dir, 100)).toBe(0);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun test tests/helpers/billing.test.ts`
Expected: FAIL,`calculateRefundForFailedFiles` 未导出

- [ ] **Step 3: 实现**

`src/helpers/conversionStatus.ts` 改为(导出数组,供 SQL IN 子句使用):

```ts
export const FAILURE_STATUSES = ["Failed, check logs", "File type not supported"];

const failureSet = new Set(FAILURE_STATUSES);

export function hasConversionFailures(statuses: string[]): boolean {
  return statuses.some((status) => failureSet.has(status));
}
```

`src/helpers/billing.ts` 追加:

```ts
export function calculateRefundForFailedFiles(
  failedFileNames: string[],
  userUploadsDir: string,
  creditsCharged: number,
): number {
  let refund = 0;
  for (const fileName of failedFileNames) {
    const file = Bun.file(`${userUploadsDir}${fileName}`);
    if (file.size > 0) {
      const ext = fileName.includes(".") ? (fileName.split(".").pop() ?? "") : "";
      refund += calculateFileCredits(file.size, normalizeFiletype(ext));
    }
  }
  return Math.min(refund, creditsCharged);
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `bun test tests/helpers/billing.test.ts`
Expected: PASS

- [ ] **Step 5: convert.tsx 改为按失败文件退款**

`src/pages/convert.tsx` import 追加:

```ts
import { calculateRefundForFailedFiles } from "../helpers/billing"; // 并入现有 billing import
import { FAILURE_STATUSES } from "../helpers/conversionStatus";
```

`.catch((error) => { ... })` 整块替换为:

```ts
      .catch((error) => {
        console.error("Error in conversion process:", error);
        // 只退失败文件的积分;成功文件的消耗不退
        if (BILLING_ENABLED && jobId.value) {
          const job = db
            .query("SELECT credits_charged FROM jobs WHERE id = ?")
            .get(jobId.value) as {
            credits_charged: number;
          } | null;
          if (job && job.credits_charged > 0) {
            const placeholders = FAILURE_STATUSES.map(() => "?").join(",");
            const failedRows = db
              .query(
                `SELECT file_name FROM file_names WHERE job_id = ? AND status IN (${placeholders})`,
              )
              .all(jobId.value, ...FAILURE_STATUSES) as { file_name: string }[];
            // 没有文件级失败记录说明是意外异常(如磁盘错误),整单退款兜底
            const refund =
              failedRows.length > 0
                ? calculateRefundForFailedFiles(
                    failedRows.map((row) => row.file_name),
                    userUploadsDir,
                    job.credits_charged,
                  )
                : job.credits_charged;
            if (refund > 0) {
              refundCredits(user.id, refund, Number(jobId.value));
            }
          }
        }
        if (jobId.value) {
          db.query("UPDATE jobs SET status = 'failed' WHERE id = ?").run(jobId.value);
        }
      });
```

- [ ] **Step 6: 运行全部测试并提交**

Run: `bun test && bun run lint:tsc && bun run lint:eslint`
Expected: PASS

```bash
git add src/helpers/conversionStatus.ts src/helpers/billing.ts src/pages/convert.tsx tests/helpers/billing.test.ts
git commit -m "feat(billing): refund credits per failed file instead of whole job"
```

---

## 收尾

- [ ] 全量验证:`bun test && bun run lint`
- [ ] 更新 `.env.example`(若存在)或 README 的环境变量表,补充本计划新增的 5 个变量与 `MAX_CONVERT_PROCESS` 新默认值
- [ ] 提交:`git commit -m "docs(limits): document quota env vars"`

## 后续计划(不在本计划内)

按 spec 实施顺序,本计划完成后依次编写并执行:

2. 转换安全加固(`2026-07-10-conversion-hardening.md`,待写)
3. 支付对接(`2026-07-10-payment-integration.md`,待写)
4. 生产部署套件(`2026-07-10-production-deploy.md`,待写)
