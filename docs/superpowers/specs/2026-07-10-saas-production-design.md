# ConvertX SaaS 生产化上线设计

日期:2026-07-10
状态:已确认

## 背景与目标

ConvertX 已具备计费/积分/充值/管理后台的基础(mock 支付),目标是将其作为在线服务(SaaS)正式上线运营:普通用户打开网址注册即用,无需任何安装。部署条件:国内服务器 + 已备案域名 + 营业执照(可接官方支付)。

桌面版、一键自托管等其他分发形态列为后续独立项目,不在本设计范围内。

### 当前缺口

- 支付是 mock:`PAYMENT_PROVIDER=live` 只切换商户号来源,无真实网关调用、无支付回调、无订单状态同步。
- 无防滥用措施:上传无大小限制、转换子进程无超时、接口无频率限制。
- 部署是开发形态:无 HTTPS 反代、无数据库备份、无日志轮转与监控。

### 架构选型(已确认)

**单机 Docker Compose 增强**:保持单体架构,compose 编排为 app + Caddy + 备份任务,应用内实现配额与资源限制。队列/worker 分离(可扩容、网络隔离)记为演进项,用户量上来再做。

支付**直连官方**:微信支付 Native(APIv3 扫码)+ 支付宝电脑网站支付,费率 0.6%,不走聚合服务商。

---

## 第一节:支付对接

### 模块结构

新增 `src/payment/` 目录,统一网关接口,现有 `createPaymentRequest` 的 live 分支改为调用真实网关:

```
src/payment/
  gateway.ts    # PaymentGateway 接口: createOrder / verifyNotify / queryOrder
  wechat.ts     # 微信支付 Native (APIv3): 下单拿 code_url → 页面本地生成二维码
  alipay.ts     # 支付宝电脑网站支付: 生成收银台跳转链接
  mock.ts       # 保留现有 mock,开发/测试用
```

SDK:支付宝用官方 `alipay-sdk`;微信用 `wechatpay-node-v3`,实现前先验证 Bun 兼容性,不兼容则手写 APIv3 签名(请求签名 + 平台证书验签,工作量可控)。

### 订单流程

1. 用户选套餐 → 创建订单。`payments` 表新增独立商户订单号字段 `order_no`(格式 `CX` + 时间戳 + 随机数);不复用自增 id 当商户单号(数据库重建会与支付平台历史单号冲突)。
2. 微信:页面内展示二维码等待扫码;支付宝:跳转支付宝收银台。
3. 等待页每 3 秒轮询 `GET /recharge/status/:id`,支付完成自动跳转成功页。

### 回调与幂等(核心正确性)

- 新增免登录回调接口 `POST /recharge/notify/wechat`、`POST /recharge/notify/alipay`:先验签,后幂等处理——仅当订单为 `pending` 时加积分并标记 `completed`;重复通知直接返回成功应答。
- 加积分、更新订单状态、写 `credit_transactions` 流水在**同一个 SQLite 事务**内完成。
- 兜底对账:定时任务(复用 auto-delete 调度模式)对创建超 5 分钟仍 pending 的订单主动 `queryOrder` 补单;超 2 小时未支付标记 `expired`。

### 配置项

新增:`PUBLIC_URL`(回调公网地址)、`WECHAT_APP_ID` / `WECHAT_MCH_ID` / `WECHAT_API_V3_KEY` / `WECHAT_PRIVATE_KEY_PATH` / `WECHAT_SERIAL_NO`、`ALIPAY_APP_ID` / `ALIPAY_PRIVATE_KEY` / `ALIPAY_PUBLIC_KEY`。废弃现有占位变量(`ALIPAY_MERCHANT_ID` / `ALIPAY_ACCESS_KEY` / `WECHAT_MERCHANT_ID` / `WECHAT_ACCESS_KEY`)。

### 测试

网关网络层可注入 mock(与转换器 mock `execFile` 同一思路)。重点:验签正确性、幂等(同一通知收两次只加一次分)、事务原子性。

---

## 第二节:防滥用与配额

计费系统已限制付费消耗;本节堵住**免费入口被刷**与**单请求耗尽资源**。全部单机内存实现,不引入 Redis。

### 上传限制

- 单文件大小上限 `MAX_FILE_SIZE_MB`(默认 100)、单任务文件数上限 `MAX_FILES_PER_JOB`(默认 20);应用层校验 + Caddy `request_body` 双重限制。
- 上传前检查磁盘剩余空间,低于水位线(默认 5GB)拒绝新任务并提示稍后再试(SQLite 与上传文件同盘,磁盘满会拖垮整个服务)。

### 接口限流

新增 `src/helpers/rateLimit.ts`,内存令牌桶,按用户 id / IP 两个维度:

| 接口 | 限制 |
|---|---|
| 登录、注册、发验证码 | 防撞库、防批量注册刷初始积分;同 IP 注册每小时限 3 次 |
| 创建充值订单 | 每用户每分钟 2 单;未付订单超 5 笔不允许再下 |
| 上传、发起转换 | 每用户并发 job 数上限(默认 2) |

### 转换过程控制

- 每个转换子进程强制超时 `CONVERSION_TIMEOUT_MINUTES`(默认 10),超时 kill 整个进程树、该文件标记失败并**退还该文件积分**。
- `MAX_CONVERT_PROCESS` 生产默认从不限改为保守值(默认 2)。

### SaaS 模式硬约束

生产配置强制 `ALLOW_UNAUTHENTICATED=false`;邮箱验证(已有)作为注册门槛。一次性邮箱黑名单、设备指纹不做(YAGNI,出现实际滥用再加)。

---

## 第三节:转换安全加固

威胁模型:恶意文件借外部工具解析漏洞攻击服务器(RCE),或构造样本(解压炸弹/超大像素图)耗尽内存磁盘。分三层:

### 1. 参数与路径安全(应用层)

- 目标格式、转换器名必须命中 `converters/main.ts` 注册表白名单才拼入命令行(防参数注入)。
- 传给外部工具的路径统一用绝对路径,避免以 `-` 开头的文件名被解析为参数;文件名沿用 `sanitize-filename`。

### 2. 工具链收紧(镜像层)

- **ImageMagick `policy.xml`**(重点):禁用 `MVG/MSL/URL/EPHEMERAL` 等危险 coder(ImageTragick 攻击面);设资源上限(内存 1GB、像素面积、磁盘),超限失败而非吃光内存。
- Ghostscript 显式以 `-dSAFER` 调用;SVG 工具(Inkscape/resvg)确认不解析外部引用。
- 容器内建非 root 用户运行应用,转换子进程随之降权。

### 3. 容器兜底(部署层)

compose 设 `mem_limit`(默认 4G)、`cpus`、`pids_limit`(512,防 fork 炸弹)、`no-new-privileges`、drop 全部 capabilities 按需加回。工具被攻破时损害锁在容器内,重启即恢复;仅 `./data` 卷可写。

### 演进项(明确不做)

转换进程网络隔离:彻底实现需拆独立 worker 容器(架构方案二);当前主容器需访问微信/支付宝 API,无法整体断网。超时 + 内存/进程数限制已覆盖大部分实际风险。

---

## 第四节:生产部署套件

### 编排:`compose.prod.yaml`

| 服务 | 职责 |
|---|---|
| app | 现有镜像 + 第三节资源限制;`restart: always`;用已有 `/healthcheck` 配 compose healthcheck;json-file 日志 + `max-size` 轮转 |
| caddy | 自动 HTTPS(Let's Encrypt,备案域名可正常签发);反代 app:3000;`request_body` 上限 |
| backup | 轻量 sidecar,每天凌晨 `sqlite3 ".backup"` 一致性备份(WAL 下安全),gzip 按日期存 `./backups`,保留 14 天 |

异地备份(rclone 到对象存储)写入运维文档作为可选步骤。

### 镜像分发

本地(国内源)构建 → 推送阿里云容器镜像服务(个人版免费)→ 生产服务器只 `docker compose pull`,不在生产机上跑大构建。

### 脚本与配置

- `.env.production.example`:所有必需变量带中文注释;缺关键变量(JWT_SECRET、支付密钥等)时应用**启动即报错退出**,不带病运行。
- `scripts/deploy.sh`:检查 .env → pull → up -d → 打印健康检查结果。
- `scripts/upgrade.sh`:先备份数据库 → pull 新镜像 → 重建容器(迁移靠已有 `PRAGMA user_version` 自动完成)。

### 运维文档:`docs/deploy.md`(中文)

首次上线步骤、微信/支付宝商户后台配置要点(回调地址、证书/密钥获取)、备份恢复演练、升级回滚、常见问题。

### 监控

不引入 Prometheus 等重型方案:compose healthcheck 自动重启 + 外部拨测(UptimeRobot / 阿里云云监控盯 `/healthcheck`)+ 管理后台已有数据。

---

## 实施顺序建议

1. 防滥用与配额(第二节)——纯应用内改动,可独立测试
2. 转换安全加固(第三节)——镜像与应用小改动
3. 支付对接(第一节)——工作量最大,需商户资质材料并行准备
4. 生产部署套件(第四节)——收尾集成,上线演练

## 后续形态(不在本期)

- 一键自托管:优化镜像体积、安装脚本、NAS 应用商店上架
- 桌面版:壳包装 SaaS 或本地转换裁剪版
