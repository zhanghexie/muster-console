# 手机远程连接 · 自托管信令

[English](SELF-HOSTING.md) · [准备源码和密钥](#2-准备源码和密钥) · [Cloudflare 部署](#3a-部署到-cloudflare) · [自有服务器部署](#3b-部署到自己的服务器) · [填写桌面设置](#4-在电脑上填写两项) · [排查与恢复](#遇到问题或想恢复默认)

**只在同一 Wi-Fi 下使用？** 直接生成配对码，选择电脑的局域网地址。安装版跨网也会先尝试官方服务，无需填写密钥。

如果想自己管理配对入口，或两端访问官方服务不稳定，可以部署自己的信令服务。它帮手机和电脑交换连接信息，聊天和文件仍由设备加密直传。**本教程只部署信令**。如果电脑已响应，手机仍无法建立直连，服务器管理员可以再配置[可选的 TURN 中继](REGIONAL.md#配置可选的-turn-中继)。保存后，这台电脑会优先使用你的服务，不会自动切回官方服务。

## 1. 选一种部署方式

- **A · Cloudflare**。有自己的 Cloudflare 账号，两端都能访问 Workers。无需租服务器。如果手机打不开 `workers.dev`，换到同域名下的另一个 Worker 可能也无效。
- **B · 自有服务器**。已有公网服务器和域名，能管理 DNS、HTTPS 和 WebSocket。示例使用 Linux 服务器，运行 Muster 的电脑仍可用 Windows、macOS 或 Linux。
- **已有管理员部署好了？** 向可信管理员索取 HTTPS 根地址和部署密钥，直接看第 4 步。

## 2. 准备源码和密钥

在 A 的电脑或 B 的服务器上安装 [Node.js](https://nodejs.org/) 22.12 或更高版本（含 npm）。下载 [Muster 源码](https://github.com/zhanghexie/muster-console)（Code → Download ZIP）并完整解压，保留同级的 `packages/mobile-protocol` 目录。打开终端，进入能看到 `apps` 和 `scripts` 的目录。Windows 可用命令提示符。

**A** 在终端运行以下命令，安装信令项目依赖。无需构建桌面应用。

```sh
cd apps/mobile-signaling
npm ci
```

**B** 在服务器上用普通用户运行以下命令。选用一个新的专用目录，不要在桌面应用的安装目录里操作。

```sh
mkdir -m 700 ~/muster-signal
cp scripts/mobile-rendezvous.mjs ~/muster-signal/
cd ~/muster-signal
npm init -y
npm install --ignore-scripts ws@8.21.3
```

**两种方式都要做**。留在刚才的目录，运行一次以下命令。它在当前目录创建隐藏文件 `.dev.vars.production`。提示 `EEXIST` 表示文件已存在，不会覆盖。

```sh
node -e "const key=require('node:crypto').randomBytes(32).toString('hex');require('node:fs').writeFileSync('.dev.vars.production','MUSTER_MOBILE_RENDEZVOUS_KEY='+key,{flag:'wx',mode:0o600})"
```

用文本编辑器打开这个文件，**等号右边的 64 个字符**就是部署密钥。保存在密码管理器中。只有你的服务器和可信电脑需要这串密钥，手机只需扫码。不要把文件提交到 Git、放到网站目录或发到群里。

## 3A. 部署到 Cloudflare

在刚才的 `apps/mobile-signaling` 目录运行第一条命令，按浏览器提示登录并授权，再运行第二条。确认账号下没有同名的 `muster-mobile-signaling` 服务，以免更新已有部署。

```sh
npx wrangler login
npm run deploy -- --secrets-file .dev.vars.production
```

首次使用时，按提示创建 Workers 子域名。复制部署结果中的 HTTPS 地址，例如 `https://muster-mobile-signaling.your-name.workers.dev`。跳到第 4 步。以后更新时沿用同一个账号、服务名和密钥。

## 3B. 部署到自己的服务器

将自己的子域名（例如 `signals.example.com`）的 DNS A 记录指向服务器公网 IPv4。在云安全组和服务器防火墙允许 TCP 80、443。只在 IPv6 可用时添加 AAAA 记录。**不要开放 7951，也不要把桌面的 7950 网页端口映射到公网。**

在刚才的 `~/muster-signal` 目录启动服务。

```sh
node --env-file=.dev.vars.production mobile-rendezvous.mjs
```

看到 `Listening on 127.0.0.1:7951` 后保持终端运行。在同一服务器另开终端，按 [Caddy 安装说明](https://caddyserver.com/docs/install) 安装带系统服务的 Caddy。已有 HTTPS 反向代理的用户可直接把这个域名转到 `127.0.0.1:7951`，保留路径、WebSocket 升级、`Authorization` 和 `X-Muster-Host-Id` 请求头。

使用 Caddy 时，将下面的站点块加入 `/etc/caddy/Caddyfile`，把示例域名换成自己的，保留已有站点。

```caddyfile
signals.example.com {
    reverse_proxy 127.0.0.1:7951
}
```

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

你的地址就是 `https://signals.example.com`（换成自己的域名）。[Caddy 会自动申请证书](https://caddyserver.com/docs/quick-starts/reverse-proxy)。测试通过后，用进程管理器常驻运行 Node，否则关掉终端后将无法重新连接。使用 systemd 的服务器可按文末步骤设置。

## 4. 在电脑上填写两项

先用手机浏览器打开你的 HTTPS 地址加 `/mobile/v1/connect`。看到 `{"error":"method"}`（HTTP 405）是预期结果，说明浏览器到达了只接受 POST 的入口。只打开根地址可能看到 404。此时还没验证密钥或直连。

在桌面 **设置 → 远程访问 → Muster 手机 App** 展开 **自托管信令**。已经配置过时，表单直接显示在「公网信令」下。

1. **公网信令地址**填 HTTPS 根地址，例如 `https://signals.example.com`，去掉刚才测试用的 `/mobile/v1/connect`。
2. **部署密钥**只贴第 2 步等号右边的值。不要填网页访问 Token、配对链接或 Cloudflare API 令牌。
3. 点击 **保存公网配置**。等到 **公网信令已连接**，这才表示桌面已注册。保存会使之前生成的配对码失效。

## 5. 验证手机真的能跨网连接

保持电脑联网、唤醒且 Muster 正在运行。手机关掉 Wi-Fi，用蜂窝数据，测试时关闭 VPN。电脑不要连接这部手机的热点。

- **新手机**。电脑选择你的 HTTPS 地址（只有一个可用地址时自动选择），点击「生成配对码」。手机打开「工作区 → 添加设备」，两分钟内扫码，电脑确认「允许配对」。如果提示仅限局域网，等公网信令连好再生成。
- **已配对手机**。建议改配置时先让手机通过原连接或同一局域网连上电脑，手机会收到新地址。旧地址已经失效时，先回同一局域网重连，仍连不上再生成新码配对。

打开一个会话，发一条新消息，确认电脑收到、手机能看到新回复。再关闭并重新打开手机 App 验证重连。仅看到旧消息可能是离线缓存。

## 遇到问题或想恢复默认

- **手机浏览器打不开测试地址**。核对域名解析、证书、443 端口和两端网络。502 时先检查 Node 进程和代理目标。不要忽略证书错误。
- **保存了，仍显示公网信令不可达**。核对部署密钥和实际部署地址，检查代理是否允许 `/mobile/v1/host` 的 WebSocket 升级。桌面由启动环境管理时，检查 `MUSTER_MOBILE_RENDEZVOUS_URL` 和 `MUSTER_MOBILE_RENDEZVOUS_KEY`，移除这两项并重启后才能在界面编辑。
- **无法保存密钥**。Windows 请使用原登录账户，macOS 解锁钥匙串，Linux 启用并解锁 Secret Service 或 KWallet。
- **电脑已响应，但无法建立直连**。换一个 Wi-Fi 或蜂窝网络测试，或回到同一局域网。自托管只替换信令，首次 HTTPS 配对仍使用默认的 Cloudflare STUN 服务探测公网地址。
- **恢复默认**。让手机保持在线，点「移除公网配置」。桌面安装版恢复官方服务，配对授权保留。确认手机重连成功后再停掉旧服务。密钥泄露时请在服务端和全部可信电脑上更换密钥。

## 可选 · 让方式 B 在重启后继续运行

在服务器上用同一普通用户执行 `whoami`、`pwd` 和 `command -v node`，分别记下用户名、项目目录和 Node 绝对路径。按 Ctrl+C 停止之前的前台测试进程。用 `sudoedit /etc/systemd/system/muster-signal.service` 创建文件，将示例中的用户名和路径替换为刚才的结果。

```ini
[Unit]
Description=Muster mobile signaling
After=network.target

[Service]
User=alice
WorkingDirectory=/home/alice/muster-signal
ExecStart=/usr/bin/node --env-file=.dev.vars.production mobile-rendezvous.mjs
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now muster-signal
sudo systemctl status muster-signal
```

确认显示 `active (running)`，再重复第 4、5 步的检查。失败时用 `sudo journalctl -u muster-signal -n 30` 查看原因。
