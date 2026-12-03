# Muster 手机 App

Muster 手机 App 使用 iOS 和 Android 原生界面，与 Windows、macOS、Linux 上运行的 Muster Console 配对。桌面管理工作区、执行 Agent 并保存会话。手机可以同时连接多台电脑。

## 手机上的三个入口

- **最近对话**按最近活动整理跨设备的调度对话。每行显示工作区图标和所属电脑，点开后接续同一个调度会话。内嵌图片在摘要中显示替代文本或「图片」。
- **联系人**按设备显示所有调度 Agent，头像使用对应电脑上保存的[工作区图标](workspace-icons.md)。内置图标由 App 自带，自定义图片从同一台电脑取缩略图。这里可以添加设备、扫码、粘贴配对链接、查看连接状态、重试和移除。直接打开配对链接会预填，用户点「连接设备」后开始配对。同名设备显示各自的短编号，方便在会话列表和详情中区分来源。
- **全局看板**按桌面同源状态聚合工作会话，并补充有活动的调度对话。全部、需要你、工作中、空闲、完成、异常和归档可以定向查看。

三个主页直接显示当前页标题，顶部无需额外的应用标识栏。会话页显示电脑和工作区，支持历史分页、回复、一次性审批和结构化问题。已载入的会话在断线期间可读，草稿和请求回执按电脑与会话隔离。调度或 GUI 会话忙碌时保留草稿，终端会话的回复经现有邮箱排队。

App 跟随系统的浅色或深色外观，两种模式的界面都使用黑白灰。选中、在线、待处理和异常由图标、文字与明暗层级区分。工作区图标和会话图片按原色显示。

调度与支持的 GUI 会话在同一个输入框内显示当前模型、附件和发送。用「+」展开相机、系统相册和系统文件选择器。发送前可在输入框内查看、移除附件，也可以只发送附件。附件随草稿按电脑和会话保留，发送失败可重试。相册通过系统选择器访问用户选中的照片。模型可从电脑的目录选择或跟随默认，只写入当前工作区的调度会话或指定 Worker。电脑按现有模型能力处理图片与文档。终端会话维持文本输入。

### 会话内容

调度和 GUI Worker 沿用宿主的消息顺序。手机原生渲染 Markdown、GFM 表格、Mermaid 和数学公式，宽表格和图表可以横向滚动。思考、工具调用、计划和文件改动可以展开查看，审批和 Ask Question 在原消息位置处理，已经处理的卡片显示状态及可用的答复记录。桌面生成的可执行 HTML 交互界面仍在桌面打开。

消息图片和终端截图按目标会话和消息授权读取。App 会把宿主允许读取的图片写到自己的有界缓存，点图即可放大。当前已显示的图片在断线后仍可查看。Markdown 中的 HTTPS 图片由用户点按后在手机上加载。超出大小、格式或授权范围的图片会显示状态。非图片附件显示文件名。

底部页签、看板筛选、会话、配对、设备详情、附件面板和模型菜单使用[原生转场](animation-system.md#原生手机-app)。系统启用「减少动态效果」时直接切换。Android 会话按当前可见的系统键盘调整输入区，键盘收起后立即恢复底部位置。iOS 会话将顶部安全区偏移传给原生键盘避让容器，使输入框和发送键保持可点按。

## 本地使用

1. 启动包含此功能的 Muster Console。开发验证可在项目目录运行 npm run dev，默认使用开发沙箱。
2. 在桌面打开「设置 → 远程访问 → Muster 手机 App」，选择「生成配对码」。配对码十分钟有效，成功使用一次后即时作废。
3. 手机到「联系人 → 添加设备」，连到同一局域网后扫码或粘贴链接。开发时也可以在模拟器中打开链接，然后点「连接设备」。
4. 到第二台电脑重复配对。旧地址因换网无法到达时，从对应电脑重新生成邀请。撤销授权在桌面上的「Muster 手机 App」办理。

iOS 要允许相机和局域网访问。Android 要允许相机访问，目标 SDK 36 使用系统 Internet 能力访问本地信令。安装和构建见[手机工程说明](../../apps/mobile/README.md)。

## 宿主和通信

| 入口 | 职责 |
|---|---|
| [App.tsx](../../apps/mobile/App.tsx)、[原生界面](../../apps/mobile/src/ui/MobileRoot.tsx) | 前后台和打开链接，三个入口与原生详情页 |
| [连接管理](../../apps/mobile/src/controller.ts)、[传输](../../apps/mobile/src/connection.ts)、[附件](../../apps/mobile/src/attachments.ts)、[图片缓存](../../apps/mobile/src/receivedImages.ts)、[凭据](../../apps/mobile/src/credentials.ts) | 按设备维护连接、缓存与重连；SecureStore 保存配对密钥；媒体分块与写操作对账 |
| [共享契约](../../packages/mobile-protocol/index.ts)、[帧校验](../../packages/mobile-protocol/wire.ts) | 区分调度与 Worker 目标、请求结果、配对版本、大小上限与分帧 |
| [桌面入口](../../src/renderer/src/components/settings/MobileRemoteSettings.tsx)、[宿主服务](../../src/main/mobileRemote/service.ts) | 一次性二维码、手机授权列表、撤销、直连资料认证和受限 RPC |
| [业务操作](../../src/main/mobileRemote/operations.ts)、[消息投影](../../src/main/mobileRemote/transcript.ts)、[工作区图标](../../src/main/mobileRemote/workspaceAvatars.ts)、[附件暂存](../../src/main/mobileRemote/uploads.ts) | 从工作区、调度与会话域读取结构化内容及受限媒体，提交显式目标的回复、模型变更、附件、审批和问题处理 |
| [Cloudflare 信令](../../apps/mobile-signaling/README.md)、[自托管 Node 信令](../../scripts/mobile-rendezvous.mjs)、[桌面信令客户端](../../src/main/mobileRemote/rendezvousClient.ts) | 可选的异网协商，注册主机、转发有界的 SDP 请求与响应 |

工作区图标依赖当前配对宿主返回的元数据。开发时用 `npm run dev -- --watch` 可让 Electron 在主进程模块变更时重新加载。重启同一用户配置下的宿主后，手机会沿用已保存的配对。

手机和宿主先交换配对密钥证明。连接元数据绑定主机 ID、设备、一次性 nonce 和 SDP 指纹，服务端校验后才分配连接。宿主确认加密的 WebRTC DataChannel 建立后生成独立的长期授权、使原配对码失效，并只通过该通道把新凭据交给手机。会话数据也通过该通道有序传输。每台手机可单独撤销，旧网页访问 token 无法管理这些授权。独立的设置 IPC 仅桌面主 Frame 可以调用。

手机按电脑和调度/Worker 类型建立会话身份，宿主逐项校验目标归属。发送给请求加上配对身份作用域，重复请求复用已有回执，连接中断时 UI 保留草稿并提示核查宿主结果。宿主复用现有全局看板可见性、审批归属和实际调度状态。大型审批或提问提示回桌面处理。

附件字节在同一加密 DataChannel 上按 192 KiB 分块上传。宿主只接收字节，把暂存文件绑定到当前手机连接与目标会话，收齐后随消息交给现有[多模态处理](multimodal-input.md)。默认每条最多 8 个文件、单文件 16 MiB、合计 32 MiB，并受宿主配置限制。断线和超时会清理未提交的暂存，已接收的消息走会话原有存储。

下载也用 192 KiB 分块，单张会话图片最多 8 MiB。宿主从消息及受控的附件、截图目录解析来源，手机使用不透明的图像标识，缓存与配对宿主及会话绑定。自定义头像按内容创建图像标识，宿主核对它仍属于目标工作区，再传最长 144 像素的 PNG 缩略图。

### 可选公网建连

局域网通过桌面现有监听端口的 `/mobile/v1/connect` 交换签名的建连元数据。公网可以部署[仓库内的 Cloudflare Worker](../../apps/mobile-signaling/README.md)，也可运行 `node scripts/mobile-rendezvous.mjs` 自托管。手机 App、桌面和信令在同一仓库维护，手机独立打包，信令独立部署。自托管 Node 服务默认绑定 127.0.0.1:7951，公开入口由 HTTPS 反代提供。

| 变量 | 设置位置与作用 |
|---|---|
| MUSTER_MOBILE_RENDEZVOUS_KEY | 信令环境和桌面使用相同部署密钥，32–128 个 Base64URL 或十六进制字符，从服务端 secret 和桌面运行环境提供 |
| MUSTER_MOBILE_RENDEZVOUS_URL | 桌面填写信令服务 HTTPS origin；本机测试也接受环回 HTTP |
| MUSTER_MOBILE_RENDEZVOUS_HOST、MUSTER_MOBILE_RENDEZVOUS_PORT | 可选信令监听覆盖 |
| MUSTER_MOBILE_STUN_URLS | 可选的逗号分隔 STUN 地址，随新的配对码发给手机。有效的非环回 HTTPS 公网信令未配置覆盖时使用 `stun:stun.cloudflare.com:3478` |

本地开发可以在当前工作树根目录的 `.env.muster-mobile.local` 写入 `MUSTER_MOBILE_RENDEZVOUS_URL`、`MUSTER_MOBILE_RENDEZVOUS_KEY` 和可选的 `MUSTER_MOBILE_STUN_URLS`。`npm run dev` 和 `npm run dev:no-sandbox` 都会加载该文件，后者使用正式数据目录。该文件由 Git 忽略。启动环境显式提供地址或密钥时，需要在同一环境里提供配套的另一项。缺少本机配置时，开发桌面使用局域网配对。正式安装从启动环境获取桌面信令配置。

公网入口接收手机的 HTTPS `POST /mobile/v1/connect` 和桌面发起的 WSS `/mobile/v1/host`。自托管反向代理保留升级请求的 `Authorization` 和 `X-Muster-Host-Id`。Cloudflare 每台电脑对应一个可休眠的 Durable Object，保留一条供后续建连使用的 WebSocket。同一台电脑上的多部手机共用这条信令注册，每对已配对设备建立自己的加密 WebRTC DataChannel。信令只转发签名的直连协商，采用直连候选地址，聊天、审批、文件和图片均由设备互传。

启用公网后使用新的配对码给手机下发公网入口与 STUN 地址。此前的局域网配对继续适用于原来的地址。混合邀请会给局域网短暂的尝试时间，并为公网协商预留独立的超时，成功后优先复用有效地址。电脑需要保持运行，遇到无法穿透的网络会提示直连失败。锁屏时手机可能被系统挂起，回到前台会恢复设备和会话状态。

## 验证

- 手机工程的原生组件测试覆盖三个入口、工作区图标、快速反向切页、减少动态效果、同名目标隔离、模型选择、附件草稿、键盘避让、富内容渲染和提问交互。
- Node 直连测试覆盖签名、防重放、Unicode 分帧、附件分块与手机和目标隔离、撤销及断开信令后继续使用。Electron 两宿主测试用实际宿主配置和本地测试模型，核对指定 Worker 的回复、模型、图片上传与读取，并验证同 ID 工作区在不同宿主上各自使用实际设置的头像。
- 本机用 iOS 18.2 和 Android API 35 模拟器安装手机 App，同时连接两台隔离的 macOS Electron 实例。录屏核对了页签、会话和模型菜单的中间帧及快速切换后的落点。
- iOS 原生 UI 验证覆盖工作区头像、打开会话、键盘弹出时发送、接收图表和点按放大图片，并从输入框打开系统相册及文件选择器。
- Android 实测两个宿主的内置和自定义工作区头像、宽表格横向滑动、Mermaid、公式、消息图片及问答提交。验收了相机拍照、从相册和文件选择器添加附件、发送前预览，以及键盘收起后输入框回到底部。
- 黑白灰外观已在两个模拟器检查浅色和深色，组件测试覆盖界面色值无色相，以及常用文字与背景的对比度。iOS 最近对话实测核对了原宿主重连后的工作区图标和图片摘要。
- Cloudflare Worker 通过 Wrangler 干构建。本机 Workerd 测试覆盖 WebSocket 休眠后唤醒、宿主隔离、注册替换和有界信令。Electron 端到端测试通过 Cloudflare 兼容的本地信令为两部模拟手机各连接两台桌面，停止信令后仍从四条直连读取会话。手机定向测试覆盖 LAN 和公网地址选择、超时回退及临时失败重试。
- iPhone 真机安装需要 Apple 开发签名。Cloudflare 账户部署后的双网络实测、蜂窝网跨网连接以及 Windows、Linux 桌面宿主尚需验证。安装和构建命令见[手机工程说明](../../apps/mobile/README.md)。
