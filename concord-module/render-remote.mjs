import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const header = `#!name=Po0 自动加白
#!desc=启动、网络变化和每 30 秒检查 IPv4 出口。默认只读。
#!arguments=token:,slot:,endpoint:https://124.221.69.228,forbid_slots:,dry:false
#!arguments-desc=填写单个 token。写入前必须填写 slot。填 auto 或 fifo 自动轮换，填从 0 起的整数可替换指定槽位。仅支持默认 endpoint 和空 forbid_slots。

[Argument]
mode = select,observe,write,tag=运行模式,desc=仅选择 write、关闭 dry 且已填写有效 slot 时允许写入

`;
const argument = "remote|{mode}|{{{dry}}}|{{{endpoint}}}|{{{forbid_slots}}}|{{{token}}}|{{{slot}}}";

function git(...args) {
  return execFileSync("git", ["--no-replace-objects", "cat-file", ...args], {
    cwd: dir, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" }, stdio: ["ignore", "pipe", "ignore"]
  });
}

export function renderRemote(pin, catFile = git) {
  if (!/^[0-9a-f]{40}$/.test(pin)) throw new Error("需要完整 40 位小写提交 SHA");
  const local = readFileSync(dir + "po0.sgmodule");
  try {
    if (catFile("-t", pin).toString().trim() !== "commit") throw new Error();
    for (const file of ["po0.js", "po0.sgmodule", "render-remote.mjs"]) {
      const bytes = file === "po0.sgmodule" ? local : readFileSync(dir + file);
      if (!catFile("blob", pin + ":concord-module/" + file).equals(bytes)) throw new Error();
    }
  } catch {
    throw new Error("提交不可用或脚本、模板、生成器与工作区不一致");
  }

  const cdn = "https://cdn.jsdelivr.net/gh/yiyezq162/FuckPo0JiXian@" + pin + "/concord-module/po0.js";
  const body = local.toString().split("[Rule]\n")[1];
  const attachment = 'script-path=po0.js,argument="{{{token}}}|{{{slot}}}"';
  if (!body || body.split(attachment).length !== 4 || body.split("script-path=").length !== 4)
    throw new Error("需要三条相同的本地脚本附件");
  return header + "[Rule]\n" + body
    .replace("Po0 Check =", "po0-check =")
    .replace("Po0 Network =", "po0-on-network =")
    .replace("Po0 Startup =", "po0-on-start =")
    .replaceAll(attachment, 'script-path=' + cdn + ',argument="' + argument + '"');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [, , pin, flag] = process.argv;
    if (process.argv.length > 4 || (flag !== undefined && flag !== "--check"))
      throw new Error("用法：node concord-module/render-remote.mjs <40sha> [--check]");
    const output = renderRemote(pin);
    if (flag === "--check") {
      const stable = readFileSync(dir + "../flclash-module/po0-whitelist.remote.sgmodule");
      if (!stable.equals(Buffer.from(output))) throw new Error("稳定入口与指定提交的生成结果不一致");
    } else process.stdout.write(output);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
