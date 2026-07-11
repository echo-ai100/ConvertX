# 生产部署套件 实施计划(SaaS 生产化 4/4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 提供一键生产部署:Caddy 自动 HTTPS 反代、资源受限的应用容器、SQLite 每日备份、启动即校验关键配置、部署/升级脚本与中文运维文档。

**Architecture:** 大部分是编排/脚本/文档,唯一的应用代码改动是启动配置校验(可单测)。用 `docker compose config` 校验编排、`bash -n`/shellcheck 校验脚本;真实 HTTPS 签发需备案域名解析到位,列为人工验证。

**Tech Stack:** Docker Compose v2、Caddy 2(自动 Let's Encrypt)、sqlite3 CLI、bash、Bun。

**设计文档:** `docs/superpowers/specs/2026-07-10-saas-production-design.md` 第四节。

## Global Constraints

- 分支 `feat/production-deploy`(基于 feat/payment-integration)
- 运行时 Bun,测试 `bun test`;每任务 `bun run lint:tsc` 干净;提交 conventional commits
- 不修改工作区已有的未提交文件;涉及 README/env.ts 的编辑只暂存本任务 hunk
- 资源限制默认:app `mem_limit=4g`、`pids_limit=512`、`cpus` 视宿主;`restart: always`;json-file 日志 `max-size=10m max-file=3`
- 备份:每日凌晨 `sqlite3 .backup`,gzip,保留 14 天,存 `./backups`
- 关键 env(缺失即启动失败):`JWT_SECRET`;live 支付时另需 `PUBLIC_URL` 及对应网关密钥(网关缺失已由 Phase 3 的 getGateway 处理,本期只在启动校验 JWT_SECRET 与 provider 一致性)

## 前置结论(已核实)

- `/healthcheck` 路由存在,`auth:false`,返回 `{status:"ok"}` — 可直接用于 compose healthcheck 与外部拨测。
- JWT_SECRET 当前 `process.env.JWT_SECRET ?? randomUUID()`(src/pages/user.tsx:32)——生产未设置会导致每次重启令牌失效、所有用户掉线。启动校验须在生产强制要求它。
- 应用 `app.listen({ port: PORT||3000, maxRequestBodySize })`(src/index.tsx:93)。
- 现有 `compose.yaml` 标注"仅供开发测试",不动它;新增 `compose.prod.yaml`。
- Docker Compose v2.32、sqlite3 需在 backup 容器内(用 `nouchka/sqlite3` 或 alpine+apk add sqlite;实施时选可用镜像)。
- 无 `scripts/` 目录,新建。

---

### Task 1: 启动配置校验(fail-fast)

**Files:**
- Create: `src/helpers/validateConfig.ts`
- Modify: `src/index.tsx`(启动时调用)
- Test: `tests/helpers/validateConfig.test.ts`

**Interfaces:**
- Produces: `validateProductionConfig(env: Record<string,string|undefined>): { ok: true } | { ok: false; errors: string[] }` — 纯函数,便于单测;`assertProductionConfig(env?)` 薄封装,失败时 `console.error` 每条并 `process.exit(1)`

**规则:**
- `NODE_ENV==="production"` 时:`JWT_SECRET` 必须非空且长度 ≥ 16(否则 error)。
- `PAYMENT_PROVIDER==="live"` 时:`PUBLIC_URL` 必须非空且以 `https://` 开头(否则 error)。
- 非 production 不校验(返回 ok)。

- [ ] **Step 1: 写失败的测试**

创建 `tests/helpers/validateConfig.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { validateProductionConfig } from "../../src/helpers/validateConfig";

describe("validateProductionConfig", () => {
  test("non-production always ok", () => {
    expect(validateProductionConfig({ NODE_ENV: "development" })).toEqual({ ok: true });
  });
  test("production requires a strong JWT_SECRET", () => {
    const r = validateProductionConfig({ NODE_ENV: "production", JWT_SECRET: "" });
    expect(r.ok).toBe(false);
    expect((r as { errors: string[] }).errors.join()).toContain("JWT_SECRET");
  });
  test("production rejects a too-short JWT_SECRET", () => {
    const r = validateProductionConfig({ NODE_ENV: "production", JWT_SECRET: "short" });
    expect(r.ok).toBe(false);
  });
  test("production with a strong secret is ok", () => {
    expect(
      validateProductionConfig({ NODE_ENV: "production", JWT_SECRET: "a".repeat(32) }),
    ).toEqual({ ok: true });
  });
  test("live payment requires https PUBLIC_URL", () => {
    const r = validateProductionConfig({
      NODE_ENV: "production",
      JWT_SECRET: "a".repeat(32),
      PAYMENT_PROVIDER: "live",
      PUBLIC_URL: "http://insecure.example",
    });
    expect(r.ok).toBe(false);
    expect((r as { errors: string[] }).errors.join()).toContain("PUBLIC_URL");
  });
  test("live payment with https PUBLIC_URL is ok", () => {
    expect(
      validateProductionConfig({
        NODE_ENV: "production",
        JWT_SECRET: "a".repeat(32),
        PAYMENT_PROVIDER: "live",
        PUBLIC_URL: "https://pay.example.com",
      }),
    ).toEqual({ ok: true });
  });
});
```

- [ ] **Step 2: 运行确认失败** → **Step 3: 实现**

创建 `src/helpers/validateConfig.ts`:

```ts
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
```

`src/index.tsx`:在 import 之后、`app.listen` 之前(实际上尽量靠前,DB 初始化之后即可)加:

```ts
import { assertProductionConfig } from "./helpers/validateConfig";
// ...
assertProductionConfig();
```

（放在文件顶部副作用区,`app.listen` 之前;实施者读文件选合适位置。注意:测试环境 NODE_ENV 非 production,不会触发 exit。）

- [ ] **Step 4: 确认通过 + 提交**

Run: `bun test && bun run lint:tsc`
```bash
git add src/helpers/validateConfig.ts src/index.tsx tests/helpers/validateConfig.test.ts
git commit -m "feat(deploy): fail fast on missing production config"
```

---

### Task 2: 生产 Compose 编排 + Caddy

**Files:**
- Create: `compose.prod.yaml`
- Create: `Caddyfile`

**Interfaces:** app + caddy 两服务(backup 在 Task 3 追加);app 不直接暴露端口,由 caddy 反代。

- [ ] **Step 1: 编写 compose.prod.yaml**

```yaml
# Production deployment. See docs/deploy.md. Requires a DOMAIN env and a built/pulled app image.
services:
  app:
    image: ${APP_IMAGE:-ghcr.io/c4illin/convertx:latest}
    restart: always
    env_file:
      - .env.production
    volumes:
      - ./data:/app/data
    expose:
      - "3000"
    mem_limit: 4g
    pids_limit: 512
    security_opt:
      - no-new-privileges:true
    healthcheck:
      test: ["CMD", "bun", "-e", "fetch('http://localhost:3000/healthcheck').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

  caddy:
    image: caddy:2
    restart: always
    depends_on:
      - app
    ports:
      - "80:80"
      - "443:443"
    environment:
      - DOMAIN=${DOMAIN}
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

volumes:
  caddy_data:
  caddy_config:
```

- [ ] **Step 2: 编写 Caddyfile**

```
{$DOMAIN} {
	encode gzip
	reverse_proxy app:3000
	request_body {
		max_size 110MB
	}
}
```

(110MB 与应用层 `MAX_FILE_SIZE_MB+10` 呼应;实施者确认 Caddy 2 的 `request_body max_size` 语法在目标版本可用,如语法有变以 caddy 官方为准。)

- [ ] **Step 3: 校验编排**

```bash
DOMAIN=example.com docker compose -f compose.prod.yaml config >/dev/null && echo compose-valid
docker run --rm -v "$PWD/Caddyfile:/etc/caddy/Caddyfile:ro" -e DOMAIN=example.com caddy:2 caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | tail -3
```

Expected: `compose-valid`;caddy validate 通过(`Valid configuration`)。若 healthcheck 用 `bun` 在镜像内不可用则改用 `wget`/`curl`——先确认 release 镜像里有什么(前几阶段镜像基于 debian,有 bun 作 entrypoint,`bun -e` 可用)。

- [ ] **Step 4: 提交**

```bash
git add compose.prod.yaml Caddyfile
git commit -m "feat(deploy): add production compose with Caddy auto-HTTPS"
```

---

### Task 3: 数据库备份 sidecar

**Files:**
- Create: `scripts/backup.sh`
- Modify: `compose.prod.yaml`(追加 backup 服务)

- [ ] **Step 1: 备份脚本**

创建 `scripts/backup.sh`(在容器内循环,每日跑一次;用 sqlite3 `.backup` 保证一致性):

```bash
#!/bin/sh
set -eu
# Daily consistent SQLite backup with 14-day retention.
DB_PATH="${DB_PATH:-/data/mydb.sqlite}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
RETENTION_DAYS="${RETENTION_DAYS:-14}"

mkdir -p "$BACKUP_DIR"
while true; do
  STAMP="$(date +%Y%m%d-%H%M%S)"
  OUT="$BACKUP_DIR/convertx-$STAMP.sqlite"
  if [ -f "$DB_PATH" ]; then
    sqlite3 "$DB_PATH" ".backup '$OUT'"
    gzip "$OUT"
    echo "[backup] wrote $OUT.gz"
    find "$BACKUP_DIR" -name 'convertx-*.sqlite.gz' -mtime +"$RETENTION_DAYS" -delete
  else
    echo "[backup] db not found at $DB_PATH, skipping"
  fi
  sleep 86400
done
```

（确认实际 DB 文件名:读 `src/db/db.ts` 里 `new Database(...)` 的路径——若不是 `mydb.sqlite` 则改 DB_PATH 默认值以匹配。）

- [ ] **Step 2: compose 追加 backup 服务**

在 `compose.prod.yaml` services 下加(与 app 共享 `./data` 只读挂载,输出到 `./backups`;镜像用带 sqlite3 的 alpine):

```yaml
  backup:
    image: alpine:3
    restart: always
    depends_on:
      - app
    volumes:
      - ./data:/data:ro
      - ./backups:/backups
      - ./scripts/backup.sh:/backup.sh:ro
    entrypoint: ["/bin/sh", "-c", "apk add --no-cache sqlite >/dev/null && exec /bin/sh /backup.sh"]
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"
```

- [ ] **Step 3: 校验 + 实测一次备份**

```bash
bash -n scripts/backup.sh && echo script-syntax-ok
DOMAIN=example.com docker compose -f compose.prod.yaml config >/dev/null && echo compose-valid
# 用一个临时 sqlite 验证 .backup+gzip 逻辑(不进容器,直接本机若有 sqlite3;否则用 alpine 跑一次)
docker run --rm -v "$PWD/scripts/backup.sh:/backup.sh:ro" alpine:3 sh -c \
  'apk add --no-cache sqlite >/dev/null && sqlite3 /tmp/t.sqlite "create table x(a);insert into x values(1);" && DB_PATH=/tmp/t.sqlite BACKUP_DIR=/tmp/b timeout 3 sh -c ". /backup.sh" ; ls -la /tmp/b'
```

Expected: `script-syntax-ok`、`compose-valid`;临时验证里 `/tmp/b` 出现一个 `.sqlite.gz`(timeout 3 秒中断循环,首次备份已完成)。

- [ ] **Step 4: 提交**

```bash
git add scripts/backup.sh compose.prod.yaml
git commit -m "feat(deploy): add daily SQLite backup sidecar with retention"
```

---

### Task 4: 环境模板 + 部署/升级脚本

**Files:**
- Create: `.env.production.example`
- Create: `scripts/deploy.sh`
- Create: `scripts/upgrade.sh`

- [ ] **Step 1: .env.production.example**

创建带中文注释的模板,覆盖全部生产相关变量(从 `src/helpers/env.ts` 通读一遍确保不漏):`NODE_ENV=production`、`JWT_SECRET`(注明必须改)、`DOMAIN`、`PUBLIC_URL`、`APP_IMAGE`、`ACCOUNT_REGISTRATION`、`ALLOW_UNAUTHENTICATED=false`、邮件 SMTP_*、`BILLING_ENABLED`、`PAYMENT_PROVIDER`、微信/支付宝各密钥、限额 `MAX_FILE_SIZE_MB`/`MAX_FILES_PER_JOB`/`MIN_FREE_DISK_GB`/`MAX_CONCURRENT_JOBS_PER_USER`/`CONVERSION_TIMEOUT_MINUTES`/`MAX_CONVERT_PROCESS`、`TRUST_PROXY=true`(注明 Caddy 反代下应开启)、`TZ`。每个变量一行中文注释说明用途与是否必填。

- [ ] **Step 2: scripts/deploy.sh**

```bash
#!/usr/bin/env bash
set -euo pipefail
# First-time / routine deploy. Run from the repo root on the server.
cd "$(dirname "$0")/.."

if [ ! -f .env.production ]; then
  echo "ERROR: .env.production not found. Copy .env.production.example and fill it in." >&2
  exit 1
fi
if grep -q 'JWT_SECRET=$\|JWT_SECRET=changeme\|JWT_SECRET=aLongAndSecret' .env.production; then
  echo "ERROR: set a real JWT_SECRET in .env.production before deploying." >&2
  exit 1
fi

echo "==> Pulling images"
docker compose -f compose.prod.yaml pull
echo "==> Starting stack"
docker compose -f compose.prod.yaml up -d
echo "==> Waiting for health"
sleep 10
docker compose -f compose.prod.yaml ps
docker compose -f compose.prod.yaml exec -T app bun -e "fetch('http://localhost:3000/healthcheck').then(r=>r.json()).then(j=>console.log('health:',j.status)).catch(e=>{console.error(e);process.exit(1)})"
echo "==> Deploy complete"
```

- [ ] **Step 3: scripts/upgrade.sh**

```bash
#!/usr/bin/env bash
set -euo pipefail
# Upgrade: backup DB, pull new image, recreate. Migrations run automatically via PRAGMA user_version.
cd "$(dirname "$0")/.."

STAMP="$(date +%Y%m%d-%H%M%S)"
mkdir -p backups
echo "==> Backing up database before upgrade"
if [ -f data/mydb.sqlite ]; then
  docker compose -f compose.prod.yaml exec -T app sh -c "command -v sqlite3 >/dev/null 2>&1" \
    && docker compose -f compose.prod.yaml exec -T app sqlite3 /app/data/mydb.sqlite ".backup '/app/data/pre-upgrade-$STAMP.sqlite'" \
    || cp data/mydb.sqlite "backups/pre-upgrade-$STAMP.sqlite"
  echo "==> Backup done"
fi
echo "==> Pulling new image"
docker compose -f compose.prod.yaml pull app
echo "==> Recreating app"
docker compose -f compose.prod.yaml up -d app
sleep 10
docker compose -f compose.prod.yaml ps
echo "==> Upgrade complete"
```

（DB 文件名以 Task 3 核实的实际名为准,保持一致。）

- [ ] **Step 4: 校验**

```bash
bash -n scripts/deploy.sh && bash -n scripts/upgrade.sh && echo scripts-syntax-ok
chmod +x scripts/deploy.sh scripts/upgrade.sh scripts/backup.sh
command -v shellcheck >/dev/null && shellcheck scripts/*.sh || echo "shellcheck not installed, skipped"
```

Expected: `scripts-syntax-ok`;shellcheck 若安装则无 error 级问题(warning 可接受)。

- [ ] **Step 5: 提交**

```bash
git add .env.production.example scripts/deploy.sh scripts/upgrade.sh
git commit -m "feat(deploy): add env template and deploy/upgrade scripts"
```

---

### Task 5: 运维文档 + README 部署指引

**Files:**
- Create: `docs/deploy.md`(中文)
- Modify: `README.md`(生产部署一节指向 docs/deploy.md——只暂存本任务 hunk)

- [ ] **Step 1: docs/deploy.md**

覆盖:
- 前置:已备案域名解析到服务器、开放 80/443、安装 Docker + Compose。
- 首次部署:`cp .env.production.example .env.production` → 填写(重点 JWT_SECRET/DOMAIN/PUBLIC_URL/TRUST_PROXY)→ `scripts/deploy.sh`。
- 镜像分发:本地(国内源)`docker build` → 推送阿里云容器镜像服务(个人版免费)→ 服务器 `APP_IMAGE` 指向该镜像,`docker compose pull`;或直接用 ghcr 官方镜像。
- HTTPS:Caddy 自动签发,首次启动需域名已解析;排障(端口占用、DNS 未生效)。
- 备份与恢复:备份位置 `./backups`,恢复演练步骤(停 app → gunzip → 替换 data/mydb.sqlite → 启 app);异地备份可选(rclone 到对象存储示例)。
- 升级与回滚:`scripts/upgrade.sh`;回滚 = 停 → 恢复升级前备份 → `APP_IMAGE` 指回旧 tag → up。
- 监控:compose healthcheck 自动重启 + 外部拨测 `/healthcheck`(UptimeRobot/阿里云云监控)。
- 支付上线:指向 `docs/payment-setup.md`。
- 常见问题:data 目录权限(uid 1000,呼应 Phase 2)、令牌失效(JWT_SECRET 未固定)、磁盘水位。

- [ ] **Step 2: README 生产部署指引**

README 的 Deployment 一节追加一小段,指向 `docs/deploy.md` 作为生产(HTTPS + 备份 + 商业运营)部署方式,区别于现有 compose.yaml 的开发用途。用 `git add -p` 只暂存本 hunk,`git diff --cached README.md` 验证不含用户既有未提交改动。

- [ ] **Step 3: 提交**

```bash
git add docs/deploy.md README.md
git commit -m "docs(deploy): add production deployment and operations guide"
```

---

## 收尾

- [ ] 全量:`bun test && bun run lint:tsc`;`docker compose -f compose.prod.yaml config` 通过;所有脚本 `bash -n` 通过
- [ ] 推送分支创建 PR
- [ ] **人工验证项**:在备案域名解析到位的真实服务器上跑一次 `scripts/deploy.sh`,确认 Caddy 签发证书、`https://域名/healthcheck` 返回 ok、备份文件生成;支付按 docs/payment-setup.md 做小额联调。

## 完成后

SaaS 四阶段(防滥用配额 / 转换安全加固 / 支付对接 / 生产部署)全部完成。四个功能分支依次基于前一个,可按顺序合并到 main。桌面版、一键自托管等其他分发形态为独立后续项目。
