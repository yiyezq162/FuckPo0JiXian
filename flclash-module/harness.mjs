import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Script, createContext } from "node:vm";

const moduleScript = new Script(readFileSync(new URL("./po0-whitelist.js", import.meta.url), "utf8"));
const moduleText = file => readFileSync(new URL(file, import.meta.url), "utf8");
const KEY = "po0.whitelist.state.v2";
const MINUTE = 60000;
const HOURS_6 = 360 * MINUTE;
const START = Date.UTC(2026, 11, 10);
const TOKEN = "pgnfw_offline_fixture";
const DEFAULT_ENDPOINT = "https://124.221.69.228";
const CUSTOM_ENDPOINT = "https://firewall.example.invalid:9443";
const api = origin => origin + "/api/firewall/" + TOKEN;
const API = api(DEFAULT_ENDPOINT);
const IPIP = "https://myip.ipip.net";
const DNSPOD = "http://ipv4.ddnspod.com";
const IP = "223.5.5.18";
const NET = "223.5.5.0/24";
const OTHER = "223.6.6.0/24";
const geo = (ip = IP, area = "中国 浙江 杭州") => "当前 IP：" + ip + "  来自于：" + area;
const snapshot = (whitelist = [], currentIp = IP, limit = 6) => ({ enabled: true, currentIp, limit, whitelist });
const row = (slot, ip = NET) => ({ slot, ip });
const response = (body, status = 200, headers = {}) => ({
  body: typeof body === "string" ? body : JSON.stringify(body), status, headers
});

function fixture(replies = {}, endpoint = DEFAULT_ENDPOINT) {
  const baseUrl = api(endpoint);
  const storage = new Map();
  const calls = [];
  const notes = [];
  const logs = [];
  const mocks = new Map(Object.entries({
    ["GET " + IPIP]: response(geo()),
    ["GET " + DNSPOD]: response(" 223.5.5.19\r\n"),
    ["GET " + baseUrl]: response(snapshot()),
    ["POST " + baseUrl + "/add?slot=4"]: response(snapshot([row(4)])),
    ["POST " + baseUrl + "/add"]: response(snapshot([row(2)])),
    ...replies
  }));
  let now = START;

  return {
    calls, notes, logs, mocks,
    state: () => JSON.parse(storage.get(KEY)),
    advance: ms => { now += ms; },
    async run(args = {}, expectedHttp = true) {
      let argument = args;
      if (typeof args !== "string") {
        const { token = TOKEN, ...settings } = args;
        const params = { trigger: "network-changed", slot: "4", recheck: "30", ...settings, token };
        argument = Object.entries(params).map(([key, value]) => key + "=" + value).join("&");
      }
      const done = [];
      const invalid = [];
      const requests = [];
      const client = method => (options, callback) => {
        const route = method + " " + options.url;
        requests.push(route);
        calls.push(route);
        if (options.policy !== "DIRECT" || options.timeout !== 10000 || options["auto-redirect"] !== false ||
            !mocks.has(route)) {
          invalid.push("Unexpected request or HTTP options");
        }
        const reply = mocks.get(route) || {};
        queueMicrotask(() => callback(reply.error, { statusCode: reply.status, headers: reply.headers }, reply.body));
      };
      const context = createContext({
        $argument: argument,
        $httpClient: { get: client("GET"), post: client("POST") },
        $persistentStore: {
          read(key) { assert.equal(key, KEY); return storage.get(key) ?? null; },
          write(value, key) { assert.equal(key, KEY); storage.set(key, value); return true; }
        },
        $notification: { post(...fields) { notes.push(fields.join(" ")); } },
        $done(value) { done.push(JSON.stringify(value)); },
        Date: class extends Date { static now() { return now; } },
        console: { log(...fields) { logs.push(fields.join(" ")); } }
      });
      moduleScript.runInContext(context);
      await setImmediate();
      assert.deepEqual(done, ["{}"]);
      assert.deepEqual(invalid, []);
      if (!expectedHttp) assert.equal(requests.length, 0);
      const output = JSON.stringify([notes, logs, [...storage]]);
      for (const secret of [TOKEN, DEFAULT_ENDPOINT, CUSTOM_ENDPOINT]) assert.equal(output.includes(secret), false);
    },
    expect(code, gets, posts) {
      assert.equal(this.state().code, code);
      assert.equal(calls.filter(call => call === "GET " + baseUrl).length, gets);
      assert.equal(calls.filter(call => call.startsWith("POST ")).length, posts);
    }
  };
}

test("both modules have secure defaults, rule parity, and all triggers", () => {
  const local = "./po0-whitelist.sgmodule";
  const remote = "./po0-whitelist.remote.sgmodule";
  const cdn = "https://cdn.jsdelivr.net/gh/yiyezq162/FuckPo0JiXian@main/flclash-module/po0-whitelist.js";
  const text = moduleText(local);
  assert.equal(moduleText(remote), text.replaceAll("script-path=po0-whitelist.js", "script-path=" + cdn));
  assert.match(text, /^#!arguments=token:,slot:,mode:observe,forbid_slots:,endpoint:https:\/\/124\.221\.69\.228,every:2,recheck:30$/m);
  for (const key of ["mode", "every", "recheck"]) assert.ok(text.includes(key + " = select,"));
  assert.match(text, /^\[Rule\]\nIP-CIDR,124\.221\.69\.228\/32,DIRECT,no-resolve\nDOMAIN,myip\.ipip\.net,DIRECT\nDOMAIN,ipv4\.ddnspod\.com,DIRECT$/m);
  assert.doesNotMatch(text, /^\[MITM\]|pgnfw_[\w-]+/m);
  assert.match(text, /cronexp="\*\/\{\{\{every\}\}\} \* \* \* \*"/);
  for (const trigger of ["cron", "network-changed", "engine-started"]) {
    const line = text.split("\n").find(line => line.includes("trigger=" + trigger));
    assert.ok(line?.includes("script-path=po0-whitelist.js, timeout=30"));
    assert.ok(line.endsWith('&token={{{token}}}"'));
  }
});

test("default observe previews a slot write", async () => {
  const f = fixture();
  await f.run();
  f.expect("WOULD_WRITE", 1, 0);
});

test("explicit slot writes and verifies the assigned slot", async () => {
  const f = fixture();
  await f.run({ mode: "write" });
  f.expect("WROTE", 1, 1);
  assert.equal(f.state().haltUntil, 0);
});

test("explicit case-insensitive FIFO writes without a slot even when full", async () => {
  const whitelist = Array.from({ length: 6 }, (_, index) => row(index, "223.6." + index + ".0/24"));
  const f = fixture({ ["GET " + API]: response(snapshot(whitelist)) });
  await f.run({ mode: "write", slot: "FiFo" });
  f.expect("WROTE", 1, 1);
  assert.equal(f.calls.at(-1), "POST " + API + "/add");
});

test("FIFO leaves a covered exit untouched, including legacy rows", async () => {
  for (const whitelist of [[row(4)], [NET]]) {
    const f = fixture({ ["GET " + API]: response(snapshot(whitelist)) });
    await f.run({ mode: "write", slot: "fifo" });
    f.expect("OK_MATCH", 1, 0);
  }
});

test("FIFO verifies currentIp and requires the exit in its returned list", async () => {
  for (const result of [snapshot([row(2)], "223.5.5.19"), snapshot([])]) {
    const f = fixture({ ["POST " + API + "/add"]: response(result) });
    await f.run({ mode: "write", slot: "fifo" });
    f.expect("VERIFY_FAIL", 1, 1);
    assert.equal(f.state().haltUntil, START + HOURS_6);
  }
});

test("opt-in forbidden slots accept commas or pipes and stop FIFO", async () => {
  for (const [slot, forbid_slots] of [["4", "4|5"], ["4", "2, 4"], ["fifo", "5"]]) {
    const f = fixture();
    await f.run({ slot, mode: "write", forbid_slots }, false);
    f.expect("BLOCKED_FORBIDDEN_SLOT", 0, 0);
  }
  const f = fixture();
  await f.run({ mode: "write", forbid_slots: "2, 5" });
  f.expect("WROTE", 1, 1);
});

test("custom endpoint is used for both API requests", async () => {
  const f = fixture({}, CUSTOM_ENDPOINT);
  await f.run({ mode: "write", endpoint: CUSTOM_ENDPOINT + "/" });
  f.expect("WROTE", 1, 1);
});

test("pasted full URL supplies host and token, and query cannot override settings", async () => {
  const f = fixture({}, CUSTOM_ENDPOINT);
  await f.run({ mode: "write", endpoint: DEFAULT_ENDPOINT,
    token: CUSTOM_ENDPOINT + "/api/firewall/" + TOKEN + "/add?slot=2&mode=observe" });
  f.expect("WROTE", 1, 1);
  assert.equal(f.calls.at(-1), "POST " + api(CUSTOM_ENDPOINT) + "/add?slot=4");
});

test("named settings accept a bare token before the other arguments", async () => {
  const f = fixture();
  await f.run("token=" + TOKEN + "&slot=4&mode=write");
  f.expect("WROTE", 1, 1);
});

test("rendered module arguments preserve comma-separated protections", async () => {
  const text = moduleText("./po0-whitelist.sgmodule");
  const template = /^po0-check = .*argument="([^"]+)"$/m.exec(text)[1];
  const fields = { mode: "write", slot: "4", endpoint: DEFAULT_ENDPOINT,
    forbid_slots: "2, 4", recheck: "30", token: TOKEN };
  const f = fixture();
  await f.run(template.replace(/\{\{\{(\w+)\}\}\}/g, (_, key) => fields[key]), false);
  f.expect("BLOCKED_FORBIDDEN_SLOT", 0, 0);
});

test("invalid endpoints fail before dispatch", async () => {
  for (const endpoint of ["http://example.invalid", "https://user@example.invalid", "https://example.invalid/path"]) {
    const f = fixture();
    await f.run({ endpoint, mode: "write" }, false);
    f.expect("BLOCKED_ENDPOINT", 0, 0);
  }
});

test("legacy dry=true and dry=1 override write mode", async () => {
  for (const dry of ["true", "1"]) {
    const f = fixture();
    await f.run({ mode: "write", dry });
    f.expect("WOULD_WRITE", 1, 0);
  }
  const f = fixture({}, CUSTOM_ENDPOINT);
  await f.run(TOKEN + "|4|" + CUSTOM_ENDPOINT + "|true");
  f.expect("WOULD_WRITE", 1, 0);
});

test("blank, malformed, and out-of-range slots", async () => {
  for (const slot of ["", "-1", "4.5", "x", "1e2", "9007199254740992"]) {
    const f = fixture();
    await f.run({ slot, mode: "write" }, false);
    f.expect("BLOCKED_SLOT", 0, 0);
  }
  const f = fixture();
  await f.run({ slot: "6", mode: "write" });
  f.expect("BLOCKED_SLOT", 1, 0);
});

test("Global mode overseas exit and HK/Macao/Taiwan are rejected", async () => {
  for (const place of ["美国 加州", "中国 香港", "中国 澳门", "中国 台湾"]) {
    const f = fixture({ ["GET " + IPIP]: response(geo(IP, place)) });
    await f.run({ mode: "write" });
    f.expect("BLOCKED_NON_CN_EXIT", 0, 0);
  }
});

test("mismatched probe networks", async () => {
  const f = fixture({ ["GET " + DNSPOD]: response("223.5.6.18") });
  await f.run({ mode: "write" });
  f.expect("BLOCKED_PROBE_MISMATCH", 0, 0);
});

test("private or malformed probe result, or redirect", async () => {
  for (const reply of [response("192.168.10.20"), response("223.5.5.256"), response("223.5.5.18 trailing"), response("", 301)]) {
    const f = fixture({ ["GET " + DNSPOD]: reply });
    await f.run({ mode: "write" });
    f.expect("BLOCKED_EXIT_UNVERIFIED", 0, 0);
  }
});

test("Po0 currentIp must match probe /24", async () => {
  const f = fixture({ ["GET " + API]: response(snapshot([], OTHER)) });
  await f.run({ mode: "write" });
  f.expect("BLOCKED_EXIT_MISMATCH", 1, 0);
});

test("existing coverage in a different slot", async () => {
  const f = fixture({ ["GET " + API]: response(snapshot([row(0)])) });
  await f.run({ mode: "write" });
  f.expect("OK_OTHER_SLOT", 1, 0);
});

test("matching unslotted row is left alone", async () => {
  const f = fixture({ ["GET " + API]: response(snapshot([NET])) });
  await f.run({ mode: "write" });
  f.expect("SKIP_UNSLOTTED", 1, 0);
});

test("full table with empty target slot", async () => {
  const list = [0, 1, 2, 3, 5].map(slot => row(slot, "223.6." + slot + ".0/24"));
  const f = fixture({ ["GET " + API]: response(snapshot([...list, OTHER])) });
  await f.run({ mode: "write" });
  f.expect("BLOCKED_FULL", 1, 0);
});

test("wrong slot or changed raw currentIp halts writes for six hours", async () => {
  for (const after of [snapshot([row(5)]), snapshot([row(4)], "223.5.5.19"), snapshot([row(4)], OTHER)]) {
    const route = "POST " + API + "/add?slot=4";
    const f = fixture({ [route]: response(after) });
    await f.run({ mode: "write" });
    f.expect("VERIFY_FAIL", 1, 1);
    assert.equal(f.state().haltUntil, START + HOURS_6);
    assert.ok(f.notes.some(note => note.includes("VERIFY_FAIL")));
    f.advance(HOURS_6 - 1);
    await f.run({ mode: "write" });
    f.expect("HALTED", 2, 1);
    f.advance(10000);
    f.mocks.set(route, response(snapshot([row(4)])));
    await f.run({ mode: "write" });
    f.expect("WROTE", 3, 2);
  }
});

test("429 Retry-After clamps seconds and HTTP dates, with zero requests during backoff", async () => {
  for (const [header, wait] of [["1", MINUTE], [["120"], 2 * MINUTE], ["99999", HOURS_6],
    [new Date(START + 3 * MINUTE).toUTCString(), 3 * MINUTE], ["invalid", 10 * MINUTE]]) {
    const f = fixture({ ["GET " + API]: response("", 429, { "rEtRy-AfTeR": header }) });
    await f.run({ mode: "write" });
    f.expect("WAIT_429", 1, 0);
    assert.equal(f.state().notBefore, START + wait);
    f.advance(wait - 1);
    await f.run({ trigger: "engine-started", mode: "write" }, false);
    f.advance(1);
    f.mocks.set("GET " + API, response(snapshot()));
    await f.run();
    f.expect("WOULD_WRITE", 2, 0);
  }
});

test("POST 429 releases the provisional verification halt", async () => {
  const route = "POST " + API + "/add?slot=4";
  const f = fixture({ [route]: response("", 429, { "Retry-After": "60" }) });
  await f.run({ mode: "write" });
  f.expect("WAIT_429", 1, 1);
  assert.equal(f.state().haltUntil, 0);
  f.advance(MINUTE - 1);
  await f.run({ mode: "write" }, false);
  f.advance(1);
  f.mocks.set(route, response(snapshot([row(4)])));
  await f.run({ mode: "write" });
  f.expect("WROTE", 2, 2);
});

test("failure backoff grows from 5 to 60 minutes; notifications deduplicate for six hours", async () => {
  const f = fixture({ ["GET " + API]: response("", 503) });
  let now = START;
  for (const minutes of [5, 10, 20, 40, 60, 60]) {
    await f.run();
    assert.equal(f.state().nextTry, now + minutes * MINUTE);
    f.advance(minutes * MINUTE - 1);
    await f.run({}, false);
    f.advance(1);
    now += minutes * MINUTE;
  }
  assert.equal(f.notes.length, 1);
  f.advance(HOURS_6 - (now - START));
  await f.run();
  assert.equal(f.notes.length, 2);
});

test("repeated rejected writes preserve exponential backoff", async () => {
  const f = fixture({ ["POST " + API + "/add?slot=4"]: response("", 403) });
  await f.run({ mode: "write" });
  f.expect("WRITE_FAILED", 1, 1);
  f.advance(5 * MINUTE);
  await f.run({ mode: "write" });
  f.expect("WRITE_FAILED", 2, 2);
  assert.equal(f.state().nextTry, START + 15 * MINUTE);
});

test("steady cron probes the exit but skips Po0 until recheck for both OK states", async () => {
  for (const slot of [0, 4]) {
    const f = fixture({ ["GET " + API]: response(snapshot([row(slot)])) });
    await f.run({ trigger: "cron" });
    const code = slot === 0 ? "OK_OTHER_SLOT" : "OK_MATCH";
    f.advance(2 * MINUTE);
    await f.run({ trigger: "cron" });
    f.expect(code, 1, 0);
    assert.equal(f.calls.length, 5);
    assert.ok(f.logs.at(-1).endsWith("THROTTLED"));
    f.advance(28 * MINUTE);
    await f.run({ trigger: "cron" });
    f.expect(code, 2, 0);
  }
});

test("10-second debounce and in-flight trigger suppression", async () => {
  const f = fixture();
  await Promise.all([f.run(), f.run({}, false)]);
  f.expect("WOULD_WRITE", 1, 0);
  f.advance(9999);
  await f.run({}, false);
  f.advance(1);
  await f.run();
  f.expect("WOULD_WRITE", 2, 0);
});

test("Concord and rustls errors preserve safe Chinese hints without leaking input", async () => {
  for (const [message, expected] of [
    ["InvalidCertificate(Expired) " + API, "TLS 证书已过期"],
    ["invalid peer certificate: NotValidYet " + API, "TLS 证书尚未生效"],
    ["InvalidCertificate(ExpiredRevocationList) " + API, "TLS 证书验证失败"],
    ["TLS handshake timed out " + API, "TLS 握手超时"],
    ["all DNS requests failed: timed out " + API, "DNS 解析失败"],
    ["connection refused " + API, "连接被拒绝"],
    ["the request timed out " + API, "请求超时"]
  ]) {
    const f = fixture({ ["GET " + API]: { error: new Error(message) } });
    await f.run({ mode: "write" });
    f.expect("READ_FAILED", 1, 0);
    assert.ok(f.logs[0].endsWith(expected));
    assert.ok(f.notes[0].endsWith(expected));
  }
});

test("server error bodies cannot leak tokens and HTTP status still has a Chinese hint", async () => {
  const f = fixture({ ["GET " + API]: response("Rejected " + API, 403) });
  await f.run({ mode: "write" });
  f.expect("READ_FAILED", 1, 0);
  assert.ok(f.notes[0].endsWith("HTTP 403，请检查 token 和白名单权限"));
});
