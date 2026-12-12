# Po0 自动加白 · FlClash 模块

本模块面向 FlClash **0.9.6-pre.3+1**。切网、核心启动和定时任务均会检查公网 IPv4 出口。新配置默认观察，已有配置里的 `mode=write` 会继续生效。

## 导入与升级

1. 先停用其他加白模块，同一固定槽位只留一个写入者。在 FlClash 中启动核心并选规则模式，在「工具 → 进阶配置」开启「HTTPS 解密」。如提示生成证书，可用应用内生成流程，本模块无需安装系统 CA。
2. 在「模块 → +」任选一种导入方式。
   - **远程**。打开 [公开远程模块](po0-whitelist.remote.sgmodule)，复制 Raw 原始文件链接，通过 URL 导入，无需添加附件。升级时刷新模块，核对三条脚本路径中的固定提交。若仍显示旧提交，先保持停用。
   - **本地**。如使用 ZIP，先解压。从文件导入本目录的 `po0-whitelist.sgmodule`，在模块「附件」里添加**同一版本**的 `po0-whitelist.js`。更新时两者一起替换。
3. **启用前**核对 `token`、`slot`、检查间隔和模式。先选 `observe`，再启用并确认脚本授权。对「规则 → 脚本」中的 `po0-check` 点「立即运行」，检查日志中的目标槽位和状态。
4. `WOULD_WRITE` 为只读预览，`OK_MATCH` 或 `OK_OTHER_SLOT` 表示已覆盖。需要自动写入时再选 `write` 并关闭 `dry`。若原配置保存了槽位 2、间隔 1 和写入模式，升级时仍使用这些值。未保存的 `dry` 默认关闭。

### 公开版本与独立回滚

远程模块的三个触发器仍固定使用提交 `211e73599c3cc8ffeda9ac71019182653d571a35` 的脚本及原有 DIRECT 规则。下文的 IPIP IPv4 专用地址和退避诊断适用于本地模板与同版脚本。

独立的 [回滚模块](po0-whitelist.rollback-5032509.sgmodule) 仍固定到 `5032509`，默认槽位 2、每分钟检查、`dry=false`。旧脚本没有新版双源保护，留空槽位会使用 FIFO。回滚前先停用新版，打开旧版 `dry` 并指定数字槽位。下文的保护措施适用于新版。

## 参数约定

| 参数 | 配置 |
| --- | --- |
| `token` | Po0 token 或完整 HTTPS API 链接。允许末尾有 `/add` 和与目标一致的 `?slot=N`。其他查询字段、冲突槽位或自定义主机冲突会被拒绝。使用链接时，链接主机可覆盖默认服务地址。 |
| `slot` | 必填，从 0 到服务端 `limit - 1`。只有命名格式同时指定 `slot=fifo` 和 `mode=write`、且未开启 `dry` 时才允许平台分配，满表可能淘汰旧记录。 |
| `mode` / `dry` | 默认 `observe`。命名参数仅 `write` 可写，`dry=true` 或 `1` 始终强制观察。 |
| `forbid_slots` | 默认空。用竖线或逗号分隔保护槽位，例如 `1, 4`。非空时禁止 FIFO 写入。 |
| `endpoint` | 默认为模板中的 HTTPS 服务地址，可指定主机和端口。更改服务或粘贴不同主机的链接时必须同步调整 DIRECT 规则。 |
| `every` | 定时检查间隔，默认 2 分钟，可选 1、2、5、10、30。 |
| `recheck` | 控制定时任务重复执行双源探测的间隔，默认 30 分钟，可选 10、15、30、60、120。不会推迟对当前账号的名单查询。 |

主模板用 `#!arguments` 声明普通字段，引用写作 `{{{slot}}}`。三个选择项只在 `[Argument]` 声明，引用写作 `{mode}`、`{every}`、`{recheck}`。三个触发器传递相同的命名字段，仅 `trigger` 不同。旧命名参数缺少 `mode` 时只读。新版脚本兼容完整旧四段 `token|slot|endpoint|dry`，仅接受数字槽位，拒绝空值和 `fifo`。其中 `false` 或 `0` 代表允许写入，`true` 或 `1` 表示观察。缺段、留空槽位、无效值、重复字段和未展开的占位符均不写入。

## 定时复查

- 每次通过配置检查且不在防抖、忙碌或退避期的定时任务都会使用当前凭证和服务地址重新查询 Po0，出口探测失败时提前终止。模块不保存凭证、服务地址或凭证指纹，也不复用上次名单结论。
- 上次确认已覆盖、槽位未变且仍在 `recheck` 间隔内时，先发一次 GET。只有新快照仍在上次核验的网段且已覆盖，才省去本轮双源探测。日志标明「本轮仅查询名单」，不会顺延下次完整核验。
- 网段变化或覆盖消失时立即重新探测，随后再读取一次最新快照做写入判断。切网、核心启动和复查到期直接执行完整核验。变更账号不会清除限流或停写保护。

## 出口与写入保护

- 规则模式下确认四条 DIRECT 规则优先匹配。服务域名使用 `DOMAIN`，固定地址使用 `IP-CIDR` 或 `IP-CIDR6`。脚本传入 DIRECT，单请求超时 10 秒且禁止重定向。不能单凭请求参数证明实际路由。
- IPIP 使用 IPv4 专用地址 `https://myip4.ipip.net/`，对应规则为 `DOMAIN,myip4.ipip.net,DIRECT`。必须返回唯一公网 IPv4 和中国大陆归属，收到 IPv6 仍会阻止写入。DNSPod 返回的公网 IPv4 必须与其同属一个 `/24`。仅 DNSPod 连接异常或 5xx 时改由 HTTPS IPW 做第二源，不向探测源发送 Po0 凭证。冲突、重定向、无效内容或限流均不会另找来源覆盖结论。
- 先 GET，要求 Po0 也看到同一网段。已有覆盖（含其他槽位或旧无槽记录）不动。检查启用状态、容量、槽位范围与保护列表后才可能 POST。
- POST 前持久化 6 小时停写保护。用 POST 返回的快照核对原始 `currentIp` 和目标槽位的网段，FIFO 核对是否覆盖。超时、响应丢失、5xx 或核验失败保留停写，后续触发先查询核对。不要清空状态或反复强制重试。
- 429 按 `Retry-After` 暂停所有请求 1 分钟至 6 小时，缺省 10 分钟。其他失败从 5 分钟指数退避至 60 分钟。触发防抖 10 秒，同状态通知 6 小时去重。

## 排查日志

每次触发记录 UTC 时间、触发器、阶段、状态、固定原因和可用的目标槽位，等待时附下次时间。手动运行定时脚本也显示 `cron`。状态中的 `last` 保存最近记录，`code` 保留上次非跳过结果。并发忙时仅记日志，避免覆盖运行中的写入保护。日志与通知不输出原始地址、凭证、错误或响应正文。请妥善保管含明文参数的客户端备份。

若 `last.code` 为 `BACKOFF`，查看 `lastFailure`。它只保留触发退避的失败码 `code`、阶段 `stage`、脱敏原因分类 `cause` 和原始 UTC 时间 `time`。跳过检查时不刷新这条记录，下次实际检查结束后按结果替换或清除。旧版状态可能没有此字段，原退避期限仍有效。

| 状态 | 下一步 |
| --- | --- |
| `BLOCKED_CONFIG` / `BLOCKED_TOKEN` / `BLOCKED_ENDPOINT` | 确认模板与附件同版，再检查占位符、重复字段、凭证格式和服务地址。 |
| `BLOCKED_SLOT` / `BLOCKED_FULL` / `BLOCKED_DISABLED` | 检查槽位范围、容量及平台开关。 |
| `BLOCKED_FORBIDDEN_SLOT` / `BLOCKED_FORBID_CONFIG` | 检查目标与保护槽位列表。 |
| `BLOCKED_EXIT_UNVERIFIED` | 按 IPIP、DNSPod 或 IPW 阶段区分 DNS、TLS、超时、HTTP 状态、IPv6 或格式问题。 |
| `BLOCKED_NON_CN_EXIT` / `BLOCKED_PROBE_MISMATCH` / `BLOCKED_EXIT_MISMATCH` | 分别为归属不符、探测源冲突、Po0 出口不符。核对规则模式及直连优先级。 |
| `BUSY` / `DEBOUNCED` | 已有检查运行或仍在防抖期间。 |
| `WAIT_429` / `BACKOFF` | 限流或失败退避，等待下一次允许检查的时间。 |
| `OK_MATCH` / `OK_OTHER_SLOT` / `SKIP_UNSLOTTED` | 已覆盖，无需写入。 |
| `WOULD_WRITE` / `WROTE` | 只读预览或写后快照已核验。 |
| `READ_FAILED` / `WRITE_FAILED` | 查看查询或写入阶段的固定错误分类。 |
| `VERIFY_FAIL` / `HALTED` | 写入结果不明或停写中，等待查询核对。 |
| `SCRIPT_ERROR` | 检查本地存储和脚本版本。 |

## 离线验证与固定版本

在仓库根目录执行以下命令。测试使用虚构响应、模拟沙箱和可控时钟，真机参数解析、实际路由和在线写入另行验证。

```sh
node --check flclash-module/po0-whitelist.js
node --check flclash-module/render-remote.mjs
node --check flclash-module/harness.mjs
node flclash-module/harness.mjs
git diff --check
```

发布分两次提交，各阶段须获得相应授权。

1. **提交 A** 包含新版脚本、本地模板、生成工具、测试和说明。保留现有公开文件及独立回滚文件。将 A 的完整 40 位提交 SHA 放入 `SCRIPT_COMMIT`，执行下方命令。工具检查 A 中的脚本和模板与当前文件一致，再由本地模板生成三条固定到 A 的脚本路径。只使用命令成功生成的候选文件，重定向目标必须是独立临时文件。

```sh
mkdir -p /tmp/po0-096-local
node flclash-module/render-remote.mjs "$SCRIPT_COMMIT" > /tmp/po0-096-local/po0-whitelist.remote.sgmodule
```

2. **提交 B** 用已核对的候选文件替换 `po0-whitelist.remote.sgmodule`，同步更新两份 README 的公开版本说明。确认三条路径都固定在 A，复跑离线验证再提交。保留独立回滚文件，禁止在公开路径写入占位符或浮动分支。

两次提交都可以在本地完成。获授权推送后，确认远程脚本与提交 A 中的内容一致、公开模块与提交 B 一致，再分发导入链接。
