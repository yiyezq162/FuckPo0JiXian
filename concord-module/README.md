# Po0 白名单模块

## 远程订阅版

jsDelivr `@main` 或 GitHub Raw 用户先停用本设备的原有条目，再刷新「Po0 自动加白」模块及脚本资源。模块名称和[稳定入口](../flclash-module/po0-whitelist.remote.sgmodule)沿用原有配置，无需新链接或本地附件。核对启动、切网、定时三条 `script-path` 均固定到 `f6504a3e7578a2140f8e35e9c9f70a00300a021d` 后，再启用。

- 刷新沿用已保存的参数。启用前核对 `token`、`slot`、`mode` 与 `dry`，尤其留意原先启用的写入配置。`token` 只填原始防火墙令牌。非空 `forbid_slots` 或自定义 `endpoint` 会阻止请求，请清空前者并恢复默认端点。
- 新配置的 `mode` 默认 `observe`，`slot` 默认留空。观察模式只发 GET 检查，正常运行可能没有通知。允许写入需同时设置 `mode=write`、`dry=false` 和有效 `slot`。`slot` 可填 `0` 起的数字槽位，或填 `auto` / `fifo` 交由服务端轮换。
- 远程版每 30 秒定时检查，使用 Po0 返回的出口信息。旧版双源探测及 `every`、`recheck` 参数已退役。

## 本地附件版

1. 先停用本设备上重复维护同一 Po0 白名单的自动化。通过「本地文件」导入 [`po0.sgmodule`](po0.sgmodule)，在模块详情里按名附加本地 [`po0.js`](po0.js)。缺少该附件时，三个脚本任务都会被忽略。
2. 填一个原始 `token`，`slot` 默认 `auto`，查到缺失时允许自动写入。需要固定目标时按下文选数字槽位。更新时同时替换模块清单和脚本附件，再核对参数。

两种方式均在 **Rule** 模式下开启 HTTPS 解密并检查 `IP-CIDR,124.221.69.228/32,DIRECT,no-resolve` 生效。首次开启可能提示生成 CA。模块没有 MITM hosts，无需将 CA 加入系统信任。**GLOBAL** 跳过普通规则匹配，可能让 API 看到代理出口。截图、导出和日志分享前请遮盖令牌及完整请求 URL。

Surge Mac 6.9+ 可选用同一份清单。将相对路径引用的 `po0.js` 放在当前启用的配置文件所在目录。实机待验证（`NOT_RUN`）。 [Surge 脚本文档](https://manual.nssurge.com/scripting/overview.html)

## 槽位行为

- **自动轮换**：`auto` 沿用 Po0 服务端满额时的轮换行为。远程版也接受 `fifo`。本地版清空 `slot` 或填入无效值时停止本次处理，恢复自动轮换请填回 `auto`。
- **固定槽位**：填 `0` 到 `limit - 1` 的十进制整数，`limit` 是 Po0 返回的槽位数上限。使用标准写法，例如 `0` 或 `1`，不要加前导零、正负号或小数点。
- **按设备分配**：每个固定槽位只分给一台设备。比如家里设备用 `0`、办公室设备用 `1`、手机用 `2`，前提是账户有这些槽位且可用。不同设备共用一个槽位时，出口网段不同就可能互相覆盖。
- **同网段复用**：手机连家里 Wi-Fi 时，若家里设备的固定槽位已覆盖相同 IPv4 `/24`，手机直接复用该白名单条目，不向自己的槽位写入。当前网段的无槽位条目可升级到本设备的固定槽位。目标槽位已有其他网段时，新网段会替换它。模块没有单独的本地保护名单。

## 触发和频率

启动、可见网络变化和 cron 都会触发 GET，按 Po0 观察到的出口 IPv4 检查 `/24` 白名单。在允许写入且确认需要新增或升级时 POST `/add`。切网触发的首次 GET 若发现网段已覆盖或可以升级，会等 1 秒再查，给路由留出更新时间。

重试按 1 秒、2 秒等待，每次先重新 GET。出现更新的事件且剩余时间足够时，可再等 1 秒做第四次 GET。单次执行最多 4 次 GET，自动槽位最多 2 次 POST，固定槽位最多 1 次 POST，结果不明确时只用 GET 复查。不同触发入口用持久化租约尽量减少重叠，租约不提供原子互斥。

Wi-Fi 和蜂窝网切换若被客户端识别，可以在去抖后触发检查。切网后的连通性、TLS 和 API 响应都会影响实际时间。运营商 CGNAT 若只换了公网出口、设备未收到可见网络变化，主要靠下次 cron 补查。在引擎持续运行且调度正常时，等待通常取决于当前周期，休眠、后台限制或断网可延长等待。

| 场景 | `Po0 Check` 的 `cronexp` | 全天定时 GET 基线 |
| --- | --- | ---: |
| 手机，默认每 30 秒，缩短静默换网的补查间隔 | `*/30 * * * * *` | 2,880 次 |
| 本地附件版可改为每 5 分钟，减少桌面流量和唤醒 | `0 */5 * * * *` | 288 次 |

基线按引擎全天运行、每次定时触发执行一次 GET 估算。启动、网络事件和重试可能增加请求，暂停或休眠会减少请求。

## 故障恢复

- **没触发**：核对引擎、模块、HTTPS 解密和参数。远程版检查脚本资源和固定提交，本地版检查同名附件。
- **401 / 403 / 404，或 API 报防火墙已停用**：核对本地令牌及控制台状态，脚本暂停五分钟后才允许后续触发继续。**429** 及带 `Retry-After` 的 **5xx** 按该响应头暂停，无有效值时回退到一分钟。
- **断网、超时或临时服务错误**：先确认出口可直连。脚本有限次重试，每次重新 GET，避免在 POST 响应丢失时直接重复提交。GET 数据无法确认覆盖情况时停止写入。脚本仅处理 IPv4 `/24`，也无法从网络事件直接得知公网 IP。

## 源码与接口证据

- Android 对 DNS 和首选物理网络变化重新求值。普通回调采用 200 ms 尾缘去抖，部分回调直接更新。 [FlClash v0.9.6 NetworkObserver.kt:81–188](https://github.com/concord-net/FlClash/blob/v0.9.6/android/service/src/main/java/com/follow/clash/service/NetworkObserver.kt#L81-L188)
- 桌面通知有 Rust 侧 300 ms 和 Dart 侧 200 ms 两层去抖。这些是调度参数，实际更新还要等待网络和 API。 [Rust 网络监听](https://github.com/concord-net/FlClash/blob/v0.9.6/plugins/rust_api/rust/src/network/mod.rs#L25-L65) · [Dart application.dart:129–146](https://github.com/concord-net/FlClash/blob/v0.9.6/lib/application.dart#L129-L146)
- Concord 事件按脚本索引调度，同一索引运行中会跳过重复触发。`$event` 只提供名称。cron 支持六字段，首字段为秒。GLOBAL 在普通规则匹配前返回。 [事件分发](https://github.com/concord-net/concord/blob/1a5fa60285bc2a864a5cd539c55a81f13b31eba0/crates/mitm/src/task.rs#L126-L139) · [同索引运行检查](https://github.com/concord-net/concord/blob/1a5fa60285bc2a864a5cd539c55a81f13b31eba0/crates/mitm/src/task.rs#L242-L260) · [事件对象](https://github.com/concord-net/concord/blob/1a5fa60285bc2a864a5cd539c55a81f13b31eba0/crates/mitm/src/quickjs/prelude.js#L457-L460) · [cron](https://github.com/concord-net/concord/blob/1a5fa60285bc2a864a5cd539c55a81f13b31eba0/crates/mitm/src/cron.rs#L34-L35) · [路由模式](https://github.com/concord-net/concord/blob/1a5fa60285bc2a864a5cd539c55a81f13b31eba0/crates/tunnel/src/route.rs#L312-L318)
- GET、`/add` 和槽位行为依据公开客户端的 API 契约。服务端实现未核验。 [w0ven/po0fw 公开客户端](https://github.com/w0ven/po0fw/blob/0664fde919707512e310d09231a4900607d46f25/scripts/po0-firewall-whitelist.js#L6-L24)

## 验证

在仓库根目录运行离线检查。测试使用模拟 HTTP。

```sh
node --check concord-module/po0.js
node --test concord-module/test.mjs
```

| 环境 | 状态 | 验证内容 |
| --- | --- | --- |
| 离线 | `PASS` | Node 测试 38/38，固定版本 Concord 远程模块解析 12 个用例通过 |
| FlClash v0.9.6 Android | `NOT_RUN` 待验证 | 本地附件、CA 提示、Rule 路由、启动、Wi-Fi/蜂窝切换及 cron 补查 |
| FlClash v0.9.6 桌面 | `NOT_RUN` 待验证 | 本地附件、Rule 路由、网络事件、五分钟 cron 及休眠恢复 |
| Surge Mac 6.9+（可选） | `NOT_RUN` 待验证 | 共用清单导入、附件解析和任务触发 |
| Po0 真实账号 | `NOT_RUN` 待验证 | 真实出口识别、自动轮换、固定槽位替换和无槽位条目升级 |

## 远程发布（本地 A / B）

1. **提交 A** 仅收录 `concord-module/` 下的 `po0.js`、`po0.sgmodule`、`test.mjs` 和 `render-remote.mjs`。在仓库根目录使用 A 的完整 SHA，将生成结果写入独立候选文件。

   ```sh
   SCRIPT_COMMIT=f6504a3e7578a2140f8e35e9c9f70a00300a021d
   CANDIDATE=$(mktemp)
   node concord-module/render-remote.mjs "$SCRIPT_COMMIT" > "$CANDIDATE"
   ```

2. **提交 B** 收录文档、[旧版冻结快照](../flclash-module/po0-whitelist.legacy-16bf5e0.sgmodule)、引用该快照的旧测试夹具，以及由候选内容替换的[稳定文件](../flclash-module/po0-whitelist.remote.sgmodule)。候选生成成功后核对模块名称、参数及三条固定路径，在文档写入 A 的实际 SHA。提交前运行下方检查，确认稳定文件与生成结果逐字节一致。[5032509 回滚模块](../flclash-module/po0-whitelist.rollback-5032509.sgmodule)保持原样。

   ```sh
   node concord-module/render-remote.mjs "$SCRIPT_COMMIT" --check
   ```
