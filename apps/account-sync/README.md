# Muster 账号服务部署与恢复

桌面端行为见[账号与跨设备同步](../../docs/features/account-sync.md)。单进程使用本机持久磁盘上的 SQLite WAL。业务只监听 `127.0.0.1:7952`，通过 HTTPS 反向代理对外。桌面端默认使用北京试点节点的 `https://signal.musterconsole.cn`，其余安装按各自的主机和区域登记。账号密码、模型 Key、设备私钥和旧版恢复码都在桌面端处理。

## 安装前核对

1. 核对目标实例、DNS、证书与应用域名范围、可用内存和磁盘。记录现有网关配置的备份、服务状态及信令和 TURN 基线。使用独立账号目录和服务用户，避免改动其他 Node 服务与公网端口。
2. 核对发信区域、触发类地址与 SMTP 额度。阿里云可按[发信域名说明](https://help.aliyun.com/zh/direct-mail/user-guide/how-to-configure-sending-domain-names)使用专用子域名，逐项核对 DNS。按照[发信地址说明](https://help.aliyun.com/zh/direct-mail/user-guide/setup-sender-addresses)为本服务配置独立 SMTP 身份。不要覆盖其他业务的密码或 SPF 记录。
3. 服务代码包只包含 `package.json`、`package-lock.json`、`server.mjs`、`start.mjs`、`backup.mjs`、`muster-account-sync.service` 和 `sync.env.example`。通过[云助手发送文件](https://help.aliyun.com/zh/ecs/user-guide/upload-files-to-ecs-instances)时注意单文件上限 24 KB，上传后比较 SHA-256。实际环境文件、登录凭据和数据库均不能打包或粘进云助手命令及其回显。

## 安装与预检

使用 Node.js 24.14 或更高的受支持版本。先确认 `node --version` 和绝对路径。独立版本目录运行 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`，用 `node --check server.mjs` 和 `node --check start.mjs` 检查。以服务用户检查依赖时，先切换到服务工作目录，避免 Node 从仅部署管理员可读的父目录解析包。应用文件由部署者拥有、服务只读，`/opt/muster-account-sync/current` 指向已校验目录。Linux ECS 可使用同目录 systemd 模板，先创建无交互登录的 `muster-sync` 系统用户与同名组，并按实际 Node 路径调整 `ExecStart`。应用数据目录由 `StateDirectory` 创建。根据主机余量核对内存和 CPU 限制。

从 `sync.env.example` 准备 `/etc/muster-account-sync/sync.env`，目录 0700，文件 0600，仅 root 可读。在主机上生成 32 字节随机 `MUSTER_SYNC_PEPPER`，以无填充 base64url 保存。采用安全的凭据配置渠道注入发信密码。关闭命令回显和调试日志。禁止将线上环境复制回仓库。

| 参数（统一加 `MUSTER_SYNC_`） | 含义 |
|---|---|
| `DATABASE`、`PORT` | 数据库绝对路径和回环端口。只运行一个写入实例。 |
| `LOCAL_PROXY` | 仅在回环代理覆盖 `X-Real-IP` 时设为 `1`。多层代理需沿受信链保留客户端 IP。 |
| `SMTP_HOST`、`SMTP_PORT`、`SMTP_USER`、`SMTP_PASSWORD`、`FROM` | 默认 465 隐式 TLS，587 强制 STARTTLS。其他端口使用隐式 TLS。参见 [Nodemailer SMTP](https://nodemailer.com/smtp)。 |
| `ALLOWED_EMAILS` | 试点邮箱，用逗号分隔。示例中的占位邮箱必须替换。删除该变量会对所有邮箱开放申请，留空会导致启动失败。 |
| `DAILY_MAIL_LIMIT` | 从首次申请起连续 24 小时的全站发信尝试上限，默认 100。示例限制 1 次。失败也计入额度，修改限额不会重置已开始的窗口。 |
| `TOTAL_MAIL_LIMIT` | 单库累计发信尝试上限，默认 100，示例为 1，设为 0 停止发信。每次投递前持久扣减，失败也计入。超过上限时返回 `quota`。调整前对照发信控制台全天与累计余量，预留主账号下其他应用的用量。 |

在受限环境中加载变量后执行 `node start.mjs --verify-mail`。只验证连接与认证，不投递邮件。确认无报错后安装服务文件，先 `systemd-analyze verify`，再 `systemctl daemon-reload` 和 `systemctl enable --now muster-account-sync`。检查 `systemctl is-active muster-account-sync`、`curl -fsS http://127.0.0.1:7952/health` 与监听地址。健康端点返回 `{"ok":true}`，不代表邮箱已成功投递。

## 网关与上线

只在对应的 TLS 终止层路由账号接口。专用域名应同时限制 SNI、Host 与路径。复用现有域名时，逐项核对原路径没有冲突。仅在已核实 Host 的 HTTP 前端添加精确路径，保留原有信令和 TURN 分流。下面的片段按实际环境修改，详见 [HAProxy 配置文档](https://docs.haproxy.org/2.8/configuration.html)。

```haproxy
# in the relevant HTTP frontend, before the existing default backend
acl account_host hdr(host) -i sync.example.invalid sync.example.invalid:443
acl account_health url -m str /health
acl account_api url -m str /v1/code /v1/login /v1/read /v1/write /v1/logout /v1/delete
http-request deny deny_status 405 if account_host account_health !{ method GET }
http-request deny deny_status 405 if account_host account_api !{ method POST }
http-request deny deny_status 403 if account_host account_api { req.hdr(Origin) -m found }
http-request deny deny_status 403 if account_host account_api { req.hdr(Upgrade) -m found }
http-request deny deny_status 403 if account_host account_health { req.hdr(Upgrade) -m found }
use_backend muster_accounts if account_host account_health or account_host account_api

backend muster_accounts
    mode http
    http-request set-header X-Real-IP %[src]
    option httpchk GET /health
    http-check expect status 200
    timeout server 35s
    server local_sync 127.0.0.1:7952 check inter 15s
```

不要记录请求正文、认证头、验证码或实际邮箱。代理的请求大小限制需允许最多 1,100,000 字节写入。使用 `haproxy -c -f <候选文件>` 验证完整配置，并在仅绑定回环的隔离前端完成回归。保留原配置，检查连接和中继占用。优先平滑重载。若现有单元只支持重启，须在允许的切换条件内操作，检查失败自动回退。检查外部 TLS 证书、健康接口、未带凭据的空 JSON 读取返回 401、其他路径保持原路由、原远程健康检查和新旧连接。真实投递需有明确的地址、次数和费用授权。可在同配置隔离 HTTPS 入口提前验证，已完成单次验证的部署不要在切换后重复投递。自托管时在各端将 `MUSTER_ACCOUNT_SYNC_URL` 设为同一 HTTPS 源站。

回退时先确认现网没有后续改动，复验备份配置的语法和摘要，恢复变更前的网关配置并按该主机支持的方式生效，重新检查信令和 TURN。停止账号服务或切回上一个兼容版本，保留数据目录、密钥和新旧版本。避免在仍有写入时用旧库覆盖新库。账号停服期间本机模型继续可用。

## 从验证码版本升级

保留既有服务用户、配置、数据库和代理。先校验候选包、Node 与锁文件，在独立回环端口和临时数据库用模拟投递验证旧库、旧会话和密码登录。对运行库执行下方在线备份并验证完整性和累计投递数。切换程序版本后只重启账号服务。启动自动添加 `account_passwords` 表，原账号、已有密文、会话和发信限制保留。核对健康接口、HTTPS 参数请求、未授权读取、服务进程、配额计数和旧路由。生产探测不调用发信、注册、密码登录或重置接口。

尚未生成任何密码记录时可切回兼容的旧版程序。已有密码记录就不能回退到忽略密码表的版本，否则旧的验证码入口可能错误开通会话。应保留现库换用兼容版本。切勿以备份直接覆盖有新写入的数据库。

## 协议、备份与保留

- `POST /v1/login` 的 `method=parameters` 对已设密码的账号返回盐，未知或未开放邮箱返回同形占位值。此行为仅限参数查询，试点的注册及迁移发信接口会明确提示邮箱是否开放或已注册。普通 `method=password` 请求携带设备信息、盐和派生登录凭据，服务端比对摘要。每邮箱 10 分钟 12 次尝试，登录成功、改密或重置后清除此计数，登录与验证码共用每 IP 每 10 分钟 50 次上限。禁止记录请求和响应体、认证头或派生凭据。
- 注册和清空重置分别用 `register` 和 `reset` 专用验证码，提交新密码封装、派生凭据和根密钥写入证明的摘要。重置还需要显式 `discardCloud=true`，验证码绑定原账号和版本。改密通过 `/v1/write` 校验会话、写入证明和绑定设备与当前版本的 `change` 验证码，原子替换密码记录、轮换密文并撤销其他设备。移除已授权设备需要校验当前密码派生的凭据和新封装。普通写入不能移除密码或替换验证摘要。仅未设密码的旧账号可通过原验证码协议登录。

- `POST /v1/code`、`/v1/login` 处理验证码与设备会话。8 位验证码有效期 5 分钟，最多尝试 5 次。单地址每分钟 1 次、24 小时 20 次，单 IP 每 10 分钟发信最多 15 次，最多并发 4 封。SMTP 接受新邮件后才替换原验证码，失败不会延长旧码寿命或重置尝试次数。验证码保存带服务端密钥的摘要，会话只保存随机令牌摘要。每账号最多 24 台有效设备，90 天不活跃后过期。删除用途的验证码要求已登录且绑定同一设备。参见 [OWASP 身份验证指南](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)。
- `POST /v1/read` 支持带版本读取，`/v1/write` 按版本和写入证明更新。`/v1/logout` 撤销本机，`/v1/delete` 校验新验证码和版本后删除账号、设备与历史。在线保留至多五个旧密文版本，七天后在业务请求时清理，移除云端 Key 或轮换时清除。退出后已发给设备的封装可能保留在当前密文包中，下一次写入时移除。
- 以能读取数据库的受限用户运行 `MUSTER_SYNC_DATABASE=/var/lib/muster-account-sync/accounts.sqlite node backup.mjs /受限备份目录/唯一文件名.sqlite`。使用 [SQLite 在线备份](https://nodejs.org/api/sqlite.html)复制一致状态。清除备份中的设备会话、验证码、短期限流和历史，保留账号、加密库、密码封装和验证摘要，以及无身份信息的累计发信计数，压缩并进行完整性检查后以 0600 发布，拒绝覆盖。备份仍含邮箱与密文，必须另行加密、隔离访问并设置到期回收。脚本本身不上传、不调度、不删除外部备份。
- 在隔离实例演练恢复时，将 `TOTAL_MAIL_LIMIT` 设为 0。核对备份时间、完整性与备份后已删除的账号，避免恢复已注销数据。旧副本不含备份后的投递数，核对当前发信额度后再为该库设定新上限。停止写入并保留现有数据库及配套 WAL/SHM，将已验证的副本放入新的空数据目录，修正属主与权限后切换。重启并验证健康以及从新设备用账号密码登录、导入和解密。只有未迁移的旧账号还需要原来的恢复码。备份不会恢复活动会话。旧备份可能含已移除的 Key 和旧封装，不能用其重新开放已撤销设备的权限。
