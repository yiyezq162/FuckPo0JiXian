import assert from "node:assert/strict";
import { renderRemote } from "./render-remote.mjs";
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
const IPIP = "https://myip4.ipip.net/";
const DNSPOD = "http://ipv4.ddnspod.com";
const IPW = "https://4.ipw.cn";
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
    calls, notes, logs, mocks, storage,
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
        if (method === "POST" && !(JSON.parse(storage.get(KEY)).haltUntil >= now + HOURS_6)) {
          invalid.push("POST before persistent verification guard");
        }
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
      assert.ok(logs.some(line => line.startsWith("[po0-whitelist] " + new Date(now).toISOString() + " · ")));
      const output = JSON.stringify([notes, logs, [...storage]]);
      assert.ok(!/https?:|pgnfw_|\b(?:\d{1,3}\.){3}\d{1,3}\b|PRIVATE_MARKER/i.test(output), "diagnostic leak");
      for (const secret of [TOKEN, DEFAULT_ENDPOINT, CUSTOM_ENDPOINT]) assert.equal(output.includes(secret), false);
    },
    expect(code, gets, posts) {
      assert.equal(this.state().code, code);
      assert.equal(calls.filter(call => call === "GET " + baseUrl).length, gets);
      assert.equal(calls.filter(call => call.startsWith("POST ")).length, posts);
    }
  };
}

const local = moduleText("./po0-whitelist.sgmodule");
const fixturePin = "f".repeat(40);
const remote = renderRemote(local, fixturePin);
const published = moduleText("./po0-whitelist.legacy-16bf5e0.sgmodule");
const rollback = moduleText("./po0-whitelist.rollback-5032509.sgmodule");
const triggers = ["cron", "network-changed", "engine-started"];

// Model the two declaration namespaces independently, including saved values.
function render(text, saved = {}) {
  const values = new Map();
  const replace = (key, value, pattern) => {
    assert.ok(!values.has(key), "duplicate declaration");
    values.set(key, saved[key] ?? value);
    text = text.replaceAll(pattern, () => values.get(key));
  };
  for (const item of /^#!arguments=(.+)$/m.exec(text)[1].split(",")) {
    const i = item.indexOf(":");
    const key = item.slice(0, i);
    replace(key, item.slice(i + 1), "{{{" + key + "}}}");
  }
  for (const [, key, value] of text.matchAll(/^(\w+) = select,([^,]+)/gm)) {
    replace(key, value, "{" + key + "}");
  }
  const lines = text.split("\n").filter(line => line.startsWith("po0-"));
  assert.equal(lines.length, 3);
  return lines.map((line, index) => {
    assert.ok(!/[{}]/.test(line), "unresolved template");
    assert.ok(line.includes(index ? "type=event, event-name=" + triggers[index] + "," :
      'type=cron, cronexp="*/' + values.get("every") + ' * * * *"'));
    const argument = /, argument="([^"]+)"$/.exec(line)[1];
    assert.ok(argument.startsWith("trigger=" + triggers[index] + "&"));
    return argument;
  });
}

test("frozen legacy and rollback modules have three real pins, no release placeholders or floating code", () => {
  for (const text of [published, rollback]) {
    const pins = Array.from(text.matchAll(/script-path=https:\/\/cdn\.jsdelivr\.net\/gh\/yiyezq162\/FuckPo0JiXian@(5032509|[a-f0-9]{40})\/flclash-module\/po0-whitelist\.js,/g), m => m[1]);
    assert.equal(pins.length, 3);
    assert.equal(new Set(pins).size, 1);
    assert.equal(text.split("script-path=").length, 4);
    if (text === rollback) {
      assert.equal(pins[0], "5032509");
      assert.equal(text.split("argument={{{token}}}|{{{slot}}}|{{{endpoint}}}|{{{dry}}}").length, 4);
    } else {
      // The script commit keeps the previous public pin and its original DIRECT rule.
      const pin = pins[0];
      assert.ok(moduleText("./README.md").includes("`" + pin + "`"));
      const template = pin === "211e73599c3cc8ffeda9ac71019182653d571a35"
        ? local.replace("DOMAIN,myip4.ipip.net,DIRECT", "DOMAIN,myip.ipip.net,DIRECT") : local;
      assert.equal(text, renderRemote(template, pin));
    }
  }
});

test("renderer rejects short, floating and placeholder pins and incomplete templates", () => {
  for (const pin of ["", "main", "5032509", "__PO0_COMMIT__", "g".repeat(40)]) {
    assert.throws(() => renderRemote(local, pin));
  }
  assert.throws(() => renderRemote(local.replace("script-path=po0-whitelist.js", "script-path=other.js"), fixturePin));
});

test("local and generated remote have identical secure defaults, DIRECT rules and all three triggers", () => {
  const cdn = "https://cdn.jsdelivr.net/gh/yiyezq162/FuckPo0JiXian@" + fixturePin + "/flclash-module/po0-whitelist.js";
  assert.equal(remote, local.replaceAll("script-path=po0-whitelist.js", "script-path=" + cdn));
  assert.match(local, /^#!arguments=token:,slot:,endpoint:https:\/\/124\.221\.69\.228,forbid_slots:,dry:false$/m);
  for (const [key, value] of [["mode", "observe"], ["every", "2"], ["recheck", "30"]]) {
    assert.ok(local.includes(key + " = select," + value + ","));
  }
  assert.match(local, /^\[Rule\]\nIP-CIDR,124\.221\.69\.228\/32,DIRECT,no-resolve\nDOMAIN,myip4\.ipip\.net,DIRECT\nDOMAIN,ipv4\.ddnspod\.com,DIRECT\nDOMAIN,4\.ipw\.cn,DIRECT$/m);
  assert.doesNotMatch(local, /^\[MITM\]|pgnfw_[\w-]+/m);
  assert.match(local, /cronexp="\*\/\{every\} \* \* \* \*"/);
  for (const line of local.split("\n").filter(line => line.startsWith("po0-"))) {
    assert.ok(line.includes("script-path=po0-whitelist.js, timeout=60"));
    assert.ok(line.endsWith('&token={{{token}}}"'));
  }
  assert.deepEqual(render(local), render(remote));
});

test("5700X saved slot 2, every 1, mode write, no saved dry, all named templates and triggers", async () => {
  const saved = { slot: "2", every: "1", mode: "write", token: TOKEN };
  const route = "POST " + API + "/add?slot=2";
  for (const text of [local, remote, published]) {
    for (const [index, arg] of render(text, saved).entries()) {
      const f = fixture({ [route]: response(snapshot([row(2)])) });
      await f.run(arg);
      f.expect("WROTE", 1, 1);
      assert.equal(f.calls.at(-1), route);
      assert.equal(f.state().last.trigger, triggers[index]);
      assert.ok(f.logs[0].includes("槽位 2"));
      assert.ok(arg.includes("&every=1&") && arg.includes("&dry=false&"));
    }
    for (const settings of [{ mode: "observe" }, { dry: "true" }, { dry: "1" }]) {
      for (const arg of render(text, { ...saved, ...settings })) {
        const f = fixture();
        await f.run(arg);
        f.expect("WOULD_WRITE", 1, 0);
      }
    }
  }
  for (const arg of render(local, { token: TOKEN, slot: "0" })) {
    const f = fixture();
    await f.run(arg);
    f.expect("WOULD_WRITE", 1, 0);
    assert.ok(f.logs[0].includes("槽位 0"));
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
    token: CUSTOM_ENDPOINT + "/api/firewall/" + TOKEN + "/add?slot=4" });
  f.expect("WROTE", 1, 1);
  assert.equal(f.calls.at(-1), "POST " + api(CUSTOM_ENDPOINT) + "/add?slot=4");
  for (const query of ["?slot=2&mode=observe", "?slot=2", "?slot=4&dry=true", "?slot=4&mode=write"]) {
    const conflict = fixture({}, CUSTOM_ENDPOINT);
    await conflict.run({ mode: "write", token: api(CUSTOM_ENDPOINT) + "/add" + query }, false);
    assert.ok(conflict.state().code.startsWith("BLOCKED_"));
  }
});

test("named settings accept a bare token before the other arguments", async () => {
  const f = fixture();
  await f.run("token=" + TOKEN + "&slot=4&mode=write");
  f.expect("WROTE", 1, 1);
});

test("rendered module arguments preserve comma-separated protections", async () => {
  const [argument] = render(local, { mode: "write", slot: "4", forbid_slots: "2, 4", token: TOKEN });
  const f = fixture();
  await f.run(argument, false);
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

test("covered cron reads the current list every time, repeating probes at the original recheck deadline", async () => {
  for (const slot of [0, 4]) {
    const f = fixture({ ["GET " + API]: response(snapshot([row(slot)])) });
    await f.run({ trigger: "cron" });
    const code = slot === 0 ? "OK_OTHER_SLOT" : "OK_MATCH";
    f.advance(2 * MINUTE);
    await f.run({ trigger: "cron" });
    f.expect(code, 2, 0);
    assert.equal(f.calls.length, 4);
    assert.equal(f.state().verifiedAt, START);
    assert.ok(f.logs.at(-1).includes("本轮仅查询名单"));
    f.advance(28 * MINUTE);
    await f.run({ trigger: "cron" });
    f.expect(code, 3, 0);
    assert.equal(f.calls.length, 7);
    assert.equal(f.state().verifiedAt, START + 30 * MINUTE);
  }
});

test("same slot and network never reuse coverage across token, account link or endpoint changes", async () => {
  const otherToken = TOKEN + "_second";
  const next = API + "_second";
  for (const [settings, url] of [[{ token: otherToken }, next], [{ token: next }, next],
    [{ endpoint: CUSTOM_ENDPOINT }, api(CUSTOM_ENDPOINT)], [{ token: api(CUSTOM_ENDPOINT) }, api(CUSTOM_ENDPOINT)]]) {
    const f = fixture({ ["GET " + API]: response(snapshot([row(4)])), ["GET " + url]: response(snapshot([row(0)])) });
    await f.run({ trigger: "cron" });
    f.expect("OK_MATCH", 1, 0);
    f.advance(MINUTE);
    await f.run({ trigger: "cron", ...settings });
    f.expect("OK_OTHER_SLOT", 1, 0);
    assert.equal(f.calls.filter(call => call === "GET " + url).length, 1);
    assert.equal(f.state().verifiedAt, START);
    f.mocks.set("GET " + url, response(snapshot()));
    f.advance(MINUTE);
    await f.run({ trigger: "cron", ...settings });
    f.expect("WOULD_WRITE", 1, 0);
    assert.equal(f.calls.at(-1), "GET " + url);
    assert.equal(f.calls.filter(call => call === "GET " + IPIP).length, 2);
    assert.equal(f.calls.filter(call => call === "GET " + DNSPOD).length, 2);
  }
});

test("a fresh cron miss cannot authorize writes without fresh agreeing probes and pre-write GET", async () => {
  for (const mismatch of [true, false]) {
    const f = fixture({ ["GET " + API]: response(snapshot([row(4)])) });
    await f.run({ trigger: "cron", mode: "write" });
    f.advance(MINUTE);
    f.mocks.set("GET " + API, response(snapshot()));
    if (mismatch) f.mocks.set("GET " + DNSPOD, response("223.5.6.1"));
    await f.run({ trigger: "cron", mode: "write" });
    if (mismatch) f.expect("BLOCKED_PROBE_MISMATCH", 2, 0);
    else {
      f.expect("WROTE", 3, 1);
      assert.deepEqual(f.calls.slice(3).map(call => call === "GET " + API ? "read" :
        call.startsWith("POST ") ? "write" : "probe"), ["read", "probe", "probe", "read", "write"]);
    }
  }
});

test("fresh account reads surface errors and retain cross-account 429 and uncertain-write guards", async () => {
  const alt = api(CUSTOM_ENDPOINT);
  for (const status of [401, 429]) {
    const f = fixture({ ["GET " + API]: response(snapshot([row(4)])), ["GET " + alt]: response("", status) });
    await f.run({ trigger: "cron" });
    f.advance(MINUTE);
    await f.run({ trigger: "cron", endpoint: CUSTOM_ENDPOINT });
    f.expect(status === 429 ? "WAIT_429" : "READ_FAILED", 1, 0);
    f.advance(MINUTE);
    await f.run({ trigger: "cron", mode: "write" }, false);
  }
  const f = fixture({ ["POST " + API + "/add?slot=4"]: response("", 503), ["GET " + alt]: response(snapshot()) });
  await f.run({ trigger: "cron", mode: "write" });
  f.advance(5 * MINUTE);
  f.mocks.set("GET " + API, response(snapshot([row(4)])));
  await f.run({ trigger: "cron", mode: "write" });
  f.expect("OK_MATCH", 2, 1);
  f.advance(MINUTE);
  await f.run({ trigger: "cron", mode: "write", endpoint: CUSTOM_ENDPOINT });
  f.expect("HALTED", 2, 1);
  assert.equal(f.state().haltUntil, START + HOURS_6);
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

test("legacy four fields preserve explicit write, dry, slot 0 and fail closed on incomplete settings", async () => {
  for (const dry of ["false", "0", "true", "1"]) {
    const f = fixture();
    await f.run([TOKEN, "4", DEFAULT_ENDPOINT, dry].join("|"));
    const preview = dry === "true" || dry === "1";
    f.expect(preview ? "WOULD_WRITE" : "WROTE", 1, preview ? 0 : 1);
    assert.equal(f.state().last.trigger, "legacy");
  }
  const route = "POST " + API + "/add?slot=0";
  const f = fixture({ [route]: response(snapshot([row(0)])) });
  await f.run([TOKEN, "0", DEFAULT_ENDPOINT, "false"].join("|"));
  f.expect("WROTE", 1, 1);
  for (const tail of ["", "|", "|false|true", "|{{{dry}}}", "|FALSE&dry=1", "|off"]) {
    const f = fixture();
    await f.run([TOKEN, "4", DEFAULT_ENDPOINT].join("|") + tail, false);
    f.expect("BLOCKED_CONFIG", 0, 0);
  }
});

test("legacy slots are numeric only, FIFO needs named explicit write and dry off", async () => {
  for (const slot of ["", " ", "fifo", "FiFo", "%66ifo"]) {
    for (const dry of ["false", "0", "true"]) {
      const f = fixture();
      await f.run([TOKEN, slot, DEFAULT_ENDPOINT, dry].join("|"), false);
      f.expect("BLOCKED_SLOT", 0, 0);
    }
  }
  for (const slot of [0, 2]) {
    const route = "POST " + API + "/add?slot=" + slot;
    const f = fixture({ [route]: response(snapshot([row(slot)])) });
    await f.run([TOKEN, slot, DEFAULT_ENDPOINT, "false"].join("|"));
    f.expect("WROTE", 1, 1);
    assert.equal(f.calls.at(-1), route);
  }
  for (const settings of [{}, { mode: "observe" }, { mode: "write", dry: "true" }]) {
    const f = fixture();
    await f.run({ slot: "fifo", ...settings });
    f.expect("WOULD_WRITE", 1, 0);
  }
});

test("duplicates, injection, unresolved values, stray delimiters, bad escaping and invalid settings block dispatch", async () => {
  const [valid] = render(local, { mode: "write", token: TOKEN, slot: "4" });
  for (const arg of [
    ...["&dry=true", "&slot=2", "&mode=observe", "&", "&unknown=1", "&invalid", "&token=" + TOKEN].map(s => valid + s),
    ...["mode", "dry", "forbid_slots", "endpoint", "recheck", "slot", "trigger", "every", "token"].map(key =>
      valid.replace(new RegExp(key + "=[^&]*"), key + "={{{" + key + "}}}")),
    valid.replace("dry=false", "dry=%"), valid.replace("dry=false", "dry="),
    valid.replace("mode=write", "mode=WRITE"), valid.replace("every=2", "every=0"),
    valid.replace("recheck=30", "recheck=-1"), valid.replace("trigger=cron", "trigger=PRIVATE_MARKER"),
    valid.replace("forbid_slots=", "forbid_slots=4,,5"), valid.replace("slot=4", "slot=4%26mode=write"),
    valid.replace(TOKEN, "PRIVATE_MARKER"), valid.replace(TOKEN, ""), valid.replace("slot=4", "slot=4|true"),
    valid.replace(DEFAULT_ENDPOINT, "https://[::::]"), valid.replace(DEFAULT_ENDPOINT, "https://a..b"),
    valid.replace(DEFAULT_ENDPOINT, "https://999.1.2.3"), valid.replace(DEFAULT_ENDPOINT, ""),
    valid.replace(DEFAULT_ENDPOINT, CUSTOM_ENDPOINT).replace(TOKEN, API),
    valid.replace(TOKEN, API + "/add?slot=4&dry=1")
  ]) {
    const f = fixture();
    await f.run(arg, false);
    assert.ok(f.state().code.startsWith("BLOCKED_"));
    assert.equal(f.state().last.stage, "config");
  }
});

test("IPIP IPv6 stays blocked, retries after 1/2/5 minutes and retains diagnostics between attempts", async () => {
  const [cron] = render(local, { slot: "2", every: "1", mode: "write", token: TOKEN });
  const ipv6 = "2001:db8::1";
  const f = fixture({ ["GET " + IPIP]: response(geo(ipv6, "中国 PRIVATE_MARKER")) });
  let now = START;
  for (const minutes of [1, 2, 5, 5, 5, 5]) {
    await f.run(cron);
    assert.deepEqual(f.calls.slice(-2), ["GET https://myip4.ipip.net/", "GET " + DNSPOD]);
    f.expect("BLOCKED_EXIT_UNVERIFIED", 0, 0);
    const expected = { code: "BLOCKED_EXIT_UNVERIFIED", stage: "IPIP",
      cause: "未取得 IPv4，请检查 IPv6 出口", time: new Date(now).toISOString() };
    assert.deepEqual(f.state().lastFailure, expected);
    assert.equal(f.state().last.cause, expected.cause);
    now += minutes * MINUTE;
    assert.equal(f.state().nextTry, now);
    f.advance(minutes * MINUTE - 1);
    await f.run(cron, false);
    assert.equal(f.state().last.code, "BACKOFF");
    assert.equal(f.state().last.time, new Date(now - 1).toISOString());
    assert.equal(f.state().nextTry, now);
    assert.deepEqual(f.state().lastFailure, expected);
    f.advance(1);
  }
  assert.ok(!JSON.stringify([f.notes, f.logs, [...f.storage]]).includes(ipv6));
  assert.equal(f.notes.length, 1);
  f.mocks.set("GET " + IPIP, response(geo()));
  f.mocks.set("GET " + API, response(snapshot([row(2)])));
  await f.run(cron);
  f.expect("OK_MATCH", 1, 0);
  assert.equal(f.state().lastFailure, undefined);
  assert.equal(f.state().failures, 0);
});

test("plain probes require one complete IPv6 literal for a short retry, including fallback IPW", async () => {
  for (const value of ["2001:DB8:0:1:2:3:4:5", "::ffff:192.0.2.1", "2001:db8::"]) {
    for (const source of [DNSPOD, IPW]) {
      const f = fixture({ ["GET " + DNSPOD]: { error: new Error("connection reset") }, ["GET " + source]: response(value) });
      await f.run({ mode: "write" });
      f.expect("BLOCKED_EXIT_UNVERIFIED", 0, 0);
      assert.equal(f.state().lastFailure.stage, source === IPW ? "IPW" : "DNSPod");
      assert.equal(f.state().nextTry, START + MINUTE);
      assert.ok(!JSON.stringify([f.notes, f.logs, [...f.storage]]).includes(value));
    }
  }
  for (const value of ["error: PRIVATE_MARKER", "2001:db8::1 extra", "2001:db8::1 2001:db8::2",
    "bad:face", "1::2::3", ":::1", "12345::1", "1:2:3:4:5:6:7:8::", "1:2:3:4:5:6:7",
    "::ffff:300.0.0.1", "192.0.2.1:443", "[2001:db8::1]", "fe80::1%eth0"]) {
    for (const source of [IPIP, DNSPOD]) {
      const f = fixture({ ["GET " + source]: response(source === IPIP ? geo(value) : value) });
      await f.run({ mode: "write" });
      f.expect("BLOCKED_EXIT_UNVERIFIED", 0, 0);
      assert.equal(f.state().nextTry, START + 5 * MINUTE);
      assert.ok(!f.state().lastFailure.cause.includes("IPv6"));
    }
  }
});

test("an unproven old deadline stands and normal failures retain the shared count", async () => {
  const f = fixture({ ["GET " + IPIP]: response(geo("2001:db8::1")) });
  f.storage.set(KEY, JSON.stringify({ failures: 1, nextTry: START + 5 * MINUTE, code: "BLOCKED_EXIT_UNVERIFIED" }));
  f.advance(MINUTE);
  await f.run({}, false);
  assert.equal(f.state().nextTry, START + 5 * MINUTE);
  f.advance(4 * MINUTE);
  await f.run();
  assert.equal(f.state().nextTry, START + 7 * MINUTE);
  f.advance(2 * MINUTE);
  f.mocks.set("GET " + IPIP, { error: new Error("TLS handshake timed out " + API) });
  await f.run();
  assert.equal(f.state().nextTry, START + 27 * MINUTE);
});

test("only classified probe transport errors retry quickly, including an unavailable fallback", async () => {
  for (const source of [IPIP, IPW]) {
    const f = fixture(source === IPW ? { ["GET " + DNSPOD]: { error: new Error("connection reset") } } : {});
    let now = START;
    for (const [message, minutes] of [["connection reset", 1], ["the request timed out", 2],
      ["all DNS requests failed", 5], ["network is unreachable", 5], ["connection_interrupted", 5]]) {
      f.mocks.set("GET " + source, { error: new Error(message + " " + API) });
      await f.run({ mode: "write" });
      f.expect("BLOCKED_EXIT_UNVERIFIED", 0, 0);
      const last = f.state().lastFailure;
      assert.equal(last.stage, source === IPIP ? "IPIP" : "IPW");
      now += minutes * MINUTE;
      assert.equal(f.state().nextTry, now);
      f.advance(minutes * MINUTE - 1);
      await f.run({}, false);
      assert.deepEqual(f.state().lastFailure, last);
      f.advance(1);
    }
  }
});

test("a noneligible DNSPod failure vetoes a fast IPIP or IPW retry even on later ticks", async () => {
  for (const dns of [response("", 503), { error: new Error("TLS handshake timed out") },
    { error: new Error("connection refused") }, { error: new Error("PRIVATE_MARKER") },
    response("", 403), response("PRIVATE_MARKER"), response("10.0.0.1"), response("bad:face")]) {
    for (const source of [IPIP, IPW]) {
      if (source === IPW && !dns.error && dns.status < 500) continue;
      for (const reply of [{ error: new Error(source === IPIP ? "connection reset" : "the request timed out") },
        response(source === IPIP ? geo("2001:db8::1") : "2001:db8::1")]) {
        const f = fixture({ ["GET " + DNSPOD]: dns, ["GET " + source]: reply });
        await f.run({ mode: "write" });
        f.expect("BLOCKED_EXIT_UNVERIFIED", 0, 0);
        assert.equal(f.calls.length, source === IPIP ? 2 : 3);
        const last = f.state().lastFailure;
        assert.equal(last.stage, source === IPIP ? "IPIP+DNSPod" : "IPW");
        assert.equal(f.state().nextTry, START + 5 * MINUTE);
        for (const elapsed of [MINUTE, 4 * MINUTE - 1]) {
          f.advance(elapsed);
          await f.run({ trigger: "cron", mode: "write" }, false);
          assert.equal(f.state().last.code, "BACKOFF");
          assert.equal(f.state().nextTry, START + 5 * MINUTE);
          assert.deepEqual(f.state().lastFailure, last);
        }
      }
    }
  }
});

test("two eligible transport failures retry quickly, fallback 429 still takes precedence", async () => {
  const f = fixture({ ["GET " + IPIP]: { error: new Error("connection reset") },
    ["GET " + DNSPOD]: { error: new Error("the request timed out") } });
  await f.run();
  assert.equal(f.state().nextTry, START + MINUTE);
  const limited = fixture({ ["GET " + DNSPOD]: response("", 503),
    ["GET " + IPW]: response("", 429, { "Retry-After": "900" }) });
  await limited.run({ mode: "write" });
  limited.expect("WAIT_429", 0, 0);
  assert.equal(limited.state().notBefore, START + 15 * MINUTE);
  limited.advance(6 * MINUTE);
  await limited.run({ mode: "write" }, false);
});

test("non-mainland, mismatch, TLS, HTTP, Po0 and uncertain POST keep normal backoff", async () => {
  for (const [route, reply, code] of [
    ["GET " + IPIP, response(geo(IP, "美国")), "BLOCKED_NON_CN_EXIT"],
    ["GET " + IPIP, response(geo("2001:db8::1", "中国 香港")), "BLOCKED_EXIT_UNVERIFIED"],
    ["GET " + DNSPOD, response("223.5.6.18"), "BLOCKED_PROBE_MISMATCH"],
    ["GET " + API, response(snapshot([], "2001:db8::1")), "BLOCKED_EXIT_MISMATCH"],
    ["GET " + IPIP, { error: new Error("TLS handshake timed out") }, "BLOCKED_EXIT_UNVERIFIED"],
    ["GET " + IPIP, { error: new Error("InvalidCertificate(Expired)") }, "BLOCKED_EXIT_UNVERIFIED"],
    ["GET " + IPIP, { error: new Error("connection refused") }, "BLOCKED_EXIT_UNVERIFIED"],
    ["GET " + IPIP, { error: new Error("PRIVATE_MARKER") }, "BLOCKED_EXIT_UNVERIFIED"],
    ["GET " + IPIP, { status: 503, error: new Error("connection reset") }, "BLOCKED_EXIT_UNVERIFIED"],
    ["GET " + IPIP, response("connection reset", 408), "BLOCKED_EXIT_UNVERIFIED"],
    ["GET " + API, { error: new Error("all DNS requests failed") }, "READ_FAILED"],
    ["POST " + API + "/add?slot=4", { error: new Error("connection reset") }, "VERIFY_FAIL"],
    ["GET " + IPIP, response(geo("2001:db8::1"), 503), "BLOCKED_EXIT_UNVERIFIED"],
    ["POST " + API + "/add?slot=4", response("2001:db8::1", 503), "VERIFY_FAIL"]
  ]) {
    const f = fixture({ [route]: reply });
    await f.run({ mode: "write" });
    assert.equal(f.state().code, code);
    assert.equal(f.state().nextTry, START + 5 * MINUTE);
    if (code === "VERIFY_FAIL") assert.equal(f.state().haltUntil, START + HOURS_6);
    f.advance(MINUTE);
    await f.run({ mode: "write" }, false);
  }
});

test("concurrent 429 takes priority over fast probes and blocks every trigger", async () => {
  for (const reply of [response(geo("2001:db8::1")), { error: new Error("connection reset") }]) {
    const f = fixture({ ["GET " + IPIP]: reply, ["GET " + DNSPOD]: response("", 429, { "Retry-After": "600" }) });
    await f.run({ mode: "write" });
    f.expect("WAIT_429", 0, 0);
    assert.equal(f.state().notBefore, START + 10 * MINUTE);
    for (const trigger of triggers) {
      f.advance(2 * MINUTE);
      await f.run({ mode: "write", trigger }, false);
      assert.equal(f.state().last.code, "WAIT_429");
    }
  }
});

const pending = {
  code: "BLOCKED_EXIT_UNVERIFIED", failures: 5, nextTry: START + 60 * MINUTE, lastStart: START - 1000,
  lastFailure: { code: "BLOCKED_EXIT_UNVERIFIED", stage: "IPIP", cause: "连接中断", time: new Date(START).toISOString() },
  last: { code: "BACKOFF", stage: "schedule" }, haltUntil: START + HOURS_6
};

test("upgrade caps only legacy IPIP connection interruptions, including a delayed tick with a POST guard", async () => {
  for (const [failures, old, delay] of [[1, 5, 1], [2, 10, 2], [3, 20, 5], [5, 60, 5]]) {
    const f = fixture();
    const lastFailure = { ...pending.lastFailure, time: new Date(START + 1).toISOString() };
    f.storage.set(KEY, JSON.stringify({ ...pending, failures, nextTry: START + old * MINUTE, lastFailure }));
    f.advance(delay * MINUTE);
    await f.run({}, false);
    assert.equal(f.state().nextTry, START + 1 + delay * MINUTE);
    assert.equal(f.state().failures, failures);
    assert.deepEqual(f.state().lastFailure, lastFailure);
    f.advance(1);
    await f.run({ mode: "write" });
    f.expect("HALTED", 1, 0);
    assert.equal(f.state().haltUntil, pending.haltUntil);
  }
  const f = fixture({ ["GET " + IPIP]: { error: new Error("connection reset") } });
  f.storage.set(KEY, JSON.stringify(pending));
  f.advance(8 * MINUTE);
  await f.run({ trigger: "engine-started", mode: "write" });
  assert.equal(f.calls.length, 2);
  assert.equal(f.state().nextTry, START + 13 * MINUTE);
  assert.equal(f.state().haltUntil, pending.haltUntil);
});

test("upgrade leaves busy, 429, unrelated, ambiguous and stale deadlines alone", async () => {
  const later = START + 10 * MINUTE;
  for (const changes of [
    { busyUntil: later }, { notBefore: later }, { code: "VERIFY_FAIL" }, { code: "WAIT_429" },
    { lastStart: START + MINUTE }, { lastStart: undefined }, { failures: 2 }, { lastFailure: null },
    ...[{ stage: "read" }, { stage: "IPW" }, { code: "READ_FAILED" }, { cause: "TLS 握手超时" },
      { stage: "IPIP+DNSPod" }, { cause: "未取得 IPv4，请检查 IPv6 出口" }, { cause: "请求超时" },
      { cause: "DNS 解析失败" }, { cause: "网络或主机不可达，请检查当前网络" },
      { cause: "HTTP 503，服务端或网关异常" }, { cause: "连接中断?" }, { time: "bad" },
      { time: new Date(START - MINUTE).toISOString() }, { time: new Date(later).toISOString() }]
      .map(fields => ({ lastFailure: { ...pending.lastFailure, ...fields } }))
  ]) {
    const f = fixture();
    const initial = { ...pending, ...changes };
    f.storage.set(KEY, JSON.stringify(initial));
    f.advance(6 * MINUTE);
    await f.run({ mode: "write" }, false);
    const state = f.state();
    for (const key of ["code", "nextTry", "notBefore", "haltUntil", "failures", "lastFailure"]) {
      assert.deepEqual(state[key], initial[key]);
    }
    if (initial.busyUntil) assert.deepEqual(state, initial);
  }
});

test("old v2 backoff needs no failure record and the next failure replaces its predecessor", async () => {
  const f = fixture({ ["GET " + IPIP]: { error: new Error("all DNS requests failed " + API) } });
  f.storage.set(KEY, JSON.stringify({ code: "READ_FAILED", nextTry: START + MINUTE, failures: 1 }));
  await f.run({}, false);
  assert.equal(f.state().last.code, "BACKOFF");
  assert.equal(f.state().lastFailure, undefined);
  f.advance(MINUTE);
  await f.run();
  assert.equal(f.state().lastFailure.cause, "DNS 解析失败");
  assert.equal(f.state().nextTry, START + 3 * MINUTE);
  f.advance(2 * MINUTE);
  f.mocks.set("GET " + IPIP, response(geo()));
  f.mocks.set("GET " + API, response("PRIVATE_MARKER", 403));
  await f.run();
  assert.deepEqual(f.state().lastFailure, { code: "READ_FAILED", stage: "read",
    cause: "HTTP 403，请检查 token 和白名单权限", time: new Date(START + 3 * MINUTE).toISOString() });
});

test("IPIP punctuation, BOM and spacing variants still require one public mainland exit", async () => {
  for (const body of ["\ufeff当前IP: " + IP + "，来自：中国 浙江\r\n", "当前 IP：" + IP + "来自于: 中国 浙江"]) {
    const f = fixture({ ["GET " + IPIP]: response(body) });
    await f.run({ mode: "write" });
    f.expect("WROTE", 1, 1);
  }
  for (const body of [geo() + " " + geo(), geo() + " " + IP, "<html>" + geo() + "</html>",
    geo("2001:db8::1"), geo("127.0.0.1"), geo(IP, "中国 臺灣"), "PRIVATE_MARKER " + API, "当前 IP：" + IP]) {
    const f = fixture({ ["GET " + IPIP]: response(body) });
    await f.run({ mode: "write" });
    assert.ok(f.state().code.startsWith("BLOCKED_"));
    assert.equal(f.calls.length, 2);
    assert.equal(f.state().last.stage, "IPIP");
  }
});

test("IPW replaces only an unavailable DNSPod, never disagreement or invalid IPv4", async () => {
  for (const dns of [{ error: new Error("the request timed out " + API) }, response("PRIVATE_MARKER", 502)]) {
    for (const [ipw, code] of [[response(IP), "WROTE"], [response("223.5.6.1"), "BLOCKED_PROBE_MISMATCH"],
      [response("PRIVATE_MARKER"), "BLOCKED_EXIT_UNVERIFIED"], [response("", 429), "WAIT_429"],
      [{ error: new Error("PRIVATE_MARKER " + API) }, "BLOCKED_EXIT_UNVERIFIED"]]) {
      const f = fixture({ ["GET " + DNSPOD]: dns, ["GET " + IPW]: ipw });
      await f.run({ mode: "write" });
      f.expect(code, code === "WROTE" ? 1 : 0, code === "WROTE" ? 1 : 0);
      assert.ok(f.logs[0].includes("DNSPod") && f.logs[0].includes("IPW"));
    }
  }
  for (const [source, reply] of [[DNSPOD, response("", 429)], [DNSPOD, response("PRIVATE_MARKER", 301)],
    [DNSPOD, response("223.5.6.1")], [DNSPOD, response("10.0.0.1")], [IPIP, response("", 503)],
    [IPIP, { error: new Error("all DNS requests failed " + API) }]]) {
    const f = fixture({ ["GET " + source]: reply });
    await f.run({ mode: "write" });
    assert.equal(f.calls.length, 2);
    assert.equal(f.state().last.stage, source === DNSPOD ? "DNSPod" : "IPIP");
    assert.ok(f.state().last.cause);
  }
});

test("uncertain POST and lost responses reconcile by GET without duplicate POST", async () => {
  for (const lost of [{ error: new Error("the request timed out " + API) }, response("PRIVATE_MARKER", 503),
    response("PRIVATE_MARKER", 408), response("PRIVATE_MARKER"), response(snapshot([row(4)]), 302)]) {
    const f = fixture({ ["POST " + API + "/add?slot=4"]: lost });
    await f.run({ mode: "write" });
    f.expect("VERIFY_FAIL", 1, 1);
    assert.equal(f.state().haltUntil, START + HOURS_6);
    assert.equal(f.state().last.stage, lost.status === 200 ? "verify" : "post");
    f.advance(5 * MINUTE);
    await f.run({ mode: "write" });
    f.expect("HALTED", 2, 1);
    f.mocks.set("GET " + API, response(snapshot([row(4)])));
    f.advance(MINUTE);
    await f.run({ mode: "write" });
    f.expect("OK_MATCH", 3, 1);
  }
});

test("every skip is logged with time, trigger, stage and cause without changing the active lock or result", async () => {
  const f = fixture({ ["GET " + IPIP]: response("PRIVATE_MARKER") });
  await Promise.all([f.run(), f.run({ trigger: "engine-started" }, false)]);
  assert.ok(f.logs[0].includes("engine-started · schedule") && f.logs[0].includes("BUSY"));
  f.advance(MINUTE);
  await f.run({ trigger: "cron" }, false);
  f.expect("BLOCKED_EXIT_UNVERIFIED", 0, 0);
  assert.equal(f.state().last.code, "BACKOFF");
  assert.equal(f.state().last.trigger, "cron");
  assert.equal(f.state().last.time, new Date(START + MINUTE).toISOString());
  assert.equal(f.logs.length, 3);
  assert.equal(f.notes.length, 1);
  const next = fixture();
  await next.run();
  await next.run({}, false);
  assert.equal(next.state().last.code, "DEBOUNCED");
  assert.ok(next.state().last.cause);
});

test("bad state does not dispatch, and old v2 cooldown survives upgrade without retaining literal network", async () => {
  const f = fixture();
  for (const bad of ["{", "[]", "null"]) {
    f.storage.set(KEY, bad);
    await f.run({ mode: "write" }, false);
    assert.ok(f.logs.at(-1).includes("state") && f.logs.at(-1).includes("SCRIPT_ERROR"));
  }
  f.storage.set(KEY, JSON.stringify({ lastC24: NET, haltUntil: START + HOURS_6 }));
  await f.run({ mode: "write" });
  f.expect("HALTED", 1, 0);
});

test("coincident rendered write triggers share one POST, then reconcile through GET", async () => {
  const args = render(local, { mode: "write", slot: "2", every: "1", token: TOKEN });
  const route = "POST " + API + "/add?slot=2";
  const f = fixture({ [route]: response(snapshot([row(2)])) });
  await Promise.all(args.map((arg, index) => f.run(arg, index === 0)));
  f.expect("WROTE", 1, 1);
  assert.equal(f.logs.filter(line => line.includes("BUSY")).length, 2);
  f.advance(MINUTE);
  f.mocks.set("GET " + API, response(snapshot([row(2)])));
  await f.run(args[0]);
  f.expect("OK_MATCH", 2, 1);
});

test("write guard storage failure prevents dispatch even after successful exit and read", async () => {
  const f = fixture();
  const save = f.storage.set.bind(f.storage);
  f.storage.set = (key, value) => {
    if (JSON.parse(value).haltUntil) throw new Error("PRIVATE_MARKER " + API);
    return save(key, value);
  };
  await f.run({ mode: "write" });
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls.at(-1), "GET " + API);
  assert.ok(f.logs.at(-1).includes("SCRIPT_ERROR"));
});
