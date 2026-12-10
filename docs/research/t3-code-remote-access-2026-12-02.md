# T3 Code 远程控制与 Muster 多设备方案

对照版本为 T3 Code [`37f7e4dae`](https://github.com/pingdotgg/t3code/tree/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98) 和 Muster Console `f96e8163`。

**采用 iOS / Android 跨平台 App。** 现有 Windows、macOS、Linux Electron 继续承载 Agent 和工作区。调研覆盖原生界面、主机目录、独立配对与撤销、跨网连接和锁屏通知。公网接入优先验证设备直连，由自建服务协助设备配对和建连。实际交付的范围、实现和验证记录见 [Muster 手机 App](../features/muster-mobile-app.md)。

## T3 Code 如何实现

- **每个服务实例有独立的环境身份。** 主机运行 Agent、保存线程和文件，并维护跨重启和地址变更的 `environmentId`。Web、桌面和 React Native / Expo 手机端共用 `client-runtime`。连接、路由、线程缓存与发件队列按环境隔离，手机可保存、启停和切换多个环境，断线时可查看缓存。前台恢复或换网时，每个环境的连接监督器独立探测和重连。线程订阅可从已应用的游标续接，写操作由各自的发送逻辑处理重试。 [远程架构](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/internals/05_remote.md) · [连接运行时](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/internals/09_connection-runtime.md) · [手机环境目录](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/apps/mobile/src/state/use-remote-environment-registry.ts) · [手机依赖](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/apps/mobile/package.json)
- **一个环境可以有多条到达路线。** 局域网一次性配对、Tailscale HTTPS 和 T3 Connect 可接入同一个环境，客户端在发送凭据前检查预期环境身份，按网络状况和路线优先级切换。T3 Connect 管账号、主机关联、授权兑换和 Cloudflare 隧道分配。日常 HTTP/WS 访问主机的隧道域名，Relay Worker 负责控制面，主机 Agent 仍在本机执行。自建可参考 `infra/relay`，还需部署身份、隧道与推送服务。桌面侧另有 SSH 接入。 [远程访问](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/user/remote-access.md) · [T3 Connect 架构](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/internals/06_t3-connect.md) · [部署手册](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/operations/02_connect-setup.md)
- **主机发放并撤销客户端会话。** 一次性配对凭证兑换带 scope 的主机会话。适用的客户端凭据可绑定设备证明密钥，WS 使用短期票据，RPC 再校验各自权限。托管接入可开启新设备审批，也可以撤销指定设备。 [鉴权架构](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/internals/04_environment-auth.md) · [RPC 权限](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/apps/server/src/auth/RpcAuthorization.ts)
- **后台通知另走一条链。** 主机开启活动发布后，把完成、失败、审批与提问状态送到 T3 Connect，服务端再通过 APNs/FCM 投递，点击进入对应环境和线程。仅配对 LAN/Tailscale 时仍能远控，后台投递依赖 Connect。原生端另有 iOS Live Activities、小组件与 Android 持续活动。主机关闭前端后继续在线由独立后台服务提供，主机需保持唤醒并可达。 [手机通知](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/user/mobile-notifications.md) · [APNs/FCM 发布实现](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/infra/relay/src/agentActivity/AgentActivityPublisher.ts) · [后台服务](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/user/background-service.md)

同一手机控制多台机器只需要分别接入各环境。T3 Code 另有主机间委派与空闲线程迁移，以及远程终端、预览和 PR 工作流。这些是独立的产品能力。 [Linked environments](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/user/remote-access.md#link-another-environment)

## Muster 差距

| 能力 | Muster 当前实现 | 首版差距 |
|---|---|---|
| 单机操作 | 手机 Web 已有工作区和会话导航、GUI 消息和排队、审批、「需要你」、文件与轮次 Diff | 复用宿主业务和交互规则，另建原生 App 界面 |
| 多机切换 | 每台机器提供自己的扫码地址。每个页面的 `window.api` 绑定一个 `GatewaySocket`，导航从工作区开始，深链只有 `sessionId` | 保存带稳定身份的主机目录。设备名称、连接、缓存、草稿、深链和待办都带主机归属。旧主机的迟到事件不能影响新主机 |
| 手机授权 | 单台网关共用一个长期 token，另有部分 Web IPC 限制。轮换网关 token 会撤销全部旧连接。Channel 已有独立的六位码、授权代际和撤销 | 手机入口发短期一次性码、按设备和主机发放可撤销授权。会话读取、回复、中止、审批与 Diff 用明确服务端权限校验。Channel 的授权模式可参考 |
| 跨网到达 | 每个 Electron 实例提供 HTTP/WS 网关，由用户提供可达网络或隧道。`webAccess/relay.ts` 转播本机渲染事件 | 公网直连需要配对信令、ICE 穿透和失败诊断。原生 App 需分别验证 iOS 和 Android 局域网访问权限及换网恢复 |
| 弱网与状态 | 有心跳、退避、地址回退、部分 send 暂存与历史对账。`clientMode`/lease 已有纯函数契约 | 重连先恢复选中目标的快照；发送和审批要能根据请求 ID 对账。聚合状态需明确新鲜度。现有手机导航会调用全局工作区和会话选择，远程浏览应逐步用客户端自己的选择状态 |
| 锁屏与主机在线 | `NotifyBus` 已有通知判定，WS 发送前台提示。`pushSubscription` 为预留字段。网关由 Electron 宿主生命周期持有 | 增加设备推送订阅、投递和 `hostId/workspaceId/sessionId` 深链。若需要退出桌面后仍可远控，再做宿主后台生命周期 |

[网页网关](../features/web-access.md) · [手机界面](../features/mobile-surface.md) · [连接契约](../features/client-mode-lease.md) · [Channel 授权](../features/multi-channel-messaging.md) · [通知决策](../features/notification-system.md)

## 公网直连验证

桌面宿主与手机 App 都主动连 WSS 信令服务交换 SDP、ICE 候选等建连信息。STUN 协助发现公网映射，ICE 尝试直连，可利用两端可达的 IPv6。连接建立后，消息、审批和文件由设备之间的 WebRTC DataChannel 加密传输。双方只配置 STUN，验收时用 `getStats()` 核对选中的本地和远端候选均无 `relay`。网络切换后重新探测，必要时通过信令重建连接。某些 NAT 组合或封锁 UDP 的网络会连不上，界面要明确显示直连失败。T3 Connect 的 Cloudflare 隧道仍承载业务流量。 [ICE](https://www.rfc-editor.org/rfc/rfc8445.html) · [DataChannel](https://www.rfc-editor.org/rfc/rfc8831.html) · [连接统计](https://www.w3.org/TR/webrtc-stats/) · [T3 Connect](https://github.com/pingdotgg/t3code/blob/37f7e4dae957a12929cd8b2b08cd3f54f0cdae98/docs/internals/06_t3-connect.md)

原生手机入口由独立传输适配器承载会话列表、读取、回复和审批。扫码绑定主机身份，授权按手机撤销，将配对密钥验证与本次 DTLS 连接绑定，宿主逐项校验权限。现有网关的共享 token 保留在可信局域网入口。现有 `/media/*` 由宿主 HTTP 服务，公网直连文件使用显式点对点传输。 [WebRTC 对端验证](https://www.rfc-editor.org/rfc/rfc8827.html) · [Muster 网关](../features/web-access.md)

### 原生传输候选

- **WebRTC DataChannel** 优先验证。iOS / Android 可评估 React Native 与 `react-native-webrtc`，采用 Expo 时要用包含原生模块的开发构建。Windows、macOS 和 Linux 宿主可先用 Electron 的 Chromium WebRTC。手机框架与传输适配器保持独立，双方共享版本化消息契约。 [React Native WebRTC 平台支持](https://github.com/react-native-webrtc/react-native-webrtc#supported-platforms) · [Expo 兼容版本](https://github.com/expo/config-plugins/blob/main/packages/react-native-webrtc/README.md)
- **原生 QUIC / Iroh** 可在文件吞吐或连接迁移成为主要指标时评估。原生客户端可直接使用 UDP，但 QUIC 仍需要可用初始路径。Iroh 常规建连会借助中继并可能转发业务数据，必须验证纯直连策略及穿透覆盖后才符合本方案。 [QUIC 连接迁移](https://www.rfc-editor.org/rfc/rfc9000.html#section-9) · [Iroh 建连流程](https://www.iroh.computer/blog/iroh-on-QUIC-multipath)
- **SSH** 适合已有 SSH 地址的 VPS 或开发机接入，支持远端启动与端口转发。需要从蜂窝网访问 NAT 后面的电脑时，SSH 仍依赖已有可达路径。 [OpenSSH](https://man.openbsd.org/ssh.1)

## 首版怎么切

1. **一台手机配两台 Muster。** 用原生 App 验证扫码添加设备、查看在线状态、切换设备和回复审批。设备 ID 由宿主生成，在地址变化后保持稳定。会话、草稿和回复目标按主机区分，手机查看会话使用客户端选择状态。
2. **验证跨网与易错场景。** 先用蜂窝网连家里电脑，核对确实直连，再测换网重连、手机回到前台、同名工作区、A 离线时 B 可用、撤销一个手机授权，以及审批回执断线。写操作支持明确回执和去重，连接恢复后按请求 ID 对账。
3. **聚合「需要你」并实测原生通知。** 汇总可先从各主机拉取小快照，聊天详情按需订阅。锁屏考虑 APNs 和目标 Android 渠道，投递必要的事件与定位信息，点开 App 后重连并直连拉取正文。iOS 应用挂起和 Android 低功耗状态下按断线恢复设计。用 iOS 与目标 Android 真机测试授权、锁屏到达和点开直达。 [iOS 后台执行](https://developer.apple.com/documentation/xcode/configuring-background-execution-modes) · [Android 低功耗网络行为](https://developer.android.com/training/monitoring-device-state/doze-standby)

## 核验范围

T3 Code 结论来自上述固定提交的源码和官方手册。仓库外的 `t3code-research` 已检出该提交的完整源码，共 33,917 个跟踪条目，Git 对象已校验。`t3code` 保留最初用于对照的 43 个文件。T3 Code 手机 App、T3 Connect 线上账号、实机推送与路线切换待实测。调研阶段，Muster 在 macOS 用隔离 Electron、Chromium 的 iPhone 视口和模拟模型通过 `mobile-gui-send.spec.ts`，验证手机用户消息和自动队列。`ws-protocol.mjs` 的 77 项断言、`web-stability.mjs` 的 18 项断言及 `client-mode.mjs` 通过。原生 App 的后续验证另见 [Muster 手机 App](../features/muster-mobile-app.md#验证)。
