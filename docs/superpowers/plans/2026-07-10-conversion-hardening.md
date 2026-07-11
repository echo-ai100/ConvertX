# 转换安全加固 实施计划(SaaS 生产化 2/4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 收紧转换链的攻击面:目标格式白名单、绝对路径、关闭 LaTeX shell-escape、ImageMagick policy.xml、容器内非 root 运行。

**Architecture:** 应用层(Task 1-3)是纯 TypeScript 改动,走 TDD;镜像层(Task 4-5)改 release 阶段 Dockerfile(不动 Dockerfile.base,避免重建 3.8GB 基础镜像),用本地已有的 `convertx-base:latest` 做增量构建验证。

**Tech Stack:** Bun + Elysia、bun:test、Docker(本机 27.5.1,已有 convertx-base:latest 镜像,ImageMagick 7.1.2 @ /etc/ImageMagick-7/policy.xml,gs 10.07)。

**设计文档:** `docs/superpowers/specs/2026-07-10-saas-production-design.md` 第三节。

## Global Constraints

- 分支 `feat/conversion-hardening`(基于 feat/abuse-limits)
- 运行时 Bun,测试 `bun test`;每任务结束 `bun run lint:tsc` 干净
- 提交遵循 conventional commits
- 不修改 `Dockerfile.base`(工作区有用户未提交改动,且 policy/USER 放 release 阶段即可生效)
- 镜像验证一律用增量构建:`docker build -t convertx:hardening-test .`(FROM convertx-base:latest 秒级复用)

## 前置结论(已核实,实施时无需再查)

- Ghostscript 无任何转换器直接调用(grep 证实),仅作为 ImageMagick delegate 被调;gs 10.07 默认 SAFER,policy.xml 资源限制覆盖其消耗 → spec 中"-dSAFER 显式调用"一项 **N/A,关闭**。
- 已知接受风险(记录,不在本期修):SVG 经 Inkscape 转换时 `xlink:href` 可读取容器内本地文件并嵌入输出(Inkscape 无禁用开关);缓解依赖后续 worker 隔离(架构方案二)。容器内敏感面有限(密钥走 env,不落盘;db 文件是主要暴露点)。

---

### Task 1: 转换目标白名单校验

**Files:**
- Modify: `src/converters/main.ts`(新增导出函数)
- Modify: `src/pages/convert.tsx`(校验接入)
- Test: `tests/converters/main.test.ts`(新建)

**Interfaces:**
- Produces: `isSupportedConversion(converterName: string, convertTo: string): boolean` — converterName 必须是注册表键,且 convertTo 在该转换器的输出格式列表中

**背景:** convert.tsx 目前只挡了 convertTo 里的 `/`、`\`、`..`;converterName 和 convertTo 未对注册表白名单校验,任意字符串会流进文件名与工具参数。

- [ ] **Step 1: 写失败的测试**

创建 `tests/converters/main.test.ts`:

```ts
import { describe, expect, test } from "bun:test";
import { isSupportedConversion } from "../../src/converters/main";

describe("isSupportedConversion", () => {
  test("accepts a registered converter with a valid target", () => {
    expect(isSupportedConversion("ffmpeg", "mp4")).toBe(true);
  });
  test("rejects an unknown converter", () => {
    expect(isSupportedConversion("evil", "mp4")).toBe(false);
  });
  test("rejects a target the converter does not produce", () => {
    expect(isSupportedConversion("vips", "mp4")).toBe(false);
  });
  test("rejects argument-injection shaped targets", () => {
    expect(isSupportedConversion("ffmpeg", "-i")).toBe(false);
    expect(isSupportedConversion("ffmpeg", "mp4 -vf foo")).toBe(false);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `bun test tests/converters/main.test.ts`
Expected: FAIL,`isSupportedConversion` 未导出

- [ ] **Step 3: 实现**

`src/converters/main.ts` 中已有模块级 `allTargets`(converterName → 输出格式数组)。在 `getAllTargets` 附近追加:

```ts
export function isSupportedConversion(converterName: string, convertTo: string): boolean {
  return allTargets[converterName]?.includes(convertTo) ?? false;
}
```

`src/pages/convert.tsx`:import 追加 `isSupportedConversion`(与 `handleConvert` 同一 import),把现有校验块

```ts
    if (
      !converterName ||
      convertTo.includes("/") ||
      convertTo.includes("\\") ||
      convertTo.includes("..")
    ) {
      return redirect(`${WEBROOT}/`, 302);
    }
```

替换为:

```ts
    if (!converterName || !isSupportedConversion(converterName, convertTo)) {
      return redirect(`${WEBROOT}/`, 302);
    }
```

(白名单是注册表里的合法扩展名,天然排除 `/`、`..`、空格与 `-` 前缀,旧的黑名单检查被严格取代。)

注意:convertTo 在校验前经过 `normalizeFiletype()`,而 `allTargets` 存的是转换器原生格式 ID——先写测试确认 `isSupportedConversion("ffmpeg", normalizeFiletype("mp4"))` 为 true;若 normalize 与注册表不一致(如 `jpg`→`jpeg`),校验点改放在 normalize 之前的原始 `body.convert_to.split(",")[0]` 上,并在报告中说明选择。

- [ ] **Step 4: 运行确认通过**

Run: `bun test && bun run lint:tsc`
Expected: 全绿

- [ ] **Step 5: 提交**

```bash
git add src/converters/main.ts src/pages/convert.tsx tests/converters/main.test.ts
git commit -m "feat(security): validate conversion target against converter registry"
```

---

### Task 2: 上传/输出目录绝对路径化

**Files:**
- Modify: `src/index.tsx`(uploadsDir/outputDir 定义处)

**Interfaces:**
- Produces: `uploadsDir`、`outputDir` 变为绝对路径(仍以 `/` 结尾),所有消费方(upload/convert/jobs 清理/billing)拼接行为不变

**背景:** 目前是 `"./data/uploads/"` 相对路径,传给外部工具的路径以 `./` 开头虽不会被当参数,但绝对化后与 CWD 解耦、防御更明确(spec 第三节第 1 条)。

- [ ] **Step 1: 修改定义**

`src/index.tsx` 中找到 `uploadsDir` / `outputDir` 的导出定义,改为:

```ts
import { resolve } from "node:path";

export const uploadsDir = `${resolve("./data/uploads")}/`;
export const outputDir = `${resolve("./data/output")}/`;
```

(保留结尾 `/`,消费方全部使用 `${uploadsDir}${...}` 拼接,行为不变。)

- [ ] **Step 2: 全量回归**

Run: `bun test && bun run lint:tsc`
Expected: 全绿(billing 退款测试用自己的 tmpdir,不受影响)

- [ ] **Step 3: 冒烟验证**

```bash
JWT_SECRET=test bun run dev &
sleep 2
curl -s http://localhost:3000/healthcheck
kill %1
```
Expected: healthcheck 返回正常。

- [ ] **Step 4: 提交**

```bash
git add src/index.tsx
git commit -m "feat(security): resolve upload and output dirs to absolute paths"
```

---

### Task 3: 关闭 LaTeX shell-escape

**Files:**
- Modify: `src/converters/xelatex.ts`
- Test: `tests/converters/xelatex.test.ts`(更新既有断言)

**背景:** latexmk 调用未显式禁用 shell-escape;TeX Live 默认 restricted 模式仍允许白名单命令。恶意 .tex 是用户可上传的输入,显式 `-no-shell-escape` 关死 `\write18`。

- [ ] **Step 1: 更新测试(先失败)**

`tests/converters/xelatex.test.ts` 中现有对 latexmk 参数的断言,在期望参数数组中 `-xelatex` 之后加入 `"-no-shell-escape"`(按现有测试的断言风格改)。

Run: `bun test tests/converters/xelatex.test.ts`
Expected: FAIL(实现还没加参数)

- [ ] **Step 2: 实现**

`src/converters/xelatex.ts` 的 execFile 参数数组改为:

```ts
      ["-xelatex", "-no-shell-escape", "-interaction=nonstopmode", `-output-directory=${outputPath}`, filePath],
```

- [ ] **Step 3: 运行确认通过**

Run: `bun test && bun run lint:tsc`
Expected: 全绿

- [ ] **Step 4: 提交**

```bash
git add src/converters/xelatex.ts tests/converters/xelatex.test.ts
git commit -m "fix(security): disable LaTeX shell-escape in xelatex converter"
```

---

### Task 4: ImageMagick policy.xml

**Files:**
- Create: `docker/imagemagick-policy.xml`
- Modify: `Dockerfile`(release 阶段 COPY)

**背景:** 镜像内 `/etc/ImageMagick-7/policy.xml` 是发行版默认,未禁用 ImageTragick 攻击面 coder,也无资源上限。放 release 阶段 COPY,不重建基础镜像。

- [ ] **Step 1: 创建 policy 文件**

`docker/imagemagick-policy.xml`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE policymap [
  <!ELEMENT policymap (policy)*>
  <!ELEMENT policy (#PCDATA)>
  <!ATTLIST policy domain (delegate|coder|filter|path|resource) #IMPLIED>
  <!ATTLIST policy name CDATA #IMPLIED>
  <!ATTLIST policy rights CDATA #IMPLIED>
  <!ATTLIST policy pattern CDATA #IMPLIED>
  <!ATTLIST policy value CDATA #IMPLIED>
]>
<policymap>
  <!-- 资源上限: 超限失败而不是耗尽宿主 -->
  <policy domain="resource" name="memory" value="1GiB"/>
  <policy domain="resource" name="map" value="2GiB"/>
  <policy domain="resource" name="disk" value="4GiB"/>
  <policy domain="resource" name="area" value="512MP"/>
  <policy domain="resource" name="width" value="32KP"/>
  <policy domain="resource" name="height" value="32KP"/>
  <policy domain="resource" name="time" value="600"/>
  <policy domain="resource" name="thread" value="2"/>
  <!-- ImageTragick 攻击面: 禁用脚本类 coder 与远程获取 -->
  <policy domain="coder" rights="none" pattern="MVG"/>
  <policy domain="coder" rights="none" pattern="MSL"/>
  <policy domain="coder" rights="none" pattern="EPHEMERAL"/>
  <policy domain="coder" rights="none" pattern="URL"/>
  <policy domain="coder" rights="none" pattern="HTTP"/>
  <policy domain="coder" rights="none" pattern="HTTPS"/>
  <policy domain="coder" rights="none" pattern="FTP"/>
  <!-- 禁用管道路径与间接读取 -->
  <policy domain="path" rights="none" pattern="|*"/>
  <policy domain="path" rights="none" pattern="@*"/>
</policymap>
```

- [ ] **Step 2: Dockerfile release 阶段 COPY**

`Dockerfile` 的 `FROM base AS release` 段内(`RUN mkdir data` 附近)加:

```dockerfile
COPY docker/imagemagick-policy.xml /etc/ImageMagick-7/policy.xml
```

- [ ] **Step 3: 构建并验证 policy 生效**

```bash
docker build -t convertx:hardening-test .
docker run --rm convertx:hardening-test magick -list policy | head -40
```

Expected: 输出包含 `Path: /etc/ImageMagick-7/policy.xml`,以及 memory/disk/area 等 resource 条目与 MVG/MSL/URL 等 coder 的 `rights: None`。

功能验证(MVG 被拒、正常转换不受影响):

```bash
printf 'push graphic-context\nviewbox 0 0 64 64\nfill red\nrectangle 0,0,63,63\npop graphic-context\n' > /tmp/test.mvg
docker run --rm -v /tmp:/t convertx:hardening-test sh -c 'magick /t/test.mvg /t/out.png; echo exit=$?'
docker run --rm convertx:hardening-test sh -c 'magick -size 10x10 xc:red /tmp/ok.png && echo normal-ok'
```

Expected: MVG 转换报 policy 错误(exit 非 0),普通转换输出 `normal-ok`。

- [ ] **Step 4: 提交**

```bash
git add docker/imagemagick-policy.xml Dockerfile
git commit -m "feat(security): harden ImageMagick with restrictive policy.xml"
```

---

### Task 5: 容器内非 root 运行

**Files:**
- Modify: `Dockerfile`(release 阶段 useradd + chown + USER)
- Modify: `README.md`(升级注意——仅本任务的行,工作区 README 有用户未提交改动,提交时用 `git apply --cached` 手工补丁只暂存本任务的 hunk,做不到干净分离就跳过 README 改动并在报告说明)

**背景:** 容器目前以 root 运行,任何转换器被打穿即 root shell。降权为专用用户,转换子进程随之降权。

- [ ] **Step 1: Dockerfile release 阶段改造**

在 `FROM base AS release` 段,`RUN mkdir data` 替换为:

```dockerfile
RUN useradd --system --create-home --uid 1000 convertx \
  && mkdir -p /app/data \
  && chown -R convertx:convertx /app

USER convertx
```

(`--create-home`:calibre/libreoffice 需要可写 HOME;`QTWEBENGINE_CHROMIUM_FLAGS=--no-sandbox` 已有,保留。)

- [ ] **Step 2: 构建与运行验证**

```bash
docker build -t convertx:hardening-test .
docker run --rm convertx:hardening-test id
docker run --rm -d --name cx-test -p 3999:3000 -e JWT_SECRET=test convertx:hardening-test
sleep 3
curl -s http://localhost:3999/healthcheck; echo
docker logs cx-test 2>&1 | tail -5
docker stop cx-test
```

Expected: `id` 输出 `uid=1000(convertx)`;healthcheck 正常;日志无权限错误。

- [ ] **Step 3: 转换冒烟(验证降权后工具链可用)**

```bash
docker run --rm --user convertx convertx:hardening-test sh -c 'cd /tmp && magick -size 10x10 xc:red ok.png && soffice --headless --version | head -1 && echo smoke-ok'
```

Expected: 输出 LibreOffice 版本行与 `smoke-ok`。

- [ ] **Step 4: README 升级注意**

README 的 Deployment 一节(docker-compose 示例之后)追加一行:

```markdown
> [!NOTE]
> Since v0.18 the container runs as uid 1000 instead of root. If you upgrade an existing deployment and hit database permission errors, run `chown -R 1000:1000 ./data` once on the host.
```

(遵循本任务 Files 中的暂存注意事项。)

- [ ] **Step 5: 提交**

```bash
git add Dockerfile README.md
git commit -m "feat(security): run container as non-root user"
```

---

## 收尾

- [ ] 全量验证:`bun test && bun run lint:tsc`;`docker build` 成功且两项镜像验证通过
- [ ] 清理测试镜像:`docker rmi convertx:hardening-test`
- [ ] 推送分支,创建 PR(base: feat/abuse-limits 或 main,视前一 PR 合并状态)

## 后续计划

3. 支付对接(`2026-07-10-payment-integration.md`,待写)
4. 生产部署套件(`2026-07-10-production-deploy.md`,待写)
