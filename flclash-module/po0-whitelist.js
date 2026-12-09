(() => {
  "use strict";

  const DEFAULT_ENDPOINT = "https://124.221.69.228";
  const IPIP = "https://myip.ipip.net";
  const DNSPOD = "http://ipv4.ddnspod.com";
  const STORE_KEY = "po0.whitelist.state.v2";
  const MINUTE = 60000;
  const SIX_HOURS = 360 * MINUTE;
  const QUIET = new Set(["OK_MATCH", "OK_OTHER_SLOT", "SKIP_UNSLOTTED"]);

  function integer(value) {
    return /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
  }

  function endpointOrigin(value) {
    const match = /^https:\/\/(\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(?::(\d{1,5}))?\/?$/i.exec(value);
    return match && (match[2] === undefined || (+match[2] > 0 && +match[2] <= 65535)) ?
      "https://" + match[1].toLowerCase() + (match[2] ? ":" + match[2] : "") : null;
  }

  function config() {
    const raw = typeof $argument === "string" ? $argument.trim() : "";
    const args = Object.create(null);
    if (/^\w+=/.test(raw)) {
      for (const field of raw.split("&")) {
        const split = field.indexOf("=");
        if (split < 0) continue;
        const key = field.slice(0, split);
        if (key in args) continue;
        args[key] = field.slice(split + 1);
        // The module places token last. Remaining raw URL query fields aren't settings.
        if (key === "token" && /^https?:\/\/.*[?#]/i.test(args[key].trim())) break;
      }
    } else {
      [args.token, args.slot, args.endpoint, args.dry] = raw.split("|");
    }
    for (const key of Object.keys(args)) {
      let value = (args[key] || "").trim();
      try { value = decodeURIComponent(value).trim(); } catch (_) { /* Invalid fields fail validation. */ }
      args[key] = /^\{\{\{[^{}]+\}\}\}$/.test(value) ? "" : value;
    }

    const input = args.token || "";
    const link = /^https?:\/\/([^/\s]+)\/api\/firewall\/(pgnfw_[A-Za-z0-9_-]+)(?:\/add)?(?:[?#][^\s]*)?$/i.exec(input);
    const token = link ? link[2] : input;
    const endpoint = endpointOrigin(link ? "https://" + link[1] : args.endpoint || DEFAULT_ENDPOINT);
    const slot = /^fifo$/i.test(args.slot) ? "fifo" : integer(args.slot);
    return {
      endpoint,
      token: /^pgnfw_[A-Za-z0-9_-]+$/.test(token) ? token : "",
      slot,
      forbidden: args.forbid_slots ? args.forbid_slots.split(/[|,]/).map(value => integer(value.trim())) : [],
      writable: args.mode === "write" && !/^(?:true|1)$/i.test(args.dry),
      cron: args.trigger === "cron" || (!args.trigger && typeof $cronexp !== "undefined" && !!$cronexp),
      recheck: (integer(args.recheck) || 30) * MINUTE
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
    if (!limit) return null;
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
    if (/^(?:connection (?:reset|aborted|closed before message completed)|broken pipe)\b/i.test(text)) {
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
        const status = Number(response && (response.status || response.statusCode));
        resolve({
          status: !error && Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0,
          detail: error ? requestErrorMessage(error) : "",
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

  function report(state, code, detail = "") {
    const now = Date.now();
    const notes = state.notes || (state.notes = {});
    const notify = !QUIET.has(code) && (!notes[code] || now - notes[code] >= SIX_HOURS);
    if (notify) notes[code] = now;
    state.code = code;
    state.busyUntil = 0;
    save(state);
    // No argument, URL, response body, or exception text crosses this output boundary.
    const message = detail ? code + " · " + detail : code;
    console.log("[po0-whitelist] " + message);
    if (notify) $notification.post(code === "WROTE" ? "✓ Po0 已加白" : "Po0 自动加白", "", message);
  }

  async function run() {
    const cfg = config();
    const state = JSON.parse($persistentStore.read(STORE_KEY) || "{}");
    const now = Date.now();
    if (now < Math.max(state.notBefore || 0, state.nextTry || 0, state.busyUntil || 0) ||
        now - (state.lastStart || 0) < 10000) return;

    state.lastStart = now;
    state.busyUntil = now + 30000;
    save(state);
    const finish = (code, detail) => report(state, code, detail);
    const success = (code, detail) => {
      state.failures = 0;
      state.nextTry = 0;
      finish(code, detail);
    };
    const failure = (code, detail) => {
      state.failures = Math.min((state.failures || 0) + 1, 5);
      state.nextTry = Date.now() + Math.min(60, 5 * 2 ** (state.failures - 1)) * MINUTE;
      finish(code, detail);
    };
    const rateLimit = reply => {
      const at = Date.now();
      state.notBefore = at + retryDelay(reply.headers, at);
      finish("WAIT_429");
    };

    if (!cfg.endpoint) return finish("BLOCKED_ENDPOINT");
    if (!cfg.token) return finish("BLOCKED_TOKEN");
    if (cfg.slot === null) return finish("BLOCKED_SLOT");
    if (cfg.forbidden.includes(null)) return finish("BLOCKED_FORBID_CONFIG");
    const fifo = cfg.slot === "fifo";
    // FIFO cannot promise which slot the server will allocate or evict.
    if (cfg.writable && (cfg.forbidden.includes(cfg.slot) || (fifo && cfg.forbidden.length))) {
      return finish("BLOCKED_FORBIDDEN_SLOT");
    }

    const probes = await Promise.all([request("get", IPIP), request("get", DNSPOD)]);
    const limited = probes.filter(reply => reply.status === 429);
    if (limited.length) {
      const at = Date.now();
      state.notBefore = at + Math.max(...limited.map(reply => retryDelay(reply.headers, at)));
      return finish("WAIT_429");
    }
    const [geo, plain] = probes;
    if (geo.status !== 200 || plain.status !== 200) {
      const reply = geo.status !== 200 ? geo : plain;
      return failure("BLOCKED_EXIT_UNVERIFIED", failureDetail(reply));
    }
    const ip = /当前\s*IP\s*[：:]\s*(\d+(?:\.\d+){3})(?=\s|$)/.exec(geo.body);
    const first = ip && publicC24(ip[1]);
    const second = publicC24(plain.body.trim());
    if (!first || !second) return failure("BLOCKED_EXIT_UNVERIFIED");
    if (!/来自于：\s*中国/.test(geo.body) || /香港|澳门|台湾/.test(geo.body)) return failure("BLOCKED_NON_CN_EXIT");
    if (first !== second) return failure("BLOCKED_PROBE_MISMATCH");
    const exit = { c24: first };

    if (cfg.cron && state.lastSlot === cfg.slot && state.lastC24 === exit.c24 &&
        (state.code === "OK_MATCH" || state.code === "OK_OTHER_SLOT") &&
        now - state.lastPo0 < cfg.recheck) {
      // Preserve the confirmed result and its timestamp across skipped cron runs.
      state.busyUntil = 0;
      save(state);
      console.log("[po0-whitelist] THROTTLED");
      return;
    }

    const url = cfg.endpoint + "/api/firewall/" + cfg.token;
    const read = await request("get", url);
    if (read.status === 429) return rateLimit(read);
    const before = read.status === 200 && snapshot(read.body);
    if (!before) return failure("READ_FAILED", read.status === 200 ? "查询快照格式异常" : failureDetail(read));
    state.lastPo0 = Date.now();
    state.lastSlot = cfg.slot;
    state.lastC24 = exit.c24;

    if (!before.enabled) return success("BLOCKED_DISABLED");
    if (!fifo && cfg.slot >= before.limit) return finish("BLOCKED_SLOT");
    if (exit.c24 !== before.currentC24) return failure("BLOCKED_EXIT_MISMATCH");
    const coveredInSlot = Array.from(before.slots.values()).includes(exit.c24);
    if (before.slots.get(cfg.slot) === exit.c24 || (fifo && coveredInSlot)) return success("OK_MATCH");
    if (coveredInSlot) return success("OK_OTHER_SLOT");
    if (before.unslotted.has(exit.c24)) return success(fifo ? "OK_MATCH" : "SKIP_UNSLOTTED");
    if (!fifo && !before.slots.has(cfg.slot) && before.count >= before.limit) return success("BLOCKED_FULL");
    const target = fifo ? "FIFO" : "槽位 " + cfg.slot;
    if (!cfg.writable) return success("WOULD_WRITE", target);
    if (Date.now() < (state.haltUntil || 0)) return success("HALTED");

    // Persist the stop before dispatch in case the engine is interrupted during POST.
    state.haltUntil = Date.now() + SIX_HOURS;
    save(state);
    const write = await request("post", url + (fifo ? "/add" : "/add?slot=" + cfg.slot));
    if (write.status === 429) {
      state.haltUntil = 0;
      return rateLimit(write);
    }
    if (write.status >= 400 && write.status < 500) {
      state.haltUntil = 0;
      return failure("WRITE_FAILED", failureDetail(write));
    }
    const after = write.status === 200 && snapshot(write.body);
    const placed = after && (fifo ?
      after.unslotted.has(exit.c24) || Array.from(after.slots.values()).includes(exit.c24) :
      after.slots.get(cfg.slot) === exit.c24);
    if (!after || !after.enabled || after.currentIp !== before.currentIp || !placed) {
      state.haltUntil = Date.now() + SIX_HOURS;
      return failure("VERIFY_FAIL", write.status === 200 ? "写后快照未通过核验，停写 6 小时" : failureDetail(write));
    }
    state.haltUntil = 0;
    success("WROTE", target);
  }

  run().catch(() => {
    console.log("[po0-whitelist] SCRIPT_ERROR");
  }).finally(() => $done({}));
})();
