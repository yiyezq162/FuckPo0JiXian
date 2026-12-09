# Po0 自动加白 · FlClash 模块

把当前公网 IPv4 网段加到 Po0 白名单。模块默认只读，切网、核心启动和定时任务都会检查。

## 版本与开关

适用于 [concord-net/FlClash](https://github.com/concord-net/FlClash/releases) v0.9.6+（已合并 Concord 核心，包括对应的 v0.9.6 预览版）。

先在「工具 → 进阶配置 → HTTPS 解密」打开全局开关，让核心运行模块脚本。提示生成证书时，用应用内的生成流程即可。本模块无需安装 CA，模块里也没有任何 TLS 解密配置。

## 导入模块

在「工具 → 进阶配置 → 模块」点右上角 **+**，选一种方式。

- **URL 导入**：粘贴下方链接。模块与脚本从 jsDelivr 的 `main` 获取，合并后的更新受 CDN 缓存影响。
- **本地导入**：通过文件导入 `po0-whitelist.sgmodule`，再打开该模块，在「附件」中添加同版本的 `po0-whitelist.js`。

```text
https://cdn.jsdelivr.net/gh/yiyezq162/FuckPo0JiXian@main/flclash-module/po0-whitelist.remote.sgmodule
```

## 配置与启用

1. 填入 `token` 和明确的 `slot`，保留 `mode=observe`，使用规则模式。每个固定槽位应只分配给一个写入者。
2. 启用模块并确认脚本授权。在「规则 → 脚本」里对 `po0-check` 点「立即运行」，或等下一次定时触发。
3. `WOULD_WRITE` 会显示预计写入的固定槽位或 FIFO。确认配置正确后再切到 `mode=write`。如果显示 `OK_MATCH` 或 `OK_OTHER_SLOT`，当前出口已经在白名单里。

| 参数 | 配置 |
| --- | --- |
| `token` | 填 Po0 token，也可粘贴完整 API 链接。链接里的主机和端口覆盖 `endpoint`，槽位仍取 `slot`。 |
| `slot` | 必填。固定槽位是从 0 开始的整数，上限为 API 返回的 `limit - 1`。显式输入 `fifo` 才由平台分配位置，满表时平台可能淘汰旧记录。 |
| `mode` | 默认 `observe`，只读查询。设为 `write` 才会写入。旧脚本参数中的 `dry=true` 或 `dry=1` 始终强制观察。 |
| `forbid_slots` | 默认空。可填用竖线或逗号分隔的槽位，例如 `1, 4`。填写后只允许写未受保护的固定槽位，因为 FIFO 无法预先控制平台选哪一格。 |
| `endpoint` | 默认 `https://124.221.69.228`。支持自定义 HTTPS 主机和端口。 |
| `every` | 定时触发间隔，默认 2 分钟。切网和核心启动可额外触发，受防抖和退避限制。 |
| `recheck` | 同一出口已在白名单中时，定时任务重新查询 Po0 的间隔，默认 30 分钟。定时任务仍检查公网出口，以便发现无切网事件的换 IP。 |

**自定义 Po0 服务地址时，须同步修改模块中的 Po0 DIRECT 规则。** 域名用 `DOMAIN,<主机名>,DIRECT`，IPv4 用 `IP-CIDR,<地址>/32,DIRECT,no-resolve`，IPv6 用 `IP-CIDR6,<地址>/128,DIRECT,no-resolve`。两条出口探测规则继续保留。使用规则模式，并确认这三条规则优先匹配。

## 四层保护

1. **路由**。模块为 Po0 和两个探测地址配置 DIRECT；请求同时传 `policy: "DIRECT"`，超时 10 秒，禁用重定向。已核对的 [Concord 预览版请求实现](https://github.com/concord-net/concord/blob/21c79090adb8307d046801f4ddbf3a6e395593ed/crates/mitm/src/quickjs/prelude.js)没有读取 `policy`，因此模块规则与规则模式是实际直连的必要配置。
2. **出口核对**。IPIP（HTTPS）和 DNSPod（HTTP）必须各返回公网 IPv4，且两个结果属于同一 `/24`。IPIP 地理归属必须是中国大陆，并且 Po0 也要看到同一 `/24`。这会挡住全局模式下被海外代理接管的出口。
3. **先读后写**。已经覆盖的网段原样保留，包括旧版无槽记录。固定槽位超出范围、受保护或满表中没有位置时，脚本会拦住写入。
4. **写后核验和限流**。固定槽位必须回读到正确的 `/24`，FIFO 必须回读到覆盖记录，两种模式都核对原始 `currentIp`。结果不符或写入结果不明时停写 6 小时。收到 429 后在 `Retry-After` 窗口内零请求，窗口为 60 秒至 6 小时，缺省 10 分钟。其他失败指数退避，从 5 分钟到最多 60 分钟。脚本还做 10 秒触发防抖和 6 小时同状态通知去重。

## 状态速查

| 状态 | 含义 |
| --- | --- |
| `WOULD_WRITE` / `WROTE` | 只读预览 / 已写入并通过回读核验。 |
| `OK_MATCH` / `OK_OTHER_SLOT` | 目标槽已覆盖（FIFO 为白名单已覆盖）/ 当前网段已在另一槽位。 |
| `SKIP_UNSLOTTED` | 旧版无槽记录已覆盖。 |
| `BLOCKED_SLOT` / `BLOCKED_FULL` | 槽位缺失、无效或越界 / 白名单已满，目标槽为空。 |
| `BLOCKED_FORBIDDEN_SLOT` / `BLOCKED_FORBID_CONFIG` | 写入触及槽位保护 / 保护列表格式无效。 |
| `BLOCKED_TOKEN` / `BLOCKED_ENDPOINT` / `BLOCKED_DISABLED` | token 无效 / 服务地址无效 / 服务端停用白名单。 |
| `BLOCKED_NON_CN_EXIT` / `BLOCKED_PROBE_MISMATCH` | 地理归属不符合 / 两个出口源的网段不同。 |
| `BLOCKED_EXIT_UNVERIFIED` / `BLOCKED_EXIT_MISMATCH` | 出口查询失败或结果无效 / Po0 与探测出口的网段不同。 |
| `WAIT_429` / `THROTTLED` | 平台限流退避 / 本轮定时任务跳过 Po0 查询。 |
| `READ_FAILED` / `WRITE_FAILED` | 查询或写入失败，详情使用固定中文提示。 |
| `VERIFY_FAIL` / `HALTED` | 写入结果未核验通过 / 仍在 6 小时停写期。 |
| `SCRIPT_ERROR` | 脚本或本地状态存储异常。 |

日志和通知只输出状态码、固定分类提示及目标槽位。请妥善保管 FlClash 的模块参数与客户端备份，其中可能包含明文 token。

## 离线验证

```sh
node --check flclash-module/po0-whitelist.js
node flclash-module/harness.mjs
```

测试使用虚构响应、模拟沙箱和可控时钟。真机导入、实际路由与线上写入需单独验证。
