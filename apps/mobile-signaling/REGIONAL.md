# 国内节点与可选 TURN 中继

本文供服务维护者使用。个人搭建单个信令入口可以直接按[自托管教程](SELF-HOSTING.zh-CN.md)操作。双节点和中继可以分别启用。**仓库默认关闭国内入口，默认不发放 TURN 凭据。**

| 手机上的现象 | 优先检查 | 验证方法 |
|---|---|---|
| 同一 Wi-Fi 可用，换到蜂窝网络后公网入口无响应 | DNS、TLS、HTTPS 可达性 | 关闭 VPN 后分别打开两个节点的 `/mobile/v1/connect`。手机浏览器 GET 返回 405 属于预期 |
| 入口能打开，配对提示暂时联系不到电脑 | 桌面 WSS 注册、代理超时 | 核对同一节点的注册是否在线。两个节点没有转发，至少一个需对双方可达 |
| 电脑有签名应答，但直连握手失败 | STUN、网络限制、TURN 授权 | 在手机设备详情查看是否发现公网映射、是否进入中继握手。发现映射仍可能直连失败 |
| 中继可用但发送图片慢 | 中继带宽、配额 | 检查出口带宽和活动分配数。单台小带宽主机只适合小规模试用 |
| 首次中继正常，切换网络后很快出现 486 | 中继地址分配配额、未释放的 UDP 分配 | 连续执行多轮配对，记录每次分配数、客户端请求的租期和服务器实际返回的租期 |
| UDP 和 TCP 正常，TLS 报 701 | 证书链、SNI 分流、连接超时 | 分别用正确 SNI 和无 SNI 的客户端发送 STUN Binding 请求。701 是通用错误，需结合握手结果判断 |

## 先部署信令

1. 保留现有 [Cloudflare Worker](README.md#官方部署)。先更新两侧信令程序，再升级手机和桌面。旧信令可能丢弃包含 relay 候选的 SDP。
2. 在国内节点安装 Node 和 [Node 信令脚本](../../scripts/mobile-rendezvous.mjs) 的依赖，见[自托管教程](SELF-HOSTING.zh-CN.md)。使用单独的服务账号和持久化目录。官方节点的环境文件只保留下面三项，**不要同时设置** `MUSTER_MOBILE_RENDEZVOUS_KEY`。单机自托管仍使用原来的共享密钥，省略 `MUSTER_MOBILE_HOSTED_DIR`。

   ```dotenv
   MUSTER_MOBILE_RENDEZVOUS_HOST=127.0.0.1
   MUSTER_MOBILE_RENDEZVOUS_PORT=7951
   MUSTER_MOBILE_HOSTED_DIR=/var/lib/muster-signaling/hosts
   ```

3. 若使用 systemd 的 `DynamicUser=yes`，给单元设置 `StateDirectory=muster-signaling` 和 `StateDirectoryMode=0700`。先在本机验证 `curl -i http://127.0.0.1:7951/mobile/v1/connect` 返回 405。新注册会在上述目录创建以 32 位小写十六进制主机 ID 命名的文件，内容仅为注册凭据摘要。重启时保留目录，丢失摘要会丢失首次注册的身份绑定。
4. 域名归属、备案和接入手续确认完成后，再将 `signal.musterconsole.cn` 的 HTTPS 和 WSS 反代到上述回环地址。只转发 `/mobile/v1/connect` 和 `/mobile/v1/host`，保留升级、Authorization 和 X-Muster-Host-Id 请求头。外部不开放 7950、7951。代理按来源限制新建连接，禁用请求体和凭据日志。当前单进程最多同时注册 32 台电脑，每分钟至多新增 32 个绑定，累计上限 4096。
5. 准备 `turn.musterconsole.cn:3478` 的 STUN 服务。双节点默认同时使用它和 Cloudflare STUN。未部署 TURN 鉴权时，先验证 STUN 能返回映射候选，确保没有启用匿名转发。

## 配置可选的 TURN 中继

中继转发加密的 WebRTC 数据，产生服务器流量。先限制分配数、速率和带宽，再给少量已核对的主机开通。未获授权的主机可以照常直连。信令 Worker 不签发中继凭据，桌面必须先从 Node 注册取得授权。

1. 在 [coturn](https://github.com/coturn/coturn/blob/master/README.turnserver) 配置域名、证书、`use-auth-secret` 和 `static-auth-secret`。用密码管理器生成独立的 64 位随机十六进制密钥。不要使用信令注册密钥。限制可访问的对端，拒绝回环、内网、链路本地、云元数据和组播地址，兼顾 IPv4 和 IPv6。设置用户和全局配额，按实际网卡与公网 NAT 配置映射。
2. 将 `turn.musterconsole.cn` 直接解析到服务器。提供 UDP/TCP 3478 和 TLS/TCP 443，并让服务器的 UDP 中继端口范围与 coturn 的 min-port、max-port 一致。普通 HTTP 反代无法转发 TURN。如果与信令共用同一 IP 的 TCP 443，用四层代理按 TLS SNI 将信令和 TURN 分流到不同的本地监听端口，或使用独立 IP。分别验证两个证书和续期路径。
3. 在可信电脑本地核对主机 ID。官方注册模式中可对照受保护的注册目录和桌面配对信息。若需要从本机配对码核对，取 `pairingId` 的 Base64URL 解码结果前 16 字节，转为小写十六进制。不要把整个配对码交给管理员或在线解码器。共享密钥模式下，所有持有部署密钥的电脑都必须可信。
4. 将下列三项一起加入 Node 服务的私有环境文件。替换尖括号占位符，文件仅允许服务管理员读取。多个主机 ID 用逗号分隔。自托管请替换为自己的 TURN 域名。

   ```dotenv
   MUSTER_MOBILE_TURN_SECRET=<与coturn一致的独立密钥>
   MUSTER_MOBILE_TURN_HOST_IDS=<已核对的主机ID>
   MUSTER_MOBILE_TURN_URLS=turn:turn.musterconsole.cn:3478?transport=udp,turn:turn.musterconsole.cn:3478?transport=tcp,turns:turn.musterconsole.cn:443?transport=tcp
   ```

5. 重启 Node。已授权的桌面在注册时收到一小时有效的临时凭据，保持注册时每 20 分钟更新。它只向能证明持有配对密钥的手机提供加密凭据。设备只在直连失败后尝试中继。移除主机 ID 并重启会停止续发，已发的临时凭据仍可用至过期。全部停用时同时移除三项。

## 灰度验证与回退

- 共用 TCP 443 时，部分 TURN 客户端不会发送 SNI。需要兼容时，只把无 SNI 的 TLS ClientHello 转发给需要鉴权的 TURN 服务。显式指定了未知域名的请求仍应拒绝。客户端必须校验证书链和 TURN 主机名，测试时不要关闭验证。
- 单次中继协商可能同时申请多个地址。桌面和手机还会在切换网络时重新协商。用同一设备依次强制 UDP、TCP、TLS 中继，确认每次都能收到真实业务数据。再让一条连接保持超过一个分配租期，检查续租，以及断网后未主动释放的分配是否会回收。缩短分配租期时要独立验证这些行为，临时凭据的有效期由信令端单独控制。
- 开放入口前，先在服务器回环地址上用正式域名作为 TLS SNI 验证分流。让测试桌面保持注册，再发一次缺少认证的 WebSocket 升级请求。应返回 401，信令进程的 PID 不变，原桌面还能完成一次协商。仅检查进程存活可能漏掉服务崩溃后自动重启的问题。
- 在无外网路由的隔离测试网络里验证 TURN。使用临时凭据分配地址，分别检查私网对端被拒、测试网段对端获准、随机数据双向收发和分配释放。只看到 STUN 映射或分配成功，仍可能无法转发。不要为测试放开实际节点对回环和内网的限制。
- 在 coturn 4.19.2 上实测，覆盖整个 IPv6 地址空间的 `denied-peer-ip` 规则会误拒 IPv4 对端。仅提供 IPv4 时，显式设置 IPv4 的 `listening-ip` 和 `relay-ip`，用 systemd 的 `RestrictAddressFamilies=AF_INET AF_UNIX` 限制套接字，保留 IPv4 禁止网段。确认 IPv6 分配被拒。启用双栈前需要分别验证两种地址族的转发和内网限制。
- 只在运营者的测试安装上设置桌面启动环境 `MUSTER_MOBILE_CN_ENABLED=1`。源码运行还需按[开发说明](../../docs/features/muster-mobile-app.md)配置官方模式。授权存量手机先通过可用入口连接一次，收到新地址后再离开局域网。新配对选「自动选择配对地址」。仅支持 v2 的手机可手动选定一条地址。
- 断开 VPN，分别在同一 Wi-Fi、独立蜂窝网络、海外网络验证。逐个阻断测试环境的信令节点，确认另一个节点可以完成配对、消息收发、断开重连及撤销。两个入口都不可达时应明确报错。设备详情显示的入口用于协商，实际数据通道另标「直连」或「加密中继」。
- 用隔离测试网络限制直连，验证授权手机能走中继、未授权手机不会取得凭据。分别测试仅允许 UDP、TCP 和 TLS 的 TURN 路径。在网络切换或恢复后确认新一轮优先尝试直连。验证桌面只出现一次确认，消息不重复发送。
- 验收通过后，构建桌面端时设置 `MUSTER_MOBILE_CN_ENABLED=1`，即可让该构建默认启用。启动时显式设为 `0` 可临时回退，自托管始终优先。回退时保留旧入口，先让已配对手机接收更新。iOS 新网络监听需要重新构建原生 App。

### 本地回归

在仓库根目录运行 `node --test --test-concurrency=2 test/mobile-rendezvous.mjs test/mobile-rendezvous-settings.mjs`。可选的真实中继测试只接受本机服务。使用隔离的 TURN 测试实例，绑定 127.0.0.1，启用 REST 鉴权，测试密钥为 50 个小写 s，仅限回环测试。分别设置 `MUSTER_TEST_TURN_URL` 为本机 UDP、TCP、TLS 地址后运行下列用例。临时 TLS 证书需包含目标地址，并通过 `NODE_EXTRA_CA_CERTS` 指定测试 CA。

```sh
node --test --test-name-pattern='real relay-only' test/mobile-rendezvous.mjs
```

确认输出中存在通过的用例。未设置地址时该用例不会注册。本机通过不代表运营商跨网可达。
