# 去他妈的鸡险 · FuckPo0JiXian

**FlClash v0.9.6 用户：[Po0 白名单模块安装与升级指南](concord-module/README.md)**

在 FlClash 中按当前公网 IPv4 检查 Po0 白名单。核心启动、切网和每 30 秒的定时任务都会触发检查。

## 刷新原有远程模块

已有 jsDelivr `@main` 或 GitHub Raw 用户直接刷新原有「Po0 自动加白」条目及脚本资源，核对三条 `script-path` 均固定到 `f6504a3`。继续使用[原有稳定入口](flclash-module/po0-whitelist.remote.sgmodule)，无需重新订阅或添加附件。

远程版默认 `mode=observe`、`slot` 留空。升级保留已保存参数，重新启用前请核对。写入须同时满足 `mode=write`、`dry=false` 和显式设置有效 `slot`。令牌只填原始 `token`，使用默认 `endpoint`，`forbid_slots` 留空。

[本地附件版](concord-module/README.md#本地附件版)单独配置，默认 `slot=auto` 并允许自动写入。远程版与本地版均使用 **Rule** 模式并开启 HTTPS 解密。
