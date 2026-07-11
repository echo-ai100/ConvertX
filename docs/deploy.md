# 生产部署与运维指南

本指南描述如何用 `compose.prod.yaml` 把 ConvertX 部署为一套具备 HTTPS、每日备份、健康检查与计费能力的生产环境,区别于仓库根目录 `README.md` 中面向本地/开发场景的 `docker-compose.yml` 示例。

涉及的文件:

- `compose.prod.yaml` —— 生产 compose 编排(`app` + `caddy` + `backup` 三个服务)
- `Caddyfile` —— 反向代理与自动 HTTPS 配置
- `.env.production.example` —— 环境变量模板,复制为 `.env.production` 后使用
- `scripts/deploy.sh` / `scripts/upgrade.sh` / `scripts/backup.sh` —— 部署、升级、备份脚本
- `docs/payment-setup.md` —— 微信支付/支付宝商户配置(本指南只在"支付上线"一节引用)

## 1. 前置条件

- 一个**已完成 ICP 备案**(若服务器在中国大陆)并已解析到目标服务器公网 IP 的域名。Caddy 需要能通过该域名被外部访问才能签发证书,解析未生效会导致首次启动失败。
- 服务器已开放 **80/443** 端口(云厂商安全组 + 系统防火墙都要放行;80 端口用于 ACME HTTP-01 校验,443 用于正式访问)。
- 服务器已安装 **Docker** 与 **Docker Compose plugin**(`docker compose version` 能正常输出即可,`compose.prod.yaml` 使用的是 `docker compose`,不是旧版 `docker-compose`)。
- 建议提前规划 `./data`(数据库与用户文件)与 `./backups`(备份产物)所在磁盘的可用空间,详见第 8 节的磁盘水位说明。

## 2. 首次部署

1. 在服务器上克隆/拉取本仓库到目标目录,进入仓库根目录。
2. 复制环境变量模板并按需填写:

   ```bash
   cp .env.production.example .env.production
   ```

   `.env.production` 中最需要重点确认的几项:

   | 变量 | 说明 |
   | --- | --- |
   | `JWT_SECRET` | **必须**改成随机强密钥(`openssl rand -base64 32`)。留空或使用模板里的占位值会被 `scripts/deploy.sh` 直接拒绝部署,详见第 3 节。 |
   | `DOMAIN` | 对外访问域名,供 `compose.prod.yaml` 中的 Caddy 服务读取并签发证书。 |
   | `PUBLIC_URL` | 建议为 `https://` + `DOMAIN`,用于生成支付回调地址等外部可达链接,详见 `docs/payment-setup.md`。 |
   | `TRUST_PROXY` | 必须设为 `true`。生产环境请求经 Caddy 反代后到达 app 容器,不设为 `true` 会导致应用无法正确识别客户端来源。 |

   其余变量(SMTP、计费、支付网关、限额等)按需填写,模板文件内每一项都有中文注释说明含义与默认值。

3. 确认 `./data` 目录存在且属主为容器运行用户(uid 1000),详见第 8 节。首次部署可以直接:

   ```bash
   mkdir -p data backups
   chown -R 1000:1000 data
   ```

4. 执行部署脚本:

   ```bash
   scripts/deploy.sh
   ```

   该脚本会:
   - 校验 `.env.production` 是否存在、`JWT_SECRET` 是否已改成真实值(未改会直接报错退出,不会启动服务);
   - `docker compose -f compose.prod.yaml pull` 拉取镜像;
   - `docker compose -f compose.prod.yaml up -d` 启动 `app`、`caddy`、`backup` 三个服务;
   - 等待约 10 秒后打印各容器状态,并在 `app` 容器内请求一次 `/healthcheck` 确认应用已就绪。

5. 部署完成后,用浏览器访问 `https://<DOMAIN>`,创建第一个账号(即管理员账号)。**不要让首个账号长期留空**,否则任何人都能注册出第一个账号。

> 提示:`.env.production` 里包含 `JWT_SECRET`、支付相关密钥等敏感信息,务必确认它不会被提交进版本库。当前仓库的 `.gitignore` 已经忽略了 `.env.production`(运行 `git check-ignore .env.production` 应输出该路径,确认生效),但仍建议部署前用 `git status` 自查一遍,避免因手动 `git add -f` 等操作意外把真实密钥提交进版本库。

## 3. 镜像分发

生产环境的镜像来源由 `.env.production` 中的 `APP_IMAGE` 决定(默认 `ghcr.io/c4illin/convertx:latest`),`compose.prod.yaml` 的 `app` 服务读取该变量。

### 方式一:直接使用 ghcr 官方镜像(最简单)

保持 `APP_IMAGE` 为默认值或显式写成:

```
APP_IMAGE=ghcr.io/c4illin/convertx:latest
```

`scripts/deploy.sh` / `scripts/upgrade.sh` 里的 `docker compose pull` 会直接从 GitHub Container Registry 拉取,不需要额外操作。若服务器访问 ghcr.io 不稳定,可参考本仓库 `Dockerfile.base` 中已配置的国内镜像源思路自行配置 Docker daemon 的 registry-mirrors,或改用方式二。

### 方式二:本地构建 + 推送阿里云容器镜像服务(ACR 个人版,免费)

适合需要自定义构建(例如使用国内 apt/pip 源加速 `Dockerfile.base`)或 ghcr 访问不稳定的场景。

1. 在**具备国内网络的构建机**(可以是本地开发机)上构建镜像:

   ```bash
   # 先构建基础镜像(含国内 apt/npm 镜像源,见 Dockerfile.base),标签必须是 convertx-base:latest,
   # 因为根目录 Dockerfile 里 `FROM convertx-base:latest AS base` 依赖这个标签
   docker build -f Dockerfile.base -t convertx-base:latest .
   docker build -t convertx:latest .
   ```

2. 在[阿里云容器镜像服务](https://cr.console.aliyun.com/)控制台开通**个人版实例**(免费),创建命名空间与镜像仓库,记录登录地址(形如 `registry.cn-hangzhou.aliyuncs.com/<namespace>/convertx`)。

3. 登录并推送:

   ```bash
   docker login --username=<阿里云账号> registry.cn-hangzhou.aliyuncs.com
   docker tag convertx:latest registry.cn-hangzhou.aliyuncs.com/<namespace>/convertx:latest
   docker push registry.cn-hangzhou.aliyuncs.com/<namespace>/convertx:latest
   ```

4. 在服务器的 `.env.production` 中把 `APP_IMAGE` 指向该镜像:

   ```
   APP_IMAGE=registry.cn-hangzhou.aliyuncs.com/<namespace>/convertx:latest
   ```

5. 在服务器上登录同一个镜像仓库后拉取:

   ```bash
   docker login --username=<阿里云账号> registry.cn-hangzhou.aliyuncs.com
   docker compose -f compose.prod.yaml pull
   docker compose -f compose.prod.yaml up -d
   ```

   之后每次发布新版本,重复"构建 → 推送 → 服务器 pull”即可,`scripts/upgrade.sh` 会自动完成拉取与重建那一步。

## 4. HTTPS

`compose.prod.yaml` 中的 `caddy` 服务挂载了仓库根目录的 `Caddyfile`:

```caddyfile
{$DOMAIN} {
	encode gzip
	reverse_proxy app:3000
	request_body {
		max_size 110MB
	}
}
```

Caddy 会在容器首次启动、且该域名的 80/443 端口可被公网访问时,自动向 Let's Encrypt 申请证书并持续自动续期,证书数据持久化在 `caddy_data` 这个具名 volume 里,重启/升级不会丢失证书。**不需要手动跑 certbot 或任何额外的签证流程**。

> **注意 `request_body max_size` 与 `MAX_FILE_SIZE_MB` 的耦合**:上面 Caddyfile 里的 `max_size 110MB` 是写死的固定值,而应用侧的 `MAX_FILE_SIZE_MB`(见 `.env.production.example`)是可调的。如果调大了 `MAX_FILE_SIZE_MB`,必须同步调大这里的 `max_size`(建议 `MAX_FILE_SIZE_MB + 10MB` 左右,预留请求头等开销),否则超过 110MB 的上传会先被 Caddy 用 413 拒绝,请求根本到不了应用,应用侧的限额形同虚设。

排障思路:

- **端口被占用**:如果服务器上已有 nginx/apache 等占用了 80 或 443,`caddy` 容器会启动失败或反复重启。执行 `docker compose -f compose.prod.yaml logs caddy` 查看报错,确认端口占用后停掉冲突服务,或调整现有反代把流量转发到本机的 80/443。
- **DNS 未生效**:如果 `dig <DOMAIN>` 或 `nslookup <DOMAIN>` 解析出的 IP 与服务器公网 IP 不一致,Let's Encrypt 的 HTTP-01 校验会失败,`caddy` 日志里会出现 `challenge failed` 一类的错误。等待 DNS 传播(通常几分钟到几小时)后,Caddy 会自动重试,无需重启容器。
- **云厂商安全组**:DNS 和 Caddy 配置都正确但仍连不上,检查云平台安全组/防火墙是否放行了 80/443(容器内 `ports` 映射正确不代表云安全组也放行了)。

## 5. 备份与恢复

### 备份策略

`backup` 服务(`compose.prod.yaml` 中的 `backup`)是一个常驻的 alpine 容器,以只读方式挂载 `./data`,执行仓库内的 `scripts/backup.sh`:

- 每 24 小时对 `data/mydb.sqlite` 执行一次 `sqlite3 .backup` 一致性备份(不是简单复制文件,不会在写入过程中产生损坏的备份);
- 备份文件命名为 `convertx-<时间戳>.sqlite`,写入后立即 `gzip` 压缩,最终产物是 `./backups/convertx-YYYYMMDD-HHMMSS.sqlite.gz`;
- 自动清理超过 **14 天**(`RETENTION_DAYS`)的历史备份。

备份只覆盖 SQLite 数据库(用户、任务记录、账单等结构化数据),**不包含** `./data` 下的用户上传/输出文件本身——这些文件默认会被应用按 `AUTO_DELETE_EVERY_N_HOURS` 自动清理,通常不需要长期保留。

### 恢复演练

1. 停止 app 服务(保留 caddy/backup 或一并停止均可,关键是 app 不再写入数据库):

   ```bash
   docker compose -f compose.prod.yaml stop app
   ```

2. 选择需要恢复的备份文件并解压:

   ```bash
   gunzip -k backups/convertx-20260710-030000.sqlite.gz
   ```

3. 用解压出的文件替换当前数据库(建议先给现有文件留一份现场副本):

   ```bash
   cp data/mydb.sqlite data/mydb.sqlite.before-restore
   cp backups/convertx-20260710-030000.sqlite data/mydb.sqlite
   ```

4. 重新启动 app:

   ```bash
   docker compose -f compose.prod.yaml up -d app
   ```

5. 访问 `https://<DOMAIN>/healthcheck` 确认返回正常,并登录抽查数据是否符合预期。

建议每季度至少完整演练一次上述步骤,确认备份文件确实可用,而不是只依赖"备份任务在跑"这一表象。

### 异地备份(可选)

`./backups` 目前只存在于服务器本地磁盘,单机故障会连同备份一起丢失。如需异地容灾,可以用 [rclone](https://rclone.org/) 把备份目录定时同步到对象存储(阿里云 OSS、S3 等),例如在服务器上配置好 `rclone.conf` 后加一条 crontab:

```cron
# 每天 04:30 把最新备份同步到阿里云 OSS,rclone remote 名为 "oss"
30 4 * * * rclone sync /path/to/convertx/backups oss:your-bucket/convertx-backups --min-age 1h
```

`--min-age 1h` 避免同步到正在写入、尚未 `gzip` 完成的临时文件。这一步不是 `compose.prod.yaml` 自带能力,需要在宿主机单独配置。

## 6. 升级与回滚

### 升级

```bash
scripts/upgrade.sh
```

该脚本会依次:

1. 在升级前对 `data/mydb.sqlite` 做一次一次性备份(优先在 `app` 容器内用 `sqlite3 .backup` 生成一致性快照到 `data/pre-upgrade-<时间戳>.sqlite`;如果容器内没有 `sqlite3`,退回为直接 `cp` 到 `backups/pre-upgrade-<时间戳>.sqlite`);
2. `docker compose -f compose.prod.yaml pull app` 拉取 `APP_IMAGE` 指向的最新镜像;
3. `docker compose -f compose.prod.yaml up -d app` 重建 `app` 容器(`caddy`、`backup` 服务不受影响,证书与常驻备份任务不会中断)。

数据库结构迁移由应用自身在启动时通过 `PRAGMA user_version` 自动完成(见 `src/db/db.ts`),不需要手动执行任何 SQL,只要镜像里包含对应版本的迁移逻辑即可。

### 回滚

如果升级后发现问题,回滚步骤:

1. 停止 app:

   ```bash
   docker compose -f compose.prod.yaml stop app
   ```

2. 用升级前 `scripts/upgrade.sh` 生成的那份备份(`data/pre-upgrade-<时间戳>.sqlite` 或 `backups/pre-upgrade-<时间戳>.sqlite`)覆盖当前数据库,做法与第 5 节"恢复演练"一致(先留一份现场副本再覆盖)。
3. 把 `.env.production` 里的 `APP_IMAGE` 改回升级前使用的旧 tag(例如从 `:latest` 改成具体的旧版本号/旧的 ACR tag)。
4. 重新拉起:

   ```bash
   docker compose -f compose.prod.yaml pull app
   docker compose -f compose.prod.yaml up -d app
   ```

回滚数据库版本号必须**不高于**回滚后的镜像所支持的 schema,否则新版本的迁移逻辑可能已经变更了旧版本不认识的表结构——这也是为什么升级前的自动备份要保留,而不是依赖"新版本兼容旧数据"的假设。

## 7. 监控

- **容器级自愈**:`compose.prod.yaml` 中 `app` 服务定义了 `healthcheck`(每 30 秒请求一次容器内的 `/healthcheck`,失败 3 次判定为不健康),配合 `restart: always`,Docker 会在容器异常退出或长期不健康时自动重启,不需要额外配置进程守护。
- **外部拨测**:健康检查端点 `GET /healthcheck` 未鉴权(`src/pages/healthcheck.tsx` 中 `auth: false`),固定返回 `{"status": "ok"}`,适合接入外部监控:
  - [UptimeRobot](https://uptimerobot.com/) 等免费监控服务,监控 `https://<DOMAIN>/healthcheck`,建议 1~5 分钟间隔;
  - 阿里云云监控的"网站监控/云拨测"功能,同样对该 URL 做 HTTP 拨测,可配置钉钉/短信/邮件告警。
- 容器级 healthcheck 只能感知"app 进程是否响应",发现真正的服务不可达(例如 DNS/证书/网络问题)仍需要依赖外部拨测。

## 8. 支付上线

计费与支付网关(微信支付、支付宝)的环境变量申请、回调地址配置、以及切到 `PAYMENT_PROVIDER=live` 前必须完成的端到端联调自测清单,见 [`docs/payment-setup.md`](./payment-setup.md)。本指南只负责把服务跑起来、保证 HTTPS 与备份;支付相关的商户资质、密钥配置、小额联调都在该文档中单独说明。

## 9. 常见问题

**Q: 报 "unable to open database file" 或数据库相关权限错误?**

容器自 v0.18 起以非 root 的 uid 1000 运行。`./data` 目录若属主不是 1000,会导致 SQLite 无法读写数据库文件。修复:

```bash
chown -R 1000:1000 ./data
```

首次部署建议在启动前就把 `./data` 目录建好并 chown 好,避免容器以 root 自动创建目录后又出现权限不一致。

**Q: 用户反馈"过一段时间就被登出/需要重新登录"?**

几乎总是 `JWT_SECRET` 没有固定成一个持久值。若该变量为空,应用会用 `randomUUID()` 生成一个随机密钥,**每次进程重启都会变**,导致此前签发的所有登录令牌全部失效。生产环境必须在 `.env.production` 中把 `JWT_SECRET` 设成固定的随机强字符串(参见第 2 节),`scripts/deploy.sh` 已经会在这个值仍是模板占位符时拒绝部署,但如果是手工改环境变量、绕过脚本直接 `docker compose up`,仍可能踩到这个坑。

**Q: 磁盘快满了,或者担心磁盘写满导致故障?**

应用内置了 `MIN_FREE_DISK_GB`(默认 5)配置项:当宿主机剩余磁盘空间低于该阈值时,会主动拒绝新的上传/转换请求,避免磁盘写满导致数据库损坏或容器异常。可以按服务器磁盘容量适当调大该值,并结合 `AUTO_DELETE_EVERY_N_HOURS`(自动清理过期上传/输出文件的周期)、以及第 5 节的备份保留策略(14 天)一起评估磁盘水位。生产环境建议额外接入宿主机级别的磁盘监控(阿里云云监控/UptimeRobot 的服务器监控等),不要完全依赖应用自身的软限制。
