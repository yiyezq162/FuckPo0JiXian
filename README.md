# 去他妈的鸡险 · FuckPo0JiXian

这个项目原本是一个独立应用，在公网 IPv4 变化时自动更新 Po0 白名单。
如果日常运行 FlClash，只需维护一个槽位，也可以使用本仓库的模块。新版在核心启动、切网和定时触发时检查，定时默认每 2 分钟一次。

## 用 FlClash 自动加白

针对 FlClash 0.9.6-pre.3+1，请在规则模式下开启「HTTPS 解密」。可通过 URL 导入 [公开远程模块](flclash-module/po0-whitelist.remote.sgmodule) 的原始文件链接，三个触发项均使用远程模块 `script-path` 指定的同一固定脚本提交。也可从文件导入 [本地模块](flclash-module/po0-whitelist.sgmodule)，再添加同版 [脚本附件](flclash-module/po0-whitelist.js)。

只启用一个模块。新配置默认只读，升级可能沿用已保存的写入模式。启用前核对 `token` 和 `slot`，先用 `mode=observe` 运行 `po0-check`。确认后再改为 `write` 并关闭 `dry`。

[模块参数、离线导入与使用说明](flclash-module/README.md)
