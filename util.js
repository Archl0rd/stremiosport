// Shared helpers for providers.
const DOMAINS_JSON = "https://raw.githubusercontent.com/Wiojelt/TurkSpor/main/domains.json";
const UA_DESKTOP =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const UA_MOBILE =
  "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

async function http(url, { method = "GET", headers = {}, body, timeout = 12000, ua = UA_DESKTOP } = {}) {
  const h = { "User-Agent": ua, ...headers };
  const res = await fetch(url, { method, headers: h, body, redirect: "follow", signal: AbortSignal.timeout(timeout) });
  return { code: res.status, url: res.url, text: await res.text(), headers: res.headers };
}

let domainsCache = { at: 0, data: null };
async function domainsJson() {
  if (domainsCache.data && Date.now() - domainsCache.at < 30 * 60 * 1000) return domainsCache.data;
  try {
    domainsCache = { at: Date.now(), data: JSON.parse((await http(DOMAINS_JSON, { timeout: 8000 })).text) };
  } catch {
    domainsCache = { at: Date.now(), data: domainsCache.data || {} };
  }
  return domainsCache.data;
}

async function domainCandidates(key) {
  const s = (await domainsJson())?.sources?.[key] || {};
  return { candidates: s.candidates || [], gateways: s.gateways || [] };
}

const origin = (u) => {
  const x = new URL(u);
  return `${x.protocol}//${x.host}/`;
};

// Simple TTL cache for async loaders.
function cached(ttlMs, fn) {
  let v = null, at = 0, p = null;
  const call = async (force = false) => {
    if (!force && v && Date.now() - at < ttlMs) return v;
    if (p) return p;
    p = (async () => {
      try {
        const r = await fn();
        if (r && (!Array.isArray(r) || r.length)) { v = r; at = Date.now(); }
        return v || r;
      } finally {
        p = null;
      }
    })();
    return p;
  };
  return call;
}

const slug = (s) =>
  String(s).toLocaleLowerCase("tr").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ı/g, "i").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

module.exports = { http, domainsJson, domainCandidates, origin, cached, slug, UA_DESKTOP, UA_MOBILE };
