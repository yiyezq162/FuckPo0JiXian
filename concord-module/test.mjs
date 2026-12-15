import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Script } from "node:vm";
import { renderRemote } from "./render-remote.mjs";

const read = file => readFileSync(new URL(file, import.meta.url), "utf8");
const script = new Script(read("po0.js"), { filename: "po0.js" });
const token = "pgnfw_" + "synthetic";
const base = "https://124.221.69.228/api/firewall/" + token;
const epoch = Date.UTC(2026, 0, 1);
const absent = { enabled: true, currentIp: "203.0.113.8", whitelist: [] };
const covered = { ...absent, whitelist: [{ ip: "203.0.113.0/24", slot: 0 }] };
const ok = data => ({ body: JSON.stringify(data) });
const offline = { error: "untrusted " + base };

// Independent script contexts share only the store and a deterministic clock.
// Requests consume synthetic replies. Nothing in the VM has network access.
function host(...replies) {
  const store = new Map(), queue = [], calls = [], notices = [], output = [], finished = [];
  let now = 0;
  const later = (fn, ms) => queue.push({ at: now + ms, fn });
  function http(method) {
    return (options, cb) => {
      calls.push({ method, at: now, options });
      const next = replies.shift();
      const reply = typeof next === "function" ? next(now) : next;
      if (!reply) return;
      if (reply.throws) throw Error(offline.error);
      const { error, status = 200, headers = {}, body, ms = 0 } = reply;
      later(() => cb(error, error ? undefined : { status, headers }, body), ms);
    };
  }
  const running = new Set();
  function start(name = "network-changed", argument = token, skipRunning = false) {
    if (skipRunning && running.has(name)) return false;
    running.add(name);
    const i = finished.push(0) - 1;
    script.runInNewContext({
      $argument: argument,
      ...(name === "cron" ? { $cronexp: "*/30 * * * * *" } : { $event: { name } }),
      Date: class extends Date { static now() { return epoch + now; } },
      setTimeout: later,
      $persistentStore: {
        read: k => store.get(k) ?? null,
        write: (v, k) => { store.set(k, v); return true; }
      },
      $httpClient: { get: http("GET"), post: http("POST") },
      $notification: { post: (...args) => notices.push(args.join(" ")) },
      console: new Proxy({}, { get: () => (...args) => output.push(args) }),
      $done: (...args) => { running.delete(name); finished[i]++; output.push(...args); }
    }, { timeout: 500 });
    return true;
  }
  async function advance(to = Infinity) {
    await setImmediate();
    for (let n = 0; queue.length; n++) {
      assert.ok(n < 30, "unbounded work");
      queue.sort((a, b) => a.at - b.at);
      if (queue[0].at > to) break;
      const task = queue.shift();
      now = task.at;
      task.fn();
      await setImmediate();
    }
    if (to !== Infinity) now = to;
  }
  async function check(expected, slot = null) {
    await advance();
    assert.equal(calls.map(c => c.method).join(" "), expected);
    assert.equal(replies.length, 0);
    assert.deepEqual(finished, finished.map(() => 1));
    for (const { method, options } of calls) {
      const add = slot === null ? "/add" : "/add?slot=" + slot;
      assert.ok(options.url === base + (method === "GET" ? "" : add));
      assert.equal(options["auto-redirect"], false);
      assert.equal(options.insecure, false);
      assert.equal(options.timeout, 3);
      assert.equal(options.body, undefined);
      assert.ok(!JSON.stringify(options.headers).includes(token));
    }
    assert.equal(output.length, 0);
    const publicData = JSON.stringify([notices, [...store]]);
    for (const value of [token, "https:", "untrusted", "203.0.113"]) assert.ok(!publicData.includes(value));
  }
  return { start, advance, check, notices, calls, store };
}

test("local attachment, single token, DIRECT, no decryption, two events and six-field cron", () => {
  const manifest = read("po0.sgmodule");
  assert.deepEqual(manifest.match(/^#!arguments=.*$/gm), ["#!arguments=token:,slot:auto"]);
  assert.doesNotMatch(manifest, /https?:|pgnfw_/i);
  const lines = manifest.split(/\r?\n/).filter(l => l && !l.startsWith("#"));
  assert.deepEqual(lines.splice(0, 3), ["[Rule]", "IP-CIDR,124.221.69.228/32,DIRECT,no-resolve", "[Script]"]);
  const names = new Set();
  const triggers = lines.map(line => {
    const [name, params] = line.split(" = ");
    names.add(name);
    const fields = params.split(",");
    assert.deepEqual(fields.slice(2), ["script-path=po0.js", 'argument="{{{token}}}|{{{slot}}}"', "timeout=21"]);
    return fields.slice(0, 2).join(",");
  });
  assert.equal(names.size, 3);
  assert.deepEqual(triggers, ["type=event,event-name=network-changed", "type=event,event-name=engine-started",
    'type=cron,cronexp="*/30 * * * * *"']);
});

test("reject placeholders, inline slots, lists and path/query injection before HTTP", async () => {
  const h = host();
  for (const value of [null, {}, "", "{{{token}}}", "pgnfw_", token + "@0", token + ",x", token + "/x", token + "?slot=1"])
    h.start("cron", value);
  await h.check("");
});

const arg = slot => token + "|" + slot;
const entry = (slot, ip = "203.0.113.0/24") => ({ ip, slot });
const fixed = (...whitelist) => ({ ...absent, limit: 5, whitelist });

// No Git writes: model the three pinned blobs using the actual workspace bytes.
const pin = "1234567890abcdef".repeat(2) + "12345678";
const blobs = new Map(["po0.js", "po0.sgmodule", "render-remote.mjs"].map(file =>
  [pin + ":concord-module/" + file, Buffer.from(read(file))]));
const catFile = (type, ref) => type === "-t" && ref === pin ? Buffer.from("commit\n") : blobs.get(ref);
const remote = renderRemote(pin, catFile);

test("remote output is deterministic and strictly bound to the commit, script and templates", () => {
  assert.equal(renderRemote(pin, catFile), remote);
  for (const bad of ["main", pin.slice(1), pin + "a", "z".repeat(40)]) assert.throws(() => renderRemote(bad, catFile));
  assert.throws(() => renderRemote(pin, () => Buffer.from("tree")));
  for (const path of blobs.keys())
    assert.throws(() => renderRemote(pin, (type, ref) => ref === path ? Buffer.from("changed") : catFile(type, ref)));
  const cdn = "https://cdn.jsdelivr.net/gh/yiyezq162/FuckPo0JiXian@" + pin + "/concord-module/po0.js";
  assert.deepEqual([...remote.matchAll(/script-path=([^,\n]+)/g)].map(m => m[1]), [cdn, cdn, cdn]);
  assert.match(remote, /^#!name=Po0 自动加白$/m);
  assert.match(remote, /^po0-check = type=cron,cronexp="\*\/30 \* \* \* \* \*",/m);
  assert.match(remote, /^po0-on-network = type=event,event-name=network-changed,/m);
  assert.match(remote, /^po0-on-start = type=event,event-name=engine-started,/m);
  assert.match(remote, /\[Rule\]\nIP-CIDR,124\.221\.69\.228\/32,DIRECT,no-resolve\n\n\[Script\]/);
});

// Substitute the actual remote defaults and saved values into all three entries.
function remoteArg(saved = {}) {
  const defs = remote.match(/^#!arguments=(.+)$/m)[1].split(",");
  const values = Object.fromEntries(defs.map(d => [d.slice(0, d.indexOf(":")), d.slice(d.indexOf(":") + 1)]));
  values.mode = remote.match(/^mode = select,([^,]+),write,/m)[1];
  Object.assign(values, { token }, saved);
  const args = [...remote.matchAll(/argument="([^"]+)"/g)].map(m =>
    m[1].replace(/\{\{\{(\w+)\}\}\}/g, (_, k) => values[k]).replace("{mode}", values.mode));
  assert.ok(args.length === 3 && args.every(a => a === args[0]));
  return args[0];
}

test("remote defaults, saved observe and both dry values stay read-only even on promotion", async () => {
  for (const saved of [{}, { mode: "observe", dry: "false", slot: "2" },
    { mode: "write", dry: "true", slot: "auto" }, { mode: "write", dry: "1", slot: "0" }]) {
    const h = host(ok(fixed()), ok(fixed(entry(null))));
    h.start("cron", remoteArg(saved));
    await h.advance();
    h.start("engine-started", remoteArg(saved));
    await h.check("GET GET");
  }
});

test("saved remote write without a stored slot never enables rotation on update", async () => {
  assert.match(remote, /^#!arguments=token:,slot:,endpoint:/m);
  const h = host();
  h.start("engine-started", remoteArg({ mode: "write" }));
  h.start("network-changed", remoteArg({ mode: "write", slot: "" }));
  h.start("cron", remoteArg({ mode: "write" }));
  await h.check("");
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0], /slot.*0.*auto.*fifo/);
});

test("remote explicit write preserves fixed 0/2 and slotless auto/fifo with network follow-up", async () => {
  for (const slot of ["0", "2", "auto", "fifo"]) {
    const target = Number.isInteger(+slot) ? +slot : null;
    const h = host(ok(fixed(entry(3))), ok(fixed()), ok(fixed(entry(target))));
    h.start("network-changed", remoteArg({ mode: "write", dry: "false", slot }));
    await h.check("GET GET POST", target);
    assert.deepEqual(h.calls.map(c => c.at), [0, 1000, 1000]);
  }
});

test("remote unsupported settings, unresolved fields and malformed arguments have no fallback", async () => {
  const h = host();
  for (const bad of [{ endpoint: "https://example.invalid" }, { endpoint: "" }, { forbid_slots: "0" },
    { forbid_slots: "1|2" }, { forbid_slots: "1,2" }, { mode: "{mode}" }, { dry: "{{{dry}}}" }, { dry: "0" },
    { slot: "01" }, { slot: "{{{slot}}}" }, { token: "{{{token}}}" }, { token: base }])
    h.start("cron", remoteArg({ mode: "write", slot: "2", ...bad }));
  h.start("cron", "remote|write|false");
  await h.check("");
  assert.equal(h.notices.length, 1);
});

test("remote read-only event cancels an in-flight write decision for the same slot", async () => {
  const h = host({ ...ok(fixed()), ms: 200 });
  h.start("cron", remoteArg({ mode: "write", slot: "2" }));
  await h.advance(100);
  h.start("network-changed", remoteArg({ mode: "observe", slot: "2" }));
  await h.check("GET");
});

test("auto and legacy plain token keep slotless behavior without limit or slot metadata", async () => {
  for (const value of [token, arg("auto")]) {
    const h = host(ok(absent), ok({ ...covered, whitelist: ["203.0.113.1"] }));
    h.start("cron", value);
    await h.check("GET POST");
    assert.match(h.notices[0], /加入/);
  }
});

test("explicit invalid slot never becomes auto", async () => {
  const h = host();
  for (const value of ["", " ", " 0", "0 ", "00", "01", "-1", "+1", "1.0", "1e1", "0x2", "AUTO",
    "null", "{{{slot}}}", "1|", "|auto", "auto|0", "0&slot=2", "9007199254740992"])
    h.start("cron", arg(value));
  await h.check("");
});

test("GET limit is authoritative, including zero-based maximum and larger capacities", async () => {
  for (const limit of [1, 5, 12]) {
    const slot = limit - 1;
    const h = host(ok({ ...absent, limit }), ok({ currentIp: "203.0.113.0/24", whitelist: [entry(slot)] }));
    h.start("engine-started", arg(slot));
    await h.check("GET POST", slot);
    assert.match(h.notices[0], /加入/);
  }
  for (const limit of [undefined, null, 0, -1, 1, 2, 2.5, "5", true, 2 ** 53]) {
    const h = host(ok({ ...absent, limit }));
    h.start("cron", arg(2));
    await h.check("GET");
    assert.equal(h.notices.length, 1);
    if (limit === 1 || limit === 2) assert.match(h.notices[0], /范围/);
  }
});

test("preserve requested and other fixed coverage, even with another subnet in the target", async () => {
  for (const position of [0, 3]) {
    const data = fixed(entry(position), entry(position === 0 ? 3 : 0, "192.0.2.1"));
    const h = host(ok(data), ok(data));
    h.start("network-changed", arg(0));
    await h.check("GET GET");
    assert.equal(h.notices.length, 0);
  }
});

test("promote explicit null or replace an occupied target, never move another fixed subnet", async () => {
  const previous = entry(0, "192.0.2.9");
  for (const data of [fixed(entry(null)), fixed(previous), fixed(previous, entry(null))]) {
    const h = host(ok(data), ok(fixed(entry(0))));
    h.start("cron", arg(0));
    await h.check("GET POST", 0);
    assert.match(h.notices[0], /加入/);
  }
  const h = host(ok(fixed(entry(null))), ok(fixed(entry(3))));
  h.start("network-changed", arg(0));
  await h.check("GET GET");
  assert.equal(h.calls[1].at, 1000);
});

test("missing, malformed and conflicting whitelist slots block fixed writes", async () => {
  const other = "192.0.2.1";
  for (const rows of [[other], [{ ip: other }], [{ ip: absent.currentIp }], [entry(null), entry(1)],
    [entry(0), entry(1)], [entry(0, other), entry(0, "198.51.100.1")],
    ...["0", "", false, -1, 0.5, 5, 2 ** 53].map(s => [entry(s, other)])]) {
    const h = host(ok(fixed(...rows)));
    h.start("cron", arg(0));
    await h.check("GET");
    assert.match(h.notices[0], /格式/);
  }
});

test("fixed POST must cover its own currentIp in the requested slot", async () => {
  const moved = { ...fixed(entry(0, "192.0.2.0/24")), currentIp: "192.0.2.10" };
  const h = host(ok(fixed()), ok(moved));
  h.start("cron", arg(0));
  await h.check("GET POST", 0);
  assert.match(h.notices[0], /加入/);
  for (const reply of [offline, { status: 503 }, { body: "untrusted" }, ok(fixed()), ok(fixed(entry(null))),
    ok(fixed(entry(3))), ok(fixed(entry(0), entry(1))), ok(fixed({ ip: absent.currentIp })),
    ok({ ...fixed(entry(0)), limit: 0 }), ok({ ...moved, currentIp: absent.currentIp })]) {
    const run = host(ok(fixed()), reply, ok(fixed()));
    run.start("cron", arg(0));
    await run.check("GET POST GET", 0);
    assert.ok(run.notices.every(message => !message.includes("加入")));
  }
});

test("fixed 403 pauses across events without fallback or repeated notification", async () => {
  const denied = { status: 403, body: offline.error };
  const h = host(ok(fixed()), denied, ok(fixed()), denied);
  h.start("cron", arg(1));
  await h.advance(299999);
  h.start("network-changed", arg(1));
  await h.advance(300000);
  h.start("cron", arg(1));
  await h.check("GET POST GET POST", 1);
  assert.equal(h.calls[2].at, 300000);
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0], /槽位/);
});

test("overlapping events never downgrade a fixed request or reuse the previous limit", async () => {
  const run = host({ ...ok(fixed()), ms: 200 }, ok(fixed()), ok(fixed(entry(0))));
  run.start("cron", arg(0));
  await run.advance(100);
  run.start("network-changed", arg(0));
  await run.check("GET GET POST", 0);
  assert.equal(run.notices.length, 1);
  const h = host({ ...ok(fixed()), ms: 200 }, ok({ ...fixed(), limit: 2 }));
  h.start("cron", arg(2));
  await h.advance(100);
  h.start("network-changed", arg(2));
  await h.check("GET GET");
});

test("overlapping changes to slot settings defer writes to the next independent trigger", async () => {
  for (const [first, next] of [[arg(0), token], [arg("auto"), arg(0)], [arg(4), arg(0)]]) {
    const h = host({ ...ok(fixed()), ms: 200 }, ok(fixed()), ok(fixed(entry(0))));
    h.start("cron", first);
    await h.advance(100);
    h.start("network-changed", next);
    await h.advance(30000);
    assert.equal(h.calls.length, 1);
    h.start("cron", arg(0));
    await h.check("GET GET POST", 0);
  }
});

test("event during a fixed POST cannot cause stale success or a second write", async () => {
  const h = host(ok(fixed()), { ...ok(fixed(entry(0))), ms: 200 }, ok(fixed(entry(null))));
  h.start("cron", arg(0));
  await h.advance(100);
  h.start("network-changed", arg(0));
  await h.check("GET POST GET", 0);
  assert.equal(h.notices.length, 0);
});

test("bare and CIDR currentIp, string and object whitelist, including zero and 255", async () => {
  for (const currentIp of ["203.0.113.0/24", "203.0.113.255"]) {
    for (const entry of [{ ip: "203.0.113.0/24" }, "203.0.113.1"]) {
      const h = host(ok({ ...absent, currentIp, whitelist: [entry] }));
      h.start("cron");
      await h.check("GET");
      assert.equal(h.notices.length, 0);
    }
  }
});

test("covered network event rechecks after a skipped signal, whether the route switches or stays", async () => {
  for (const changed of [false, true]) {
    const switched = { ...covered, currentIp: "192.0.2.9" };
    const route = now => ok(changed && now >= 400 ? switched : covered);
    const added = ok({ ...switched, whitelist: ["192.0.2.0/24"] });
    const h = host({ ...route(0), ms: 120 }, route, ...(changed ? [added] : []));
    h.start();
    await h.advance(400);
    assert.equal(h.start("network-changed", token, true), false);
    await h.check(changed ? "GET GET POST" : "GET GET");
    assert.deepEqual(h.calls.map(c => c.at), changed ? [0, 1120, 1120] : [0, 1120]);
  }
});

test("no follow-up on covered startup or cron, no delay on network miss", async () => {
  const h = host(ok(covered), ok(covered), { ...ok(absent), ms: 120 }, ok(covered));
  for (const name of ["engine-started", "cron", "network-changed"]) {
    h.start(name);
    await h.advance();
  }
  await h.check("GET GET GET POST");
  assert.deepEqual(h.calls.map(c => c.at), [0, 0, 0, 120]);
});

test("immediate GET, full list left to server eviction, verify POST against its own currentIp", async () => {
  const whitelist = Array.from({ length: 5 }, (_, i) => ({ ip: "203.0." + i + ".0/24", slot: i }));
  for (const currentIp of ["192.0.2.0/24", "192.0.2.12"]) {
    const h = host(ok({ ...absent, currentIp: "203.0.113.0/24", whitelist }),
      ok({ currentIp, whitelist: [{ ip: "192.0.2.77" }] }));
    h.start("engine-started");
    assert.equal(h.calls.length, 1);
    await h.check("GET POST");
    assert.match(h.notices[0], /加入/);
  }
});

test("malformed or ambiguous GET cannot authorize a POST", async () => {
  const invalid = [null, "203.0.113", "203.0.113.256", "203.0.113.1/16", "203.0.113.01",
    "203.0.113.0/24/24", "::1", "a.0.113.1", "203.0.113.-1", 123];
  const replies = [{ body: "untrusted" }, ok(null), ok({ ...absent, enabled: 1 }),
    ok({ ...absent, error: "untrusted" }), ok({ ...absent, whitelist: null }),
    ...invalid.flatMap(ip => [ok({ ...absent, currentIp: ip }), ok({ ...absent, whitelist: [{ ip }] })])];
  for (const reply of replies) {
    const h = host(reply, reply);
    h.start();
    await h.advance();
    h.start("cron");
    await h.check("GET GET");
    assert.equal(h.notices.length, 1);
    assert.match(h.notices[0], /格式/);
  }
});

test("bounded transition retries even for synchronous failures", async () => {
  for (const reply of [offline, { throws: true }, { status: 408 }, { status: 400, body: "" }, { status: 502 }]) {
    const h = host(reply, reply, reply);
    h.start();
    await h.check("GET GET GET");
    assert.deepEqual(h.calls.map(c => c.at), [0, 1000, 3000]);
  }
  const h = host(offline, ok(absent), ok(covered));
  h.start();
  await h.check("GET GET POST");
  assert.equal(h.calls[2].at, 1000);
});

test("never follow redirects or treat HTTP errors as valid observations", async () => {
  for (const status of [301, 307, 308, 400, 422]) {
    const h = host({ status, ...ok(absent) });
    h.start();
    await h.check("GET");
  }
});

test("uncertain or mismatched POST must be reobserved before any second write", async () => {
  for (const reply of [offline, { status: 500 }, { body: "untrusted" }, ok(absent),
    ok({ ...covered, currentIp: "192.0.2.0/24" }), ok({ ...covered, currentIp: "bad" })]) {
    const h = host(ok(absent), reply, ok(covered));
    h.start();
    await h.check("GET POST GET");
    assert.equal(h.notices.length, 0);
  }
  const h = host(ok(absent), offline, ok(absent), offline, ok(absent));
  h.start();
  await h.check("GET POST GET POST GET");
  assert.equal(h.notices.length, 0);
});

test("worst-case request budget and persistent invalid POST response", async () => {
  const slow = { ...ok(absent), ms: 3000 };
  const bad = { body: "untrusted", ms: 3000 };
  const h = host(slow, bad, slow, bad, slow);
  h.start();
  await h.check("GET POST GET POST GET");
  assert.deepEqual(h.calls.map(c => c.at), [0, 3000, 7000, 10000, 15000]);
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0], /格式/);
});

test("repeated verified additions only notify once until a healthy check", async () => {
  const h = host(ok(absent), ok(covered), ok(absent), ok(covered), ok(covered), ok(absent), ok(covered));
  for (let i = 0; i < 4; i++) {
    h.start("cron");
    await h.advance();
  }
  await h.check("GET POST GET POST GET GET POST");
  assert.equal(h.notices.length, 2);
  assert.ok(h.notices.every(n => n.includes("加入")));
});

test("429 and 503 cooldown survives events, including delta and HTTP-date Retry-After", async () => {
  for (const [status, value, delay] of [[429, "47", 47000], [503, new Date(epoch + 90000).toUTCString(), 90000],
    [429, "bad", 60000], [429, undefined, 60000]]) {
    const h = host(ok(absent), { status, headers: { "rEtRy-AfTeR": value } }, ok(covered));
    h.start();
    await h.advance(delay - 1);
    h.start("engine-started");
    await h.advance(delay);
    h.start("cron");
    await h.check("GET POST GET");
    assert.equal(h.calls[2].at, delay);
  }
});

test("auth and disabled responses pause across entries and deduplicate notices", async () => {
  for (const reply of [{ status: 401 }, { status: 403 }, { status: 404 }, ok({ enabled: false })]) {
    const h = host(reply, reply);
    h.start();
    await h.advance(299999);
    h.start();
    await h.advance(300000);
    h.start("cron");
    await h.check("GET GET");
    assert.equal(h.calls[1].at, 300000);
    assert.equal(h.notices.length, 1);
  }
});

test("event invalidates an older GET, cron cannot duplicate it", async () => {
  const h = host({ ...ok(absent), ms: 200 }, ok(covered));
  h.start("cron");
  h.start("engine-started");
  h.start("network-changed");
  h.start("cron");
  await h.check("GET GET");
  assert.equal(h.notices.length, 0);
});

test("a signal just after reading the GET event marker still prevents a stale POST", async () => {
  const h = host(ok(absent), ok(covered));
  h.start("cron");
  const read = h.store.get.bind(h.store);
  h.store.get = key => {
    const value = read(key);
    if (key === "po0.event") {
      h.store.get = read;
      h.start();
    }
    return value;
  };
  await h.check("GET GET");
});

test("event during POST suppresses stale success and rechecks", async () => {
  const h = host(ok(absent), { ...ok(covered), ms: 200 }, ok(covered));
  h.start("cron");
  await h.advance(100);
  h.start();
  await h.check("GET POST GET");
  assert.equal(h.notices.length, 0);
});

test("event during third GET gets a final fresh observation and can add", async () => {
  const h = host(offline, offline, { ...ok(covered), ms: 200 }, ok(absent), ok(covered));
  h.start("cron");
  await h.advance(3100);
  h.start();
  await h.check("GET GET GET GET POST");
  assert.deepEqual(h.calls.map(c => c.at), [0, 1000, 3000, 4200, 4200]);
});

test("a fourth observation cannot be extended or commit a stale result", async () => {
  const delayed = { ...ok(absent), ms: 200 };
  const h = host(offline, offline, delayed, delayed);
  h.start("cron");
  for (const at of [3100, 4300]) {
    await h.advance(at);
    h.start();
  }
  await h.check("GET GET GET GET");
});

test("no extra chance after two writes or without enough time for another GET and POST", async () => {
  for (const exhausted of [true, false]) {
    const slow = { ...ok(absent), ms: 3000 };
    const lost = { ...offline, ms: 3000 };
    const h = exhausted ? host(ok(absent), offline, ok(absent), offline, slow) : host(slow, lost, lost, slow);
    h.start("cron");
    await h.advance(exhausted ? 3100 : 12100);
    h.start();
    await h.check(exhausted ? "GET POST GET POST GET" : "GET POST GET GET");
  }
});

test("expired owner cannot write or clear the newer owner's lease", async () => {
  const h = host({ ...ok(absent), ms: 24000 }, { ...ok(absent), ms: 2000 }, ok(covered));
  h.start();
  await h.advance(23000);
  h.start();
  await h.advance(24500);
  h.start("cron");
  await h.check("GET GET POST");
  assert.equal(h.calls[2].at, 25000);
});
