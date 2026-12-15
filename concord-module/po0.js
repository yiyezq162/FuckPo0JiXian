// A bare token is the legacy spelling of token|auto.
(async function () {
  if (typeof $argument !== "string") return;
  const store = $persistentStore;
  const fields = $argument.split("|");
  let writable = true;
  let [rawToken, choice = "auto"] = fields;
  if (fields[0] === "remote") {
    const [, mode, dry, endpoint, forbidden, token, slot] = fields;
    if (fields.length !== 7 || endpoint !== "https://124.221.69.228" || forbidden !== "")
      return notice("远程配置不兼容，已停止请求。请检查 endpoint 和 forbid_slots");
    if (!["observe", "write"].includes(mode) || !["false", "true", "1"].includes(dry)) return;
    writable = mode === "write" && dry === "false";
    if (writable && slot === "") return notice("尚未写入。请在 slot 填写从 0 起的槽位号，或填 auto / fifo 自动轮换");
    rawToken = token;
    choice = slot === "fifo" ? "auto" : slot;
  } else if (fields.length > 2) return;
  const token = rawToken.trim();
  if (!/^pgnfw_[A-Za-z0-9_-]+$/.test(token)) return;
  // Read-only remote checks need no slot. Local blank slots remain invalid.
  const fixed = choice !== "auto" && (writable || choice !== "");
  const slot = Number(choice);
  if (fixed && (!/^(0|[1-9]\d*)$/.test(choice) || !Number.isSafeInteger(slot))) return;
  const url = "https://124.221.69.228/api/firewall/" + token;
  const addUrl = url + "/add" + (fixed ? "?slot=" + slot : "");
  const lease = "po0.lease", event = "po0.event", until = "po0.until";
  const start = Date.now();
  if (Number(store.read(until)) > start) return;

  // Different script entries can overlap. A new event invalidates the
  // in-flight observation, even if the request was already a POST.
  const intent = (writable ? "write:" : "observe:") + choice;
  const id = start + ":" + Math.random() + ":" + intent;
  const networkChanged = typeof $event !== "undefined" && $event.name === "network-changed";
  if (typeof $event !== "undefined" && !store.write(id, event)) return;
  const owner = store.read(lease);
  const age = owner ? start - Number(owner.split(":")[0]) : Infinity;
  if (age >= 0 && age < 23000) return;
  if (!store.write(id, lease)) return;
  const initialEvent = store.read(event);
  const active = (reserve = 0) => store.read(lease) === id && Date.now() - start + reserve < 21000;

  function subnet(ip) {
    if (typeof ip !== "string") return null;
    const parts = ip.replace(/\/24$/, "").split(".");
    if (parts.length !== 4 || !parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && +p <= 255)) return null;
    return parts.slice(0, 3).join(".");
  }

  let limit;
  function coverage(data, method) {
    const current = subnet(data.currentIp);
    if (!current || !Array.isArray(data.whitelist)) return "invalid";
    if (fixed) {
      if (method === "get") {
        limit = data.limit;
        if (!Number.isSafeInteger(limit) || limit <= 0) return "invalid";
        if (slot >= limit) return "out-of-range";
      }
      if (data.whitelist.length > limit) return "invalid";
      if (data.limit !== undefined && data.limit !== limit) return "invalid";
    }
    const networks = new Map(), occupied = new Set();
    for (const entry of data.whitelist) {
      const net = subnet(typeof entry === "string" ? entry : entry?.ip);
      if (!net) return "invalid";
      const position = entry.slot;
      if (fixed) {
        if (networks.has(net)) return "invalid";
        if (position !== null) {
          if (!Number.isSafeInteger(position) || position < 0 || position >= limit || occupied.has(position)) return "invalid";
          occupied.add(position);
        }
      }
      networks.set(net, position);
    }
    if (!networks.has(current)) return "absent";
    if (!fixed || networks.get(current) === slot) return "covered";
    // Preserve other fixed slots on GET. Only the target proves a POST.
    if (method === "post") return "unconfirmed";
    return networks.get(current) === null ? "promote" : "covered";
  }

  function notice(message) {
    if ((store.read("po0.notice") || "") === message) return;
    store.write(message, "po0.notice");
    if (message) $notification.post("Po0", "", message);
  }

  function pause(ms, message) {
    store.write(String(Date.now() + ms), until);
    if (message) notice(message);
    return "stop";
  }

  async function request(method) {
    const options = {
      url: method === "get" ? url : addUrl,
      timeout: 3, "auto-redirect": false, insecure: false,
      headers: { "Cache-Control": "no-cache" }
    };
    const [error, response, body] = await new Promise(resolve => {
      $httpClient[method](options, (...args) => resolve(args));
    }).catch(() => [true]);
    if (!active()) return "stop";
    const status = response?.status ?? response?.statusCode;
    if (fixed && method === "post" && status === 403) return pause(300000, "固定槽位写入被拒绝，请检查槽位及权限");
    if ([401, 403, 404].includes(status)) return pause(300000, "请检查防火墙令牌及权限");
    const headers = response?.headers || {};
    const key = Object.keys(headers).find(k => k.toLowerCase() === "retry-after");
    if (status === 429 || (status >= 500 && key)) {
      const value = String(headers[key] ?? "").trim();
      const delay = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
      return pause(delay > 0 ? delay : 60000);
    }
    if (error || !status || status === 408 || status >= 500 || (status === 400 && !body)) return "retry";
    if (status !== 200) return "stop";
    let data;
    try { data = JSON.parse(body); } catch { return "invalid"; }
    if (data?.enabled === false) return pause(300000, "防火墙未启用");
    if (!data || data.error || data.success === false) return "invalid";
    if (method === "get" && data.enabled !== true) return "invalid";
    return coverage(data, method);
  }

  // Three normal observations. Only a newer event can earn a fourth,
  // with room for the delay and both 3s requests. Recheck uncertain fixed
  // writes by GET only, since another POST could replace a different subnet.
  try {
    const maxPosts = fixed ? 1 : 2;
    let posts = 0;
    let result, observed;
    for (const [attempt, delay] of [0, 1000, 2000, 1000].entries()) {
      if (attempt === 3 && (posts === maxPosts || observed === store.read(event) || !active(delay + 6000))) break;
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (!active(3000)) return;
      observed = store.read(event);
      // A different configuration must run under its own lease on the next trigger.
      if (observed !== initialEvent && !observed.endsWith(":" + intent)) return;
      const state = await request("get");
      if (state === "stop") return;
      if (observed !== store.read(event) || state === "retry") continue;
      // Android may announce the network before switching the route.
      // Concord skips another signal while this same entry is running.
      if (attempt === 0 && networkChanged && (state === "covered" || state === "promote")) continue;
      if (state === "covered") return notice("");
      if (state === "out-of-range") return notice("固定槽位超出可用范围");
      if (state === "invalid") return notice("白名单响应格式异常");
      if (!writable || (state !== "absent" && state !== "promote")) return;
      if (posts === maxPosts) break;
      if (!active(3000)) return;
      if (observed !== store.read(event)) continue;
      posts++;
      result = await request("post");
      if (result === "stop") return;
      if (observed !== store.read(event)) {
        result = undefined;
        continue;
      }
      if (result === "covered") return notice("已确认当前网段加入白名单");
    }
    if (result === "invalid") notice("白名单响应格式异常");
  } finally {
    if (store.read(lease) === id) store.write("", lease);
  }
})().then(() => $done(), () => $done());
