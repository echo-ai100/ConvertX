# 支付商户配置指南

本指南说明如何为 ConvertX 的积分充值功能配置真实的微信支付与支付宝网关。充值/账单相关代码路径:

- `src/payment/index.ts` —— 网关工厂,按 `PaymentMethod` 组装 `WechatGateway` / `AlipayGateway`
- `src/payment/wechat.ts` —— 微信支付 v3 Native 下单(扫码支付)
- `src/payment/alipay.ts` —— 支付宝电脑网站支付(`alipay.trade.page.pay`,跳转支付)
- `src/pages/recharge.tsx` —— 充值页面、下单路由 `POST /recharge/pay`
- `src/pages/paymentNotify.tsx` —— 异步回调路由 `POST /recharge/notify/wechat`、`POST /recharge/notify/alipay`
- `src/payment/fulfillment.ts` —— 幂等发放积分
- `src/payment/reconcile.ts` —— 定时对账,补发漏掉的回调、关闭长期未支付订单

在正式接入前,请先通读一遍,理解各环境变量的用途,再到微信商户平台 / 支付宝开放平台申请资质。

## 1. 前置条件:`PUBLIC_URL`

无论接入微信还是支付宝,都必须先设置:

```
PUBLIC_URL=https://your-domain.example.com
```

- 必须是**回调可达的公网 https 地址**(微信/支付宝服务器要主动向它发起 POST 请求),不能是 `localhost`、内网 IP,也不能是 http。
- 不要带末尾斜杠。
- 如果部署时设置了 `WEBROOT`(反向代理子路径),回调地址会自动拼接为 `{PUBLIC_URL}{WEBROOT}/recharge/notify/{wechat|alipay}`,即:

  ```
  {PUBLIC_URL}{WEBROOT}/recharge/notify/wechat
  {PUBLIC_URL}{WEBROOT}/recharge/notify/alipay
  ```

  例如 `PUBLIC_URL=https://pay.example.com` 且未设置 `WEBROOT` 时:

  ```
  https://pay.example.com/recharge/notify/wechat
  https://pay.example.com/recharge/notify/alipay
  ```

  这两个地址就是要分别填到微信商户平台 / 支付宝开放平台"服务器异步通知地址"里的值(见下文)。

- 支付宝的同步跳转地址(`return_url`)由代码自动拼接为 `{PUBLIC_URL}{WEBROOT}/recharge`,无需单独配置,只需保证 `PUBLIC_URL` 正确即可。

`PUBLIC_URL` 未设置或不可从公网访问时,创建的支付宝/微信订单回调会一直收不到,订单会停留在 `pending`,只能靠对账任务(见第 4 节)在过期窗口后关闭订单,不会正常到账。

## 2. 微信支付(Native 扫码支付)

ConvertX 使用微信支付 v3 API 的 **Native 下单**(`/v3/pay/transactions/native`),用户扫码支付,页面轮询 `/recharge/status/:paymentId` 等待到账。

### 2.1 开通与所需资料

1. 在[微信支付商户平台](https://pay.weixin.qq.com/)完成商户号申请及入驻审核(需要企业营业执照等资质,个体户也可申请个体户商户号)。
2. 在「产品中心」开通 **Native 支付** 产品权限。
3. 在公众平台或商户平台关联/创建一个 **APPID**(公众号、小程序或开放平台应用均可,只要与商户号完成绑定授权)。

### 2.2 获取各项配置

| 环境变量 | 获取位置 | 说明 |
| --- | --- | --- |
| `WECHAT_APP_ID` | 公众平台/开放平台「开发」-「基本配置」 | 已与商户号绑定的 AppID |
| `WECHAT_MCH_ID` | 商户平台「账户中心」-「商户信息」 | 10 位数字商户号 |
| `WECHAT_API_V3_KEY` | 商户平台「账户中心」-「API 安全」-「设置 APIv3 密钥」 | 32 位字符串,首次设置后妥善保管,丢失只能重置 |
| `WECHAT_CERT_SERIAL` | 商户平台「账户中心」-「API 安全」-「申请 API 证书」下载后,证书详情里的「证书序列号」 | 与 `WECHAT_PRIVATE_KEY` 成对 |
| `WECHAT_PRIVATE_KEY` | 同上,下载的证书压缩包内 `apiclient_key.pem` | 商户私钥,PEM 格式,用于给请求签名(见 `wechat.ts` 的 `buildAuthHeader`) |
| `WECHAT_PLATFORM_CERT` | 通过 [微信支付平台证书下载工具](https://github.com/wechatpay-apiv3/CertificateDownloader) 或调用「获取平台证书」接口下载 | 微信支付平台证书(**不是**商户自己的证书),PEM 格式,用于验证微信回调/查单响应的签名 |

以上三个 PEM 类型的变量(`WECHAT_PRIVATE_KEY`、`WECHAT_PLATFORM_CERT`)直接把证书文件内容(含 `-----BEGIN ...-----` / `-----END ...-----` 行)整体作为环境变量值,换行可以保留为 `\n` 或真实换行,取决于部署方式(见第 5 节的 docker-compose 示例)。

### 2.3 回调地址配置

微信支付 v3 的通知地址是随下单请求(`notify_url` 字段)一起提交的,不需要在商户平台后台单独填写,ConvertX 会在创建订单时自动带上:

```
{PUBLIC_URL}{WEBROOT}/recharge/notify/wechat
```

只需确保该地址能被微信服务器公网访问到(HTTPS,且证书有效)。

## 3. 支付宝(电脑网站支付)

ConvertX 使用支付宝**电脑网站支付**(`alipay.trade.page.pay`),下单后跳转到支付宝收银台,支付完成后跳回 `{PUBLIC_URL}{WEBROOT}/recharge`,并通过异步通知完成到账。

### 3.1 开通与所需资料

1. 在[支付宝开放平台](https://open.alipay.com/)创建**网页/移动应用**,完成企业主体认证。
2. 在应用「功能列表」中添加并签约 **电脑网站支付** 能力,等待审核通过。
3. 在应用「开发设置」-「接口加签方式」中选择 **公钥模式**(推荐,与本项目 `alipay.ts` 的验签实现一致)。

### 3.2 获取各项配置

| 环境变量 | 获取位置 | 说明 |
| --- | --- | --- |
| `ALIPAY_APP_ID` | 应用详情页顶部 | 支付宝分配的应用 ID |
| `ALIPAY_SELLER_ID` | 支付宝商家账号/沙箱账号详情中的卖家用户 ID（PID） | 通常以 `2088` 开头，用于确认异步通知属于当前收款账户；不是 AppID |
| `ALIPAY_PRIVATE_KEY` | 本地使用[支付宝开放平台开发助手](https://opendocs.alipay.com/common/02kipl)生成 RSA2 密钥对,私钥填这里 | 应用私钥,PEM 格式,用于给请求签名 |
| `ALIPAY_PUBLIC_KEY` | 生成密钥对时把「应用公钥」上传到开放平台「接口加签方式」页面后,页面会显示对应的「**支付宝公钥**」 | 注意不是应用公钥,是支付宝公钥,用于验证支付宝返回/回调的签名 |

支付宝开放平台开发助手生成的私钥/公钥默认是不带 PEM 头尾(`-----BEGIN...-----`)的一行 Base64,`rsaSignSha256`/`rsaVerifySha256`(`src/payment/crypto.ts`)按 PKCS#8/X.509 PEM 解析,因此若使用助手导出的"裸密钥",需要自行包装成标准 PEM 格式(添加 `-----BEGIN PRIVATE KEY-----` / `-----BEGIN PUBLIC KEY-----` 头尾并按 64 字符换行),或直接从支持导出标准 PEM 的工具生成。

### 3.3 回调地址配置

支付宝没有"下单时动态传入生效"的说法那么宽松,但本项目同样是每次下单请求里带上 `notify_url`(见 `alipay.ts` 的 `buildPublicParams`),自动填入:

```
{PUBLIC_URL}{WEBROOT}/recharge/notify/alipay
```

无需在开放平台后台单独配置回调地址,但部分资质审核/工单流程可能要求你提供该地址作为参考,可以按上面的规则手工拼出来提供。

### 3.4 支付宝沙箱联调

沙箱仍使用 `PAYMENT_PROVIDER=live`,区别是 AppID、密钥和网关地址都来自支付宝开放平台的沙箱环境。按以下步骤配置:

1. 在支付宝开放平台进入沙箱控制台,获取**沙箱应用 AppID**和沙箱商家账号的**卖家用户 ID（PID）**,分别填入 `ALIPAY_APP_ID` 和 `ALIPAY_SELLER_ID`。
2. 为该沙箱应用生成 RSA2 应用密钥对。把**应用私钥**的标准 PEM 内容填入 `ALIPAY_PRIVATE_KEY`,再把配对的**应用公钥**上传到沙箱应用的「接口加签方式」配置中。
3. 应用公钥上传后,从同一配置页面复制支付宝生成的**支付宝沙箱公钥**,以标准 PEM 格式填入 `ALIPAY_PUBLIC_KEY`。
4. 为 ConvertX 配置一个支付宝服务器可以访问的公网 HTTPS `PUBLIC_URL`,然后使用以下配置启动服务:

   ```dotenv
   BILLING_ENABLED=true
   PAYMENT_PROVIDER=live
   ALIPAY_APP_ID=<sandbox app id>
   ALIPAY_SELLER_ID=<sandbox seller PID>
   ALIPAY_PRIVATE_KEY=<sandbox application private key PEM>
   ALIPAY_PUBLIC_KEY=<Alipay sandbox public key PEM>
   ALIPAY_GATEWAY_URL=https://openapi-sandbox.dl.alipaydev.com/gateway.do
   PUBLIC_URL=https://<public callback domain>
   ```

> [!IMPORTANT]
> **应用公钥不等于支付宝公钥。** 应用公钥只上传到沙箱控制台,不能填入 `ALIPAY_PUBLIC_KEY`;`ALIPAY_PUBLIC_KEY` 必须填写控制台返回的支付宝沙箱公钥,用于验证支付宝响应和回调签名。`ALIPAY_SELLER_ID` 是收款账号的 PID,也不是 AppID。

`ALIPAY_GATEWAY_URL` 使用严格白名单:只接受生产地址 `https://openapi.alipay.com/gateway.do` 和沙箱地址 `https://openapi-sandbox.dl.alipaydev.com/gateway.do` 的精确值。两个地址都是 HTTPS;其他域名、HTTP、端口、查询参数、片段或带账号密码的 URL 即使使用 HTTPS 也会被拒绝。正式发布前删除该变量或将其清空,ConvertX 就会恢复使用生产网关。

`PUBLIC_URL` 及自动生成的 `/recharge/notify/alipay` 回调必须能从公网访问,有效的 HTTPS 证书和反向代理也必须允许支付宝服务器访问该路径;仅能在本机或内网打开的地址无法完成异步到账。

沙箱最终验收时,使用沙箱买家账号从 `/recharge` 完成一笔充值,并确认:

- [ ] 浏览器支付后返回 `/recharge`。
- [ ] 对应 `payments` 记录的 `payment_status` 为 `completed`。
- [ ] 用户积分只增加一次,重复通知不会重复入账。
- [ ] `credit_transactions` 表存在一条 `type='recharge'` 的对应流水。

## 4. 从 mock 切换到 live

ConvertX 默认以 `PAYMENT_PROVIDER=mock` 运行,充值走 `/recharge/mock-pay/:paymentId` 的"模拟支付成功"按钮,不依赖任何网关配置,适合本地开发和演示。

切换到真实收款的步骤:

1. 完成计划使用网关对应的第 2/3 节商户资质申请,拿到该网关的全部凭证。
2. 设置两个网关共用的 `PUBLIC_URL` 和 `PAYMENT_PROVIDER=live`。
3. 只需配置实际使用的支付网关凭证;用户选择某个支付方式下单时,代码才会检查对应的一组配置(缺少时会报 `Missing required payment configuration: XXX`,见 `src/payment/index.ts` 的 `requireConfig`):
   - 使用微信支付时:`WECHAT_APP_ID`、`WECHAT_MCH_ID`、`WECHAT_API_V3_KEY`、`WECHAT_CERT_SERIAL`、`WECHAT_PRIVATE_KEY`、`WECHAT_PLATFORM_CERT`
   - 使用支付宝时:`ALIPAY_APP_ID`、`ALIPAY_SELLER_ID`、`ALIPAY_PRIVATE_KEY`、`ALIPAY_PUBLIC_KEY`
4. 同时需要 `BILLING_ENABLED=true`,充值入口才会对用户开放(见 `canCreateRechargePayment`)。
5. 重启服务。`PAYMENT_PROVIDER=live` 下单时会调用用户所选网关的 `createOrder`,微信走扫码页(`/recharge/pay-wait/:paymentId`),支付宝走 302 跳转到收银台。
6. 建议先用所选网关的**沙箱/仿真环境**(如第 3.4 节支付宝沙箱)跑通一遍流程,再切正式商户号。

只要有任一网关暂时没配置齐全(例如只开通了微信),另一网关的按钮点击后会在下单阶段捕获异常并跳回 `/recharge?error=payment-config`,不会导致整个页面报错。

## 5. 部署示例(docker-compose 环境变量)

PEM 类型的变量建议使用 `\n` 转义的单行字符串放进环境变量(docker-compose 的 `environment:` 是逐行文本,不方便放多行证书),部署时程序按字符串原样传给加解密函数,只要 Node/Bun 的 `crypto` 能解析出合法 PEM 即可(实际换行符还是真实的 `\n` 字节,不是字面 `\` + `n`,常见做法是在部署脚本里用 `sed`/`envsubst` 把证书文件内容读入并替换真实换行为 `\n` 后再赋值,或使用支持多行的 `.env` 文件/secret 挂载)。以下示例同时配置两个网关;只使用其中一个网关时,可以省略另一组凭证。

```yaml
services:
  convertx:
    image: ghcr.io/c4illin/convertx
    environment:
      - PUBLIC_URL=https://pay.example.com
      - BILLING_ENABLED=true
      - PAYMENT_PROVIDER=live
      - WECHAT_APP_ID=wxXXXXXXXXXXXXXXXX
      - WECHAT_MCH_ID=1900000001
      - WECHAT_API_V3_KEY=xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
      - WECHAT_CERT_SERIAL=XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
      - WECHAT_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\nMII...\n-----END PRIVATE KEY-----
      - WECHAT_PLATFORM_CERT=-----BEGIN CERTIFICATE-----\nMII...\n-----END CERTIFICATE-----
      - ALIPAY_APP_ID=2021000000000000
      - ALIPAY_SELLER_ID=2088000000000000
      - ALIPAY_PRIVATE_KEY=-----BEGIN PRIVATE KEY-----\nMII...\n-----END PRIVATE KEY-----
      - ALIPAY_PUBLIC_KEY=-----BEGIN PUBLIC KEY-----\nMII...\n-----END PUBLIC KEY-----
```

## 6. 端到端联调自测清单

在切到 live 之前(或每次更换商户号/证书之后),务必用小额(1 元档)完整走一遍以下流程:

- [ ] **下单**:登录账号,进入 `/recharge`,选择 1 元档位 + 支付方式,点击后跳转到 `/recharge/pay` 成功创建订单(数据库 `payments` 表出现一条 `payment_status='pending'` 且 `order_no` 非空的记录)。
- [ ] **扫码 / 跳转**:
  - 微信:进入 `/recharge/pay-wait/:paymentId`,页面渲染出二维码,用微信扫码后能看到收银台且金额正确。
  - 支付宝:直接 302 跳转到支付宝收银台,金额、商品名(`ConvertX N credits`)正确。
- [ ] **完成支付**:在微信/支付宝侧完成 1 元支付。
- [ ] **回调验签**:观察服务日志,确认 `POST /recharge/notify/wechat` 或 `/recharge/notify/alipay` 被调用且没有出现 "Failed to parse ... payment notification" 或 401(验签失败通常意味着 `WECHAT_PLATFORM_CERT` / `ALIPAY_PUBLIC_KEY` 配错,或 `WECHAT_API_V3_KEY` 不对导致解密失败)。
- [ ] **积分到账**:回调成功后,`payments.payment_status` 变为 `completed`,对应用户的积分余额增加了该档位的 `credits`,且 `credit_ledger`(或等效流水表)出现一条来源为充值的记录,金额与积分不重复计入(重复触发同一笔回调应当是幂等的,不会重复加积分——可以用网关后台的"重新推送回调"功能测试)。
- [ ] **轮询跳转**:微信扫码支付成功后,`/recharge/pay-wait/:paymentId` 页面的轮询(`GET /recharge/status/:paymentId`)应在几秒内检测到 `status: "completed"` 并自动跳转回 `/recharge?success=1`。
- [ ] **对账补单**:人为验证兜底路径——创建一笔订单后不触发任何回调(例如断网测试环境),等待超过对账的 `QUERY_AFTER_MS`(5 分钟)后,确认后台定时任务(`reconcilePendingOrders`)主动查单并把已支付但没收到回调的订单标记为完成、发放积分;超过 `EXPIRE_AFTER_MS`(2 小时)仍未支付的订单应被标记为 `expired`。

以上任一项失败,先检查对应网关的 PEM/密钥/序列号是否正确、`PUBLIC_URL` 是否公网可达,再检查服务日志中的具体报错信息定位。
