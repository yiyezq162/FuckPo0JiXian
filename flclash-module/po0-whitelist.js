(() => {
  "use strict";

  const DEFAULT_ENDPOINT = "https://124.221.69.228";
  const IPIP = "https://myip4.ipip.net/";
  const DNSPOD = "http://ipv4.ddnspod.com";
  const IPW = "https://4.ipw.cn";
  const STORE_KEY = "po0.whitelist.state.v2";
  const MINUTE = 60000;
  const SIX_HOURS = 360 * MINUTE;
  const QUIET = new Set(["OK_MATCH", "OK_OTHER_SLOT", "SKIP_UNSLOTTED"]);
  const IPV6_ONLY = "未取得 IPv4，请检查 IPv6 出口";
  const TRANSIENT_PROBE = new Set(["连接中断", "请求超时", "DNS 解析失败", "网络或主机不可达，请检查当前网络"]);

  function integer(value) {
    return (typeof value === "number" || typeof value === "string") && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  }

  function isIPv6(value) {
    if (!value.includes(":") || value.length > 45) return false;
    if (value.includes(".")) {
      // A dotted IPv4 suffix occupies the final two 16-bit groups.
      const start = value.lastIndexOf(":") + 1;
      const octets = value.slice(start).split(".");
      if (octets.length !== 4 || !octets.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && +part <= 255)) return false;
      value = value.slice(0, start) + "0:0";
    }
    const halves = value.split("::");
    const groups = halves.flatMap(part => part ? part.split(":") : []);
    return halves.length <= 2 && (halves.length === 2 ? groups.length < 8 : groups.length === 8) &&
      groups.every(group => /^[a-f0-9]{1,4}$/i.test(group));
  }

  function endpointOrigin(value) {
    const match = /^https:\/\/(\[[0-9a-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?\/?$/i.exec(value);
    if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return null;
    const host = match[1].toLowerCase();
    if (host.startsWith("[")) {
      if (!isIPv6(host.slice(1, -1))) return null;
    } else {
      const labels = host.split(".");
      if (host.length > 253 || !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
      if (/^[0-9.]+$/.test(host) && (labels.length !== 4 || !labels.every(label =>
        /^(0|[1-9]\d{0,2})$/.test(label) && +label <= 255))) return null;
    }
    return "https://" + host + (match[2] ? ":" + match[2] : "");
  }

  let trigger = "unknown";
  let stage = "config";
  const fields = new Set(["token", "slot", "mode", "dry", "endpoint", "forbid_slots", "every", "recheck", "trigger"]);
  function config() {
    const raw = typeof $argument === "string" ? $argument.trim() : "";
    const args = Object.create(null);
    const invalid = { error: "BLOCKED_CONFIG" };
    const named = /^\w+=/.test(raw);
    if (named) {
      for (const field of raw.split("&")) {
        const split = field.indexOf("=");
        const key = field.slice(0, split);
        // Once a URL is pasted, a following '&' is ambiguous with its query.
        if (split < 1 || !fields.has(key) || key in args || (args.token && !/^pgnfw_/.test(args.token))) return invalid;
        args[key] = field.slice(split + 1);
        if (key === "trigger" && ["cron", "network-changed", "engine-started"].includes(args[key])) trigger = args[key];
      }
    } else {
      const parts = raw.split("|");
      trigger = "legacy";
      if (parts.length !== 4) return invalid;
      [args.token, args.slot, args.endpoint, args.dry] = parts;
    }
    for (const key of Object.keys(args)) {
      try { args[key] = decodeURIComponent(args[key]).trim(); } catch (_) { return invalid; }
    }
    if ("trigger" in args && trigger === "unknown") return invalid;
    if (!args.trigger && typeof $cronexp !== "undefined" && $cronexp) trigger = "cron";
    if (Object.values(args).some(value => /[{}]/.test(value)) ||
        ("dry" in args && !/^(true|false|1|0)$/i.test(args.dry)) ||
        ("mode" in args && !["write", "observe"].includes(args.mode)) ||
        ("every" in args && !["1", "2", "5", "10", "30"].includes(args.every)) ||
        ("recheck" in args && !["10", "15", "30", "60", "120"].includes(args.recheck))) return invalid;

    const slot = named && /^fifo$/i.test(args.slot) ? "fifo" : integer(args.slot);
    if (slot === null) return { error: "BLOCKED_SLOT" };
    const input = args.token || "";
    const link = /^(https:\/\/[^/\s?#]+)\/api\/firewall\/(pgnfw_[A-Za-z0-9_-]+)(?:\/add)?(?:\?slot=(\d+))?$/i.exec(input);
    const token = link ? link[2] : input;
    if (!/^pgnfw_[A-Za-z0-9_-]+$/.test(token)) return { error: "BLOCKED_TOKEN" };
    if (link && link[3] && integer(link[3]) !== slot) return invalid;
    const configured = endpointOrigin(args.endpoint === undefined ? DEFAULT_ENDPOINT : args.endpoint);
    const endpoint = link ? endpointOrigin(link[1]) : configured;
    if (!configured || !endpoint || (configured !== DEFAULT_ENDPOINT && configured !== endpoint)) {
      return { error: "BLOCKED_ENDPOINT" };
    }
    return {
      endpoint, token, slot,
      forbidden: args.forbid_slots ? args.forbid_slots.split(/[|,]/).map(value => integer(value.trim())) : [],
      writable: (!named || args.mode === "write") && !/^(?:true|1)$/i.test(args.dry),
      cron: trigger === "cron",
      recheck: Number(args.recheck || 30) * MINUTE
    };
  }

  function publicC24(ip) {
    const parts = ip.split(".");
    if (parts.length !== 4 || !parts.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && +part <= 255)) return null;
    const [a, b, c] = parts.map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
        (a === 192 && b === 0 && (c === 0 || c === 2)) ||
        (a === 192 && b === 88 && c === 99) ||
        (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
        (a === 203 && b === 0 && c === 113)) return null;
    return a + "." + b + "." + c + ".0/24";
  }

  function apiC24(value) {
    return typeof value === "string" ? publicC24(value.replace(/\/24$/, "")) : null;
  }

  function snapshot(body) {
    let data;
    try { data = JSON.parse(body); } catch (_) { return null; }
    if (!data || typeof data.enabled !== "boolean" || !Array.isArray(data.whitelist)) return null;
    const limit = integer(data.limit);
    if (!limit || data.whitelist.length > limit) return null;
    const slots = new Map();
    const unslotted = new Set();
    for (const row of data.whitelist) {
      const entry = row && typeof row === "object" ? row : { ip: row };
      const c24 = apiC24(entry.ip);
      if (!c24) return null;
      if (entry.slot === null || entry.slot === undefined) {
        unslotted.add(c24);
      } else {
        const slot = integer(entry.slot);
        if (slot === null || slot >= limit || slots.has(slot)) return null;
        slots.set(slot, c24);
      }
    }
    return { enabled: data.enabled, limit, count: data.whitelist.length, slots, unslotted,
      currentIp: data.currentIp, currentC24: apiC24(data.currentIp) };
  }

  // 只输出归类后的提示，原始错误可能带完整请求地址。
  function requestErrorMessage(error) {
    var text = String(error).trim().replace(/^Error:\s*/i, '');
    var certificate = /^(?:invalid peer certificate:\s*|InvalidCertificate\()/i.exec(text);
    if (certificate) {
      var reason = text.slice(certificate[0].length);
      if (/^(?:Expired(?:Context)?\b|certificate expired:)/i.test(reason)) {
        return 'TLS 证书已过期';
      }
      if (/^(?:NotValidYet(?:Context)?\b|certificate not valid yet:)/i.test(reason)) {
        return 'TLS 证书尚未生效';
      }
      return 'TLS 证书验证失败';
    }
    if (/^(?:certificate verification failed|certificate verify failed|peer sent no certificates)\b/i.test(text)) {
      return 'TLS 证书验证失败';
    }
    if (/^(?:the )?TLS handshake timed out\b/i.test(text)) {
      return 'TLS 握手超时';
    }
    if (/^(?:TLS handshake (?:failed|eof)\b|received unexpected handshake message:|peer is incompatible:|handshake not complete\b)/i.test(text)) {
      return 'TLS 握手失败';
    }
    if (/^(?:received fatal alert:|received corrupt message of type\b|peer misbehaved:)/i.test(text)) {
      return 'TLS 通信失败';
    }
    // Concord 的 DNS 错误也可能包含上游超时或 TLS 错误，按 DNS 失败报告。
    if (/^(?:no IP found for |all DNS requests failed\b|DNS exchange timed out\b)/i.test(text)) {
      return 'DNS 解析失败';
    }
    if (/^(?:network is unreachable|host is unreachable|no route to host)\b/i.test(text)) {
      return '网络或主机不可达，请检查当前网络';
    }
    if (/^(?:connection refused\b|connection rejected by )/i.test(text)) {
      return '连接被拒绝';
    }
    if (/^(?:connection (?:reset|aborted|closed before message completed)|connection[ _]interrupted|broken pipe)\b/i.test(text)) {
      return '连接中断';
    }
    if (/^(?:the request timed out|connection timed out|operation timed out|timed out)\b/i.test(text)) {
      return '请求超时';
    }
    return '连接失败，原因未明';
  }

  function httpErrorMessage(status) {
    var message = 'HTTP ' + status;
    if (status >= 500) {
      return message + '，服务端或网关异常';
    }
    if (status === 401 || status === 403) {
      return message + '，请检查 token 和白名单权限';
    }
    return message;
  }

  function request(method, url) {
    return new Promise(resolve => {
      const options = { url, policy: "DIRECT", timeout: 10000, "auto-redirect": false };
      if (method === "post") options.body = "";
      $httpClient[method](options, (error, response, body) => {
        const status = integer(response && (response.status || response.statusCode));
        const hasStatus = status >= 100 && status <= 599;
        // A probe interrupted after HTTP headers is not a transport-only failure.
        const interruptedProbe = error && hasStatus && [IPIP, DNSPOD, IPW].includes(url);
        resolve({
          status: hasStatus && (!error || (interruptedProbe && status === 429)) ? status : 0,
          detail: interruptedProbe ? "HTTP " + status + "，响应中断" : error ? requestErrorMessage(error) : "",
          headers: (response && response.headers) || {},
          body: typeof body === "string" ? body : ""
        });
      });
    }).catch(error => ({ status: 0, detail: requestErrorMessage(error), headers: {}, body: "" }));
  }

  function failureDetail(reply) {
    return reply.detail || (reply.status ? httpErrorMessage(reply.status) : "未收到有效的 HTTP 响应");
  }

  function retryDelay(headers, now) {
    const key = Object.keys(headers).find(name => name.toLowerCase() === "retry-after");
    const header = headers[key];
    const value = String(Array.isArray(header) ? header[0] : header || "").trim();
    const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
    return Math.min(SIX_HOURS, Math.max(MINUTE, Number.isNaN(delay) ? 10 * MINUTE : delay));
  }

  function save(state) {
    if (!$persistentStore.write(JSON.stringify(state), STORE_KEY)) throw new Error("store");
  }

  function failureDelay(count, fast) {
    const minutes = fast ? [1, 2, 5][Math.min(count, 3) - 1] : Math.min(60, 5 * 2 ** (count - 1));
    return minutes * MINUTE;
  }

  function capPendingProbe(state, now) {
    const last = state.lastFailure;
    // Legacy IPv6 hints only checked for a colon. Trust only the known IPIP interruption.
    if (!last || last.stage !== "IPIP" || last.code !== "BLOCKED_EXIT_UNVERIFIED" || state.code !== last.code ||
        last.cause !== "连接中断" || !Number.isSafeInteger(state.lastStart) ||
        !Number.isInteger(state.failures) || state.failures < 1 || state.failures > 5 ||
        !Number.isSafeInteger(state.nextTry) || typeof last.time !== "string") return;
    const at = Date.parse(last.time);
    // The old script stamped the diagnostic just after calculating its deadline.
    const scheduledAt = state.nextTry - failureDelay(state.failures, false);
    if (!Number.isFinite(at) || new Date(at).toISOString() !== last.time || at > now ||
        scheduledAt < state.lastStart || at < scheduledAt || at - scheduledAt >= 1000) return;
    state.nextTry = Math.min(state.nextTry, at + failureDelay(state.failures, true));
  }

  const causes = {
    BLOCKED_CONFIG: "检查重复参数、占位符、模式和间隔",
    BLOCKED_ENDPOINT: "检查 HTTPS 地址及链接主机",
    BLOCKED_TOKEN: "检查 token 或 API 链接格式",
    BLOCKED_SLOT: "槽位缺失、无效或越界",
    BLOCKED_FORBID_CONFIG: "检查保护槽位列表",
    BLOCKED_FORBIDDEN_SLOT: "目标可能覆盖保护槽位",
    BLOCKED_DISABLED: "服务端未启用白名单",
    BLOCKED_FULL: "列表已满且目标为空",
    BLOCKED_NON_CN_EXIT: "IPIP 未确认中国大陆归属",
    BLOCKED_PROBE_MISMATCH: "两个探测网段不同，请检查直连规则",
    BLOCKED_EXIT_MISMATCH: "服务端出口与探测不符，请检查直连规则",
    OK_MATCH: "已覆盖",
    OK_OTHER_SLOT: "其他槽位已覆盖",
    SKIP_UNSLOTTED: "无槽记录已覆盖",
    WOULD_WRITE: "只读预览，未写入",
    WROTE: "写后快照已核验",
    HALTED: "上次写入待核验，暂停写入",
    SCRIPT_ERROR: "检查脚本版本及状态存储"
  };
  let target = "";
  let fallback = "";
  function diagnostic(code, detail = causes[code], until = 0) {
    const time = new Date(Date.now()).toISOString();
    const wait = until ? " 下次可尝试 " + new Date(until).toISOString() : "";
    const cause = detail || code;
    const message = [time, trigger, stage, target, fallback, code + wait, cause].filter(Boolean).join(" · ");
    return { time, trigger, stage, code, cause, message };
  }

  function log(record) {
    console.log("[po0-whitelist] " + record.message);
  }

  function report(state, code, detail, until, kind = "result") {
    const skip = kind === "skip";
    const now = Date.now();
    const notes = state.notes || (state.notes = {});
    const notify = !skip && !QUIET.has(code) && (!notes[code] || now - notes[code] >= SIX_HOURS);
    if (notify) notes[code] = now;
    state.busyUntil = 0;
    state.last = diagnostic(code, detail, until);
    if (!skip) {
      state.code = code;
      if (kind === "failure") {
        const { stage, cause, time } = state.last;
        state.lastFailure = { code, stage, cause, time };
      } else {
        delete state.lastFailure;
      }
    }
    save(state);
    log(state.last);
    if (notify) $notification.post(code === "WROTE" ? "✓ Po0 已加白" : "Po0 自动加白", "", state.last.message);
  }

  function networkNumber(c24) {
    return c24.split(".").slice(0, 3).reduce((n, octet) => n * 256 + Number(octet), 0);
  }

  function coverage(before, slot) {
    const network = before.currentC24;
    const fifo = slot === "fifo";
    if (before.slots.get(slot) === network) return "OK_MATCH";
    if (Array.from(before.slots.values()).includes(network)) return fifo ? "OK_MATCH" : "OK_OTHER_SLOT";
    if (before.unslotted.has(network)) return fifo ? "OK_MATCH" : "SKIP_UNSLOTTED";
    return null;
  }

  async function run() {
    const cfg = config();
    if (!cfg.error) target = cfg.slot === "fifo" ? "FIFO" : "槽位 " + cfg.slot;
    stage = "state";
    const state = JSON.parse($persistentStore.read(STORE_KEY) || "{}");
    if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("store");
    // Previous v2 stored the literal network. Keep the cooldown, refresh the cache.
    delete state.lastC24;
    delete state.lastPo0;
    const now = Date.now();
    stage = "schedule";
    // A concurrent trigger must not release or overwrite the owner's POST guard.
    if (now < state.busyUntil) return log(diagnostic("BUSY", "已有检查运行中", state.busyUntil));
    const skip = (code, detail, until) => report(state, code, detail, until, "skip");
    if (now < state.notBefore) return skip("WAIT_429", "限流中，未发请求", state.notBefore);
    if (now < state.nextTry) capPendingProbe(state, now);
    if (now < state.nextTry) return skip("BACKOFF", "失败退避中，未发请求", state.nextTry);
    if (now < state.lastStart + 10000) return skip("DEBOUNCED", "触发间隔不足 10 秒", state.lastStart + 10000);

    state.lastStart = now;
    state.busyUntil = now + 60000;
    save(state);
    const finish = (code, detail, until) => report(state, code, detail, until);
    const success = (code, detail, until) => {
      state.failures = 0;
      state.nextTry = 0;
      finish(code, detail, until);
    };
    const failure = (code, detail, fastProbe = false) => {
      state.failures = Math.min((state.failures || 0) + 1, 5);
      state.nextTry = Date.now() + failureDelay(state.failures, fastProbe);
      report(state, code, detail, state.nextTry, "failure");
    };
    const rateLimit = (...replies) => {
      const at = Date.now();
      state.notBefore = at + Math.max(...replies.map(reply => retryDelay(reply.headers, at)));
      finish("WAIT_429", "HTTP 429，暂停请求", state.notBefore);
    };

    stage = "config";
    if (cfg.error) return finish(cfg.error);
    if (cfg.forbidden.includes(null)) return finish("BLOCKED_FORBID_CONFIG");
    const fifo = cfg.slot === "fifo";
    if (cfg.writable && (cfg.forbidden.includes(cfg.slot) || (fifo && cfg.forbidden.length))) {
      return finish("BLOCKED_FORBIDDEN_SLOT");
    }

    const url = cfg.endpoint + "/api/firewall/" + cfg.token;
    const readSnapshot = async () => {
      stage = "read";
      const read = await request("get", url);
      if (read.status === 429) return rateLimit(read);
      const result = read.status === 200 && snapshot(read.body);
      if (!result) return failure("READ_FAILED", read.status === 200 ? "查询快照格式异常" : failureDetail(read));
      if (!result.enabled) return success("BLOCKED_DISABLED");
      if (!fifo && cfg.slot >= result.limit) return finish("BLOCKED_SLOT");
      return result;
    };

    // Cache only the probe schedule. A fresh read must establish account coverage.
    if (cfg.cron && state.lastSlot === cfg.slot && now - state.verifiedAt < cfg.recheck &&
        (state.code === "OK_MATCH" || state.code === "OK_OTHER_SLOT")) {
      const current = await readSnapshot();
      if (!current) return;
      if (current.currentC24 && networkNumber(current.currentC24) === state.network) {
        const code = coverage(current, cfg.slot);
        if (code) return success(code, causes[code] + "，本轮仅查询名单");
      }
      // A changed or uncovered exit needs both probes and a fresh pre-write snapshot.
    }

    stage = "probe";
    const [geo, dns] = await Promise.all([request("get", IPIP), request("get", DNSPOD)]);
    const limited = [geo, dns].filter(reply => reply.status === 429);
    if (limited.length) {
      stage = limited.length === 2 ? "IPIP+DNSPod" : geo.status === 429 ? "IPIP" : "DNSPod";
      return rateLimit(...limited);
    }
    stage = "IPIP";
    const transient = reply => reply.status === 0 && TRANSIENT_PROBE.has(reply.detail);
    const dnsAllowsFast = () => {
      if (dns.status !== 200) return transient(dns);
      const value = dns.body.trim();
      return publicC24(value) !== null || isIPv6(value);
    };
    const unverified = (detail, fast = false) => {
      // DNSPod participates even when IPIP fails first or IPW replaces it.
      if (fast && stage !== "DNSPod" && !dnsAllowsFast()) {
        fast = false;
        // Distinguish a mixed failure from the legacy IPIP-only cooldown.
        if (stage === "IPIP") stage = "IPIP+DNSPod";
      }
      return failure("BLOCKED_EXIT_UNVERIFIED", detail, fast);
    };
    const probeError = reply => unverified(failureDetail(reply), transient(reply));
    if (geo.status !== 200) return probeError(geo);
    // Accept punctuation/spacing variants, never a second address or an HTML page.
    const match = /^当前\s*IP\s*[：:]\s*([a-f\d.:]+)\s*[,，]?\s*来自于?\s*[：:]\s*([^<>\r\n]+)$/i.exec(geo.body.trim());
    if (!match || /当前\s*IP|来自|\d+\.\d+\.\d+\.\d+/i.test(match[2])) return unverified("无法识别唯一的 IPIP 出口及归属");
    const exit = publicC24(match[1]);
    const mainland = /^中国/.test(match[2]) && !/香港|澳门|澳門|台湾|台灣|臺灣|臺湾/.test(match[2]);
    const invalidAddress = value => {
      if (!isIPv6(value)) return unverified("非公网 IPv4 或响应格式异常");
      return mainland ? unverified(IPV6_ONLY, true) : unverified("未取得 IPv4，且 IPIP 未确认中国大陆归属");
    };
    if (!exit) return invalidAddress(match[1]);
    if (!mainland) return failure("BLOCKED_NON_CN_EXIT");

    stage = "DNSPod";
    let plain = dns;
    // Only replace an unavailable plain-IP service. Never vote away a response.
    if ((dns.status === 0 && dns.detail) || dns.status >= 500) {
      fallback = "DNSPod " + failureDetail(dns) + "，改用 IPW";
      stage = "IPW";
      plain = await request("get", IPW);
      if (plain.status === 429) return rateLimit(plain);
    }
    if (plain.status !== 200) return probeError(plain);
    const second = publicC24(plain.body.trim());
    if (!second) return invalidAddress(plain.body.trim());
    if (exit !== second) return failure("BLOCKED_PROBE_MISMATCH");

    const before = await readSnapshot();
    if (!before) return;
    if (exit !== before.currentC24) return failure("BLOCKED_EXIT_MISMATCH");
    state.verifiedAt = Date.now();
    state.lastSlot = cfg.slot;
    state.network = networkNumber(exit);
    const code = coverage(before, cfg.slot);
    if (code) return success(code);
    if (!fifo && !before.slots.has(cfg.slot) && before.count >= before.limit) return success("BLOCKED_FULL");
    if (!cfg.writable) return success("WOULD_WRITE");
    if (Date.now() < state.haltUntil) return success("HALTED", undefined, state.haltUntil);

    stage = "post";
    // An interruption after dispatch is an uncertain write, even without a callback.
    state.haltUntil = Date.now() + SIX_HOURS;
    save(state);
    const write = await request("post", url + (fifo ? "/add" : "/add?slot=" + cfg.slot));
    if (write.status === 429) {
      state.haltUntil = 0;
      return rateLimit(write);
    }
    if (write.status >= 400 && write.status < 500 && write.status !== 408) {
      state.haltUntil = 0;
      return failure("WRITE_FAILED", failureDetail(write));
    }
    if (write.status !== 200) {
      state.haltUntil = Date.now() + SIX_HOURS;
      return failure("VERIFY_FAIL", failureDetail(write) + "，结果不明，停写 6 小时");
    }
    stage = "verify";
    const after = snapshot(write.body);
    const placed = after && (fifo ?
      after.unslotted.has(exit) || Array.from(after.slots.values()).includes(exit) :
      after.slots.get(cfg.slot) === exit);
    if (!after || !after.enabled || after.currentIp !== before.currentIp || !placed) {
      state.haltUntil = Date.now() + SIX_HOURS;
      const reason = !after || !after.enabled ? "写后快照无效" :
        after.currentIp !== before.currentIp ? "写后出口改变" : "目标位置未覆盖";
      return failure("VERIFY_FAIL", reason + "，停写 6 小时");
    }
    state.haltUntil = 0;
    success("WROTE");
  }

  run().catch(() => log(diagnostic("SCRIPT_ERROR"))).finally(() => $done({}));
})();
