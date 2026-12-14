# Muster 手机公网信令

Cloudflare Worker 路由手机的 HTTPS 协商请求和桌面的 WSS 注册。每个桌面宿主有独立的 Durable Object。宿主空闲时，WebSocket 可休眠并保留注册状态。信令服务仅接触有界的 WebRTC SDP、候选地址和配对证明。会话、审批和文件由手机与桌面之间的加密 DataChannel 传输。

首次部署请先读[自托管部署与排查](SELF-HOSTING.zh-CN.md)（[English](SELF-HOSTING.md)），任选 Cloudflare 或自有服务器。维护官方服务请参阅[国内节点与可选 TURN 中继](REGIONAL.md)及下方「官方部署」。

## 本地验证

在仓库中进入 `apps/mobile-signaling`，使用 Node 22.12 或更高版本。

```sh
npm ci
npm run check
npm test
npm run build
```

测试用本地 Workerd 验证 HTTPS 路径对应的 HTTP 请求、真正的 WebSocket 升级、设备隔离、注册替换、限额与休眠恢复。构建只执行 Wrangler 的 dry run。

要手动运行本地服务，将 `MUSTER_MOBILE_RENDEZVOUS_KEY` 写到此目录下的 `.dev.vars`，然后运行 `npm run dev`。桌面使用同一个密钥，信令 origin 填 Wrangler 显示的环回 HTTP 地址。密钥长度为 32 至 128 个 Base64URL 或十六进制字符。可以用 `openssl rand -hex 32` 生成。

## 官方部署

安装版默认使用 `https://muster-mobile-signaling.1479406235.workers.dev`。现有官方 Worker 在原账户和 Durable Object 命名空间部署，保留旧版本使用的服务端密钥：

```sh
npm run deploy -- --keep-vars --var MUSTER_MOBILE_HOSTED:1
```

官方桌面用 `MusterHost` 注册模式向原有 WSS 地址提交私有设备凭据。Worker 在入口按来源地址限制注册频率，并把凭据摘要交给对应宿主对象，首次注册绑定摘要，后续同凭据可恢复连接。共享部署密钥继续用于已有受管桌面和自托管配置。手机端继续使用现有二维码及已配对设备协议。部署后可从仓库根用 `MUSTER_TEST_OFFICIAL_PUBLIC_RENDEZVOUS=1 npm run test:e2e -- test/e2e/native-mobile-access.spec.ts --grep 'official mobile pairing'` 验证无需共享密钥的完整链路。附加 `MUSTER_TEST_OFFICIAL_PACKAGED_EXECUTABLE` 指向打包后的桌面可执行文件时，测试使用安装版默认入口及隔离用户配置。

## 自托管部署

仓库中的 Wrangler 配置声明 SQLite Durable Object 及初始迁移。将 `MUSTER_MOBILE_RENDEZVOUS_KEY=你的部署密钥` 写入此目录下被 Git 忽略的 `.dev.vars.production`，用自己的 Cloudflare 账户登录 Wrangler，再随代码一起上传密钥。桌面使用部署得到的 HTTPS origin，手机沿用 `POST /mobile/v1/connect`。

```sh
npx wrangler login
npm run deploy -- --secrets-file .dev.vars.production
```

在桌面「设置 → 远程访问 → Muster 手机 App → 自托管信令」输入这个 HTTPS 根地址和同一个部署密钥。部署托管的桌面也可以使用成对的 `MUSTER_MOBILE_RENDEZVOUS_URL`、`MUSTER_MOBILE_RENDEZVOUS_KEY` 启动环境。桌面通过 `GET /mobile/v1/host` 升级，附带 Bearer 凭据及 `X-Muster-Host-Id`。自托管短码只带一条信令地址，首次 HTTPS 配对使用默认公网 STUN。认证后，支持地址同步的手机在线时通过加密通道接收完整地址列表和所选 STUN。可用 Cloudflare 公共 STUN `stun:stun.cloudflare.com:3478`，也可以用 `MUSTER_MOBILE_STUN_URLS` 指向自己的 STUN。

本机开发可以把这两个变量写入工作树根目录的 `.env.muster-mobile.local`，然后在该目录运行 `npm run dev` 或 `npm run dev:no-sandbox`。桌面设置显示「公网信令已连接」后，再生成配对码。

公网只发布信令服务的 HTTPS/WSS 入口。桌面主动发出 WSS 连接，桌面网页网关留在本地网络。

部署密钥在自建服务和该服务的桌面宿主间共享。手机配对密钥独立保存，握手证明由两端校验。Worker 不保存 SDP、配对凭据或会话内容。需要向互不信任的用户分发宿主注册权限时，应使用各自的 Worker 与密钥。

## 桌面端联调

安装本目录依赖后，在仓库根将 `MUSTER_TEST_CLOUDFLARE` 设为 `1`，再运行：

```sh
npm run test:e2e -- test/e2e/native-mobile-access.spec.ts --grep "Cloudflare rendezvous"
```

此用例启动本地 Workerd 和两个隔离的桌面宿主，模拟两部手机分别配对同两台电脑。四条直连都建立后关闭信令，再逐条读取会话快照。macOS 和 Linux 可在命令前加 `MUSTER_TEST_CLOUDFLARE=1`。PowerShell 使用 `$env:MUSTER_TEST_CLOUDFLARE = '1'`。

已有 HTTPS 信令部署时，可以从仓库根用本机开发配置核对实际入口。将 `MUSTER_TEST_PUBLIC_RENDEZVOUS` 设为 `1` 后运行以下命令。用例使用隔离桌面和一次性测试授权，验证真实 WSS 注册、经 HTTPS 完成配对、直连读取快照和收到可验证的撤销。部署配置留在现有环境。

```sh
node --env-file=.env.muster-mobile.local scripts/test-e2e.mjs test/e2e/native-mobile-access.spec.ts --grep "configured HTTPS rendezvous"
```

模拟客户端与隔离桌面运行在同一台测试机。运营商网络上的直连仍使用 [Android 真机验收记录](../mobile/README.md#android-真机验收记录)。
