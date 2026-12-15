# 去他妈的鸡险 · FuckPo0JiXian

**Po0 白名单模块**适用于 Android、Windows 和 macOS 上的 [FlClash v0.9.6（Concord）](https://github.com/concord-net/FlClash/releases/tag/v0.9.6)。模块在核心启动、网络变化和每 30 秒的定时任务中检查白名单。已经在用 FlClash，就可以省去安装原来的独立应用。

## 首次安装

1. 在 FlClash 切到 **Rule（规则）** 模式，开启「HTTPS 解密」。这个模块无需安装系统 CA。
2. 在 GitHub 打开[远程模块文件](flclash-module/po0-whitelist.remote.sgmodule)，点击 **Raw** 并复制原始文件 URL。在 FlClash 点「模块 → + → 通过 URL 导入」，无需附加脚本文件。
3. `token` 只填原始防火墙令牌，`endpoint` 保持默认，`forbid_slots` 留空。固定槽位从 `0` 开始，按设备分配，例如手机用 `0`、电脑用 `1`。共用槽位可能互相覆盖。也可填 `auto` 让服务端轮换。
4. 远程版默认 `mode=observe`（只读），`slot` 留空。核对设置后启用。只有同时设置 `mode=write`、`dry=false` 和有效 `slot` 才允许写入。

## 已经订阅

沿用原有 URL。先停用「Po0 自动加白」，刷新模块和脚本资源，确认三条 `script-path` 均固定到 `f6504a3`，并核对已保存的 `token`、`slot`、`mode`、`dry` 等设置，再启用。

[详细指南与本地附件安装](concord-module/README.md)
