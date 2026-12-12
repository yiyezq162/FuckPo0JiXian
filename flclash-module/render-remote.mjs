// Offline only. The public remote module stays untouched until the release commit.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = fileURLToPath(new URL(".", import.meta.url));
const script = "po0-whitelist.js";
const template = "po0-whitelist.sgmodule";

export function renderRemote(local, pin) {
  if (!/^[0-9a-f]{40}$/.test(pin)) throw new Error("需要完整 40 位提交 SHA");
  const path = "script-path=" + script + ",";
  if (local.split(path).length !== 4 || local.split("script-path=").length !== 4) {
    throw new Error("本地模板必须有三条同版附件路径");
  }
  const cdn = "https://cdn.jsdelivr.net/gh/yiyezq162/FuckPo0JiXian@" + pin + "/flclash-module/";
  return local.replaceAll(path, "script-path=" + cdn + script + ",");
}

function candidate(pin) {
  const local = readFileSync(dir + template, "utf8");
  const result = renderRemote(local, pin);
  const git = (...args) => execFileSync("git", ["--no-replace-objects", ...args], {
    cwd: dir, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" }, stdio: ["ignore", "pipe", "ignore"]
  });
  try {
    if (git("cat-file", "-t", pin).toString().trim() !== "commit" ||
        !git("show", pin + ":flclash-module/" + script).equals(readFileSync(dir + script)) ||
        git("show", pin + ":flclash-module/" + template).toString() !== local) throw new Error();
  } catch {
    throw new Error("提交不可用或其中的脚本及模板与本地版本不符");
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(candidate(process.argv.length === 3 ? process.argv[2] : ""));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
