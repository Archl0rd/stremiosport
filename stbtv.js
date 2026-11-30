// StbTV: MAG / Stalker-portal (STB) IPTV client, ported from dev.wiojelt.stbtv (WioSpor).
//
// This version does NOT ship the APK's embedded account list. You point it at
// YOUR OWN portal(s) and it fetches the channel list and stream links live via
// the standard Stalker API, the same way the plugin does at play time:
//   handshake:    {portal}/server/load.php?type=stb&action=handshake&token=&JsHttpRequest=1-xml
//   channels:     ?type=itv&action=get_all_channels&JsHttpRequest=1-xml  (+ get_genres)
//   create_link:  ?type=itv&action=create_link&cmd=<cmd>&series=&forced_storage=0&disable_ad=0&JsHttpRequest=1-xml
//   headers:      Cookie: mac=<mac>; stb_lang=en   |  X-User-Agent: Model: MAG250; Link: Ethernet
//                 Authorization: Bearer <token>
//
// Config: a JSON file (default ./stb_portals.json, or $STB_CONFIG) you create:
//   [ { "name": "My IPTV", "url": "http://host:8080/", "mac": "00:1A:79:xx:xx:xx" } ]
// If the file is absent, this provider simply exposes no channels.
const fs = require("fs");
const path = require("path");
const { http } = require("./util");
const stbdb = require("./stbdb");

const UA = "Mozilla/5.0 (QtEmbedded; U; Linux; C)";
const XUA = "Model: MAG250; Link: Ethernet";
const TTL = 10 * 60 * 1000;

function configPath() {
  return process.env.STB_CONFIG || path.join(__dirname, "stb_portals.json");
}

function portals() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath(), "utf8"));
    const arr = Array.isArray(raw) ? raw : [raw];
    return arr
      .filter((p) => p && p.url && (p.mac || (Array.isArray(p.macs) && p.macs.length)))
      .map((p, i) => {
        let host = null;
        try { host = new URL(p.url).host.toLowerCase(); } catch {}
        const macs = (Array.isArray(p.macs) ? p.macs : [p.mac]).filter(Boolean);
        return { key: p.id || `p${i}`, name: p.name || `Portal ${i + 1}`, url: p.url, host, mac: macs[0], macs, mode: p.mode === "direct" ? "direct" : "link" };
      });
  } catch {
    return [];
  }
}

// Candidate API endpoints for a portal URL. Accepts any of:
//   http://h:8080  |  http://h:8080/c/  |  http://h/stalker_portal/c/  |  .../server/load.php  |  .../portal.php
function apiCandidates(url) {
  let u = url.trim().replace(/\/+$/, "");
  if (/\/(server\/load|portal)\.php$/i.test(u)) return [u];
  u = u.replace(/\/c$/i, "");
  const out = [`${u}/server/load.php`, `${u}/portal.php`];
  if (!/\/stalker_portal$/i.test(u)) out.push(`${u}/stalker_portal/server/load.php`);
  return out;
}
// Kept for tests/back-compat.
function apiBase(url) {
  return apiCandidates(url)[0].replace(/\/(server\/load|portal)\.php$/i, "").replace(/\/stalker_portal$/i, "");
}

// cmd looks like "ffmpeg http://localhost/ch/552143_" -> "552143"
function streamIdFromCmd(cmd) {
  const m = String(cmd).match(/\/ch\/(\d+)_?/) || String(cmd).match(/(\d{3,})_?\s*$/);
  return m ? m[1] : null;
}
// Portal base without the /c/ or *.php suffix, used for play/live.php.
function playBase(url) {
  return url.trim().replace(/\/+$/, "").replace(/\/(server\/load|portal)\.php$/i, "").replace(/\/(c|stalker_portal(\/c)?)$/i, "");
}
function directLink(portal, cmd) {
  const id = streamIdFromCmd(cmd);
  if (!id) return null;
  return `${playBase(portal.url)}/play/live.php?mac=${portal.mac}&stream=${id}&extension=ts`;
}

const cookie = (mac) => `mac=${mac}; stb_lang=en`;
const portalReferer = (url) => {
  const u = url.trim().replace(/\/+$/, "").replace(/\/(server\/load|portal)\.php$/i, "");
  return /\/c$/i.test(u) ? `${u}/` : `${u}/c/`;
};
const baseHeaders = (portal, mac) => ({
  "User-Agent": UA,
  "X-User-Agent": XUA,
  Referer: portalReferer(portal.url),
  Accept: "*/*",
  Cookie: cookie(mac || portal.mac),
});

const endpointCache = new Map(); // portal.key -> working endpoint
const trace = []; // last debug steps
const mask = (s) => String(s).replace(/([0-9A-F]{2}:){5}[0-9A-F]{2}/gi, (m) => m.slice(0, 9) + "XX:XX:XX");
function log(step, info) {
  const line = `[stb] ${step}: ${mask(info)}`;
  trace.push(line);
  if (trace.length > 60) trace.shift();
  console.log(line);
}

async function api(portal, query, token, mac) {
  const headers = baseHeaders(portal, mac);
  if (token) headers.Authorization = `Bearer ${token}`;
  const cands = endpointCache.has(portal.key) ? [endpointCache.get(portal.key)] : apiCandidates(portal.url);
  for (const ep of cands) {
    try {
      const r = await http(`${ep}${query}`, { headers, timeout: 15000 });
      const body = r.text.trim();
      const action = (query.match(/action=([a-z_]+)/) || [])[1];
      if (r.code === 200 && body.startsWith("{")) {
        endpointCache.set(portal.key, ep);
        log(action, `${ep} -> 200 JSON ${body.slice(0, 160)}`);
        return JSON.parse(body);
      }
      log(action, `${ep} -> HTTP ${r.code} ${body.replace(/\s+/g, " ").slice(0, 160)}`);
    } catch (e) {
      log("request", `${ep} -> ${e.message}`);
    }
  }
  return null;
}

const tokenCache = new Map(); // `${portal.key}|${mac}` -> {token, at}
async function handshake(portal, mac) {
  mac = mac || portal.mac;
  const ck = `${portal.key}|${mac}`;
  const cached = tokenCache.get(ck);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.token;
  const j = await api(portal, "?type=stb&action=handshake&token=&JsHttpRequest=1-xml", null, mac);
  const token = j?.js?.token;
  if (!token) throw new Error(`handshake failed for ${portal.name}`);
  await api(portal, `?type=stb&action=get_profile&JsHttpRequest=1-xml`, token, mac).catch(() => {});
  tokenCache.set(ck, { token, at: Date.now() });
  return token;
}

// Ask the panel for an authorized (tokenized) stream URL from a stream id + mac.
async function createLink(portal, mac, streamId) {
  const token = await handshake(portal, mac);
  const cmd = `ffmpeg http://localhost/ch/${streamId}_`;
  const j = await api(
    portal,
    `?type=itv&action=create_link&cmd=${encodeURIComponent(cmd)}&series=&forced_storage=0&disable_ad=0&JsHttpRequest=1-xml`,
    token,
    mac
  );
  log("create_link", `stream ${streamId}: js=${JSON.stringify(j?.js).slice(0, 160)}`);
  const m = String(j?.js?.cmd || "").match(/https?:\/\/\S+/);
  if (!m) throw new Error(j ? `no url (js=${JSON.stringify(j.js).slice(0, 120)})` : "no/!200 response");
  return m[0];
}

async function channelsFor(portal) {
  const token = await handshake(portal);
  const genresJson = await api(portal, "?type=itv&action=get_genres&JsHttpRequest=1-xml", token);
  const genres = {};
  for (const g of genresJson?.js || []) genres[g.id] = g.title;
  const j = await api(portal, "?type=itv&action=get_all_channels&JsHttpRequest=1-xml", token);
  let data = j?.js?.data || (Array.isArray(j?.js) ? j.js : []);
  if (!data.length) data = await orderedList(portal, token);
  if (data.length) {
    log("channels", `${portal.name}: ${data.length} channels (portal API)`);
    return data
      .filter((c) => c && c.id && c.cmd)
      .map((c) => ({
        id: `${portal.key}:${c.id}`,
        title: c.name || `#${c.number || c.id}`,
        category: genres[c.tv_genre_id] || "IPTV",
        logo: c.logo && /^https?:/.test(c.logo) ? c.logo : undefined,
        portalKey: portal.key,
        cmd: c.cmd,
        streamId: streamIdFromCmd(c.cmd),
      }));
  }
  // Panel's browse API is disabled: use the local StbDatabase, filtered to this portal+mac.
  const dbRes = stbdb.load(portal.macs.map((m) => ({ host: portal.host, mac: m })));
  log("channels", `${portal.name}: ${dbRes.channels.length} channels (StbDatabase ${dbRes.ok ? dbRes.path : "not found"})`);
  return dbRes.channels.map((c, i) => ({
    id: `${portal.key}:db${i}`,
    title: c.name,
    category: c.category,
    logo: c.logo,
    portalKey: portal.key,
    dbStreams: c.streams.map((s) => {
      const sid = (s.url.match(/[?&]stream=([^&]+)/) || [])[1] || "";
      return { url: s.url, label: `${s.line} · ${s.quality}`, mac: s.mac, streamId: sid.replace(/_$/, "") };
    }),
  }));
}

// Fallback used by real MAG boxes: page through get_ordered_list (all genres).
async function orderedList(portal, token) {
  const out = [];
  const seen = new Set();
  let total = Infinity;
  for (let p = 1; p <= 200 && out.length < total; p++) {
    const j = await api(portal, `?type=itv&action=get_ordered_list&genre=*&force_ch_link_check=&fav=0&sortby=number&hd=0&p=${p}&JsHttpRequest=1-xml`, token);
    const page = j?.js?.data || [];
    if (j?.js?.total_items) total = parseInt(j.js.total_items, 10) || total;
    if (!page.length) break;
    let added = 0;
    for (const c of page) if (c && c.id && !seen.has(c.id)) { seen.add(c.id); out.push(c); added++; }
    if (!added) break;
  }
  return out;
}

const caches = new Map(); // portalKey -> {at, list}

async function getChannels(force) {
  const ps = portals();
  const out = [];
  for (const p of ps) {
    const c = caches.get(p.key);
    if (!force && c && Date.now() - c.at < TTL) {
      out.push(...c.list);
      continue;
    }
    try {
      const list = await channelsFor(p);
      caches.set(p.key, { at: Date.now(), list });
      out.push(...list);
    } catch (e) {
      log("channels", `${p.name}: ${e.message}`);
      if (c) out.push(...c.list);
    }
  }
  return out;
}

async function resolveStream(ch) {
  const portal = portals().find((p) => p.key === ch.portalKey);
  if (!portal) throw new Error("Portal not configured");

  // Channel came from the StbDatabase. The stored URL is anti-leech-blocked (453)
  // when fetched bare, so we (a) establish a handshake session for the line's mac
  // and attach its Cookie + Bearer token to the stream request, and (b) try
  // create_link to mint a tokenized URL. Whichever the panel honours, works.
  if (ch.dbStreams && ch.dbStreams.length) {
    const streams = [];
    const errs = [];
    for (const d of ch.dbStreams) {
      const sameHost = portal.host && (() => { try { return new URL(d.url).host.toLowerCase() === portal.host; } catch { return false; } })();
      let url = d.url;
      let hdr = { "User-Agent": UA };
      if (d.mac && sameHost) {
        try {
          const token = await handshake(portal, d.mac);
          hdr = { "User-Agent": UA, Referer: portalReferer(portal.url), Cookie: cookie(d.mac), Authorization: `Bearer ${token}` };
          if (d.streamId) {
            try { url = await createLink(portal, d.mac, d.streamId); } catch (e) { log("create_link", `${d.label}: ${e.message} (using stored url)`); }
          }
        } catch (e) {
          errs.push(`${d.label}: handshake ${e.message}`);
          continue;
        }
      }
      streams.push({ url, title: d.label, headers: hdr });
    }
    if (!streams.length) throw new Error(errs.join(" | ") || "no lines");
    return { streams };
  }

  // Direct play mode: build /play/live.php?mac=..&stream=..&extension=ts, no token needed.
  if (portal.mode === "direct") {
    const direct = directLink(portal, ch.cmd);
    if (direct) {
      log("create_link", `direct -> ${direct}`);
      const po = new URL(direct);
      return { url: direct, headers: { "User-Agent": UA, Referer: `${po.protocol}//${po.host}/` } };
    }
    log("create_link", `direct build failed for cmd "${ch.cmd}", falling back to create_link`);
  }

  const token = await handshake(portal);
  const j = await api(
    portal,
    `?type=itv&action=create_link&cmd=${encodeURIComponent(ch.cmd)}&series=&forced_storage=0&disable_ad=0&JsHttpRequest=1-xml`,
    token
  );
  let cmd = j?.js?.cmd;
  if (!cmd) throw new Error("create_link returned no stream");
  // cmd is like "ffmpeg http://host/stream" or "http://host/stream" (optionally "<num> http://...").
  const m = cmd.match(/https?:\/\/\S+/);
  if (!m) throw new Error("No stream URL in create_link response");
  const url = m[0];
  const po = new URL(url);
  return { url, headers: { "User-Agent": UA, Referer: `${po.protocol}//${po.host}/` } };
}

// Runs handshake + channel listing and returns the trace (MAC masked).
async function debug() {
  trace.length = 0;
  const ps = portals();
  if (!ps.length) {
    let why = "file not found";
    try {
      JSON.parse(fs.readFileSync(configPath(), "utf8"));
      why = "parsed, but no entry has both \"url\" and \"mac\"";
    } catch (e) {
      if (fs.existsSync(configPath())) why = `invalid JSON: ${e.message}`;
    }
    return [`config: ${configPath()} -> ${why}`];
  }
  endpointCache.clear();
  for (const p of ps) {
    trace.push(`[stb] portal "${p.name}": ${p.url}`);
    try {
      const list = await channelsFor(p);
      caches.set(p.key, { at: Date.now(), list });
    } catch (e) {
      log("error", e.message);
    }
  }
  return [...trace];
}

function recentTrace(n) { return trace.slice(-n); }
module.exports = { getChannels, resolveStream, apiBase, apiCandidates, portals, debug, recentTrace, enabled: () => portals().length > 0 };
