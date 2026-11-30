const { addonBuilder, getRouter } = require("stremio-addon-sdk");
const express = require("express");
const hls = require("./hlsproxy");

const PORT = parseInt(process.env.PORT || "7000", 10);
// Address Stremio uses to reach this server. Render sets RENDER_EXTERNAL_URL automatically.
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, "");

// Stream mode per provider:
//  - direct: Stremio gets the real link and sends the headers itself (behaviorHints.proxyHeaders),
//            so no video passes through this server. Needs Stremio desktop / Android / Android TV.
//  - relay:  video goes through this server's HLS proxy (needed for disguised/wrapped segments).
// RELAY_PROVIDERS: comma list of providers that always relay (default: atom,newtv).
// RELAY_ALL=1 relays everything. RELAY_FALLBACK=0 hides the extra "via server" option on direct channels.
const csv = (s) => (s || "").split(",").map((x) => x.trim()).filter(Boolean);
const RELAY_PROVIDERS = new Set(csv(process.env.RELAY_PROVIDERS ?? "atom,newtv"));
const RELAY_ALL = process.env.RELAY_ALL === "1";
const RELAY_FALLBACK = process.env.RELAY_FALLBACK !== "0";
const DEBUG_KEY = process.env.DEBUG_KEY || "";

// Each provider: getChannels() -> [{id, title, logo?, time?, category?}], resolveStream(ch) -> {url, headers}
const PROVIDERS = {
  atom: { name: "AtomSpor", ...require("./atomspor") },
  arda: { name: "ArdaSpor", ...require("./arda") },
  tara: { name: "Taraftarium24", ...require("./taraftarium") },
  jest: { name: "JestYayın", ...require("./jestyayin") },
  leo: { name: "LeoTV", ...require("./leotv") },
  trg: { name: "TRGoals", ...require("./trgoals") },
  vion: { name: "VionTV", ...require("./viontv") },
  newtv: { name: "NewTV Live", ...require("./newtvlive") },
  stb: { name: "StbTV (your IPTV)", ...require("./stbtv") },
  selcuk: { name: "SelçukSports", ...require("./selcuk") },
};

const manifest = {
  id: "org.wiospor.turkspor",
  version: "2.2.0",
  name: "TurkSpor (WioSpor port)",
  description: "Turkish live sports channels and TV channels from AtomSpor, ArdaSpor, Taraftarium24, JestYayın, LeoTV, TRGoals, VionTV, NewTV Live and SelçukSports, plus your own MAG/Stalker IPTV portals, ported from the WioSpor CloudStream plugin.",
  resources: ["catalog", "meta", "stream"],
  types: ["tv"],
  idPrefixes: Object.keys(PROVIDERS).map((k) => `${k}:`),
  catalogs: Object.entries(PROVIDERS).map(([k, p]) => ({
    type: "tv",
    id: `${k}-live`,
    name: p.name,
    extra: [{ name: "search" }, { name: "skip" }],
  })),
  behaviorHints: { configurable: false },
};

const builder = new addonBuilder(manifest);

const toMeta = (key, c) => ({
  id: `${key}:${c.id}`,
  type: "tv",
  name: c.title,
  poster: c.logo,
  logo: c.logo,
  posterShape: "landscape",
  description: [PROVIDERS[key].name, c.category, c.time].filter(Boolean).join(" — "),
});

function split(fullId) {
  const i = fullId.indexOf(":");
  return [fullId.slice(0, i), fullId.slice(i + 1)];
}

async function findChannel(fullId) {
  const [key, id] = split(fullId);
  const p = PROVIDERS[key];
  if (!p) return [null, null];
  let c = (await p.getChannels()).find((x) => x.id === id);
  if (!c && p.getChannels.length) c = (await p.getChannels(true)).find((x) => x.id === id);
  return [key, c];
}

builder.defineCatalogHandler(async ({ id, extra }) => {
  const key = id.replace(/-live$/, "");
  const p = PROVIDERS[key];
  if (!p) return { metas: [] };
  let list = await p.getChannels();
  if (extra?.search) {
    const q = extra.search.toLocaleLowerCase("tr");
    list = list.filter((c) => c.title.toLocaleLowerCase("tr").includes(q));
  }
  const skip = parseInt(extra?.skip || "0", 10) || 0;
  return { metas: list.slice(skip, skip + 100).map((c) => toMeta(key, c)), cacheMaxAge: 300 };
});

builder.defineMetaHandler(async ({ id }) => {
  const [key, c] = await findChannel(id);
  if (!c) return { meta: null };
  return { meta: { ...toMeta(key, c), videos: [] }, cacheMaxAge: 300 };
});

// Can the player fetch this HLS link with no Referer/Origin/custom headers?
// Checks the playlist, the first variant playlist (if a master) and the first segment.
// If yes, Stremio gets the plain link and plays it directly (no local proxy, works on every client).
const PROBE_MS = 4000;
async function probeGet(u, range, headers) {
  const r = await fetch(u, {
    headers: { ...(headers || {}), ...(range ? { Range: "bytes=0-1023" } : {}) },
    redirect: "follow",
    signal: AbortSignal.timeout(PROBE_MS),
  });
  if (!r.ok && r.status !== 206) throw new Error(`HTTP ${r.status} ${u.slice(0, 90)}`);
  return { url: r.url, text: range ? "" : await r.text() };
}
const firstUri = (text) => text.split(/\r?\n/).map((x) => x.trim()).find((x) => x && !x.startsWith("#"));
const isM3u = (t) => t.trimStart().replace(/^﻿/, "").startsWith("#EXTM3U");
// Media playlist + its first segment load with no headers?
async function mediaOk(url) {
  const pl = await probeGet(url);
  if (!isM3u(pl.text) || /#EXT-X-STREAM-INF/i.test(pl.text)) return false;
  const seg = firstUri(pl.text);
  if (seg) await probeGet(new URL(seg, pl.url).href, true);
  return true;
}
// Returns a link the player can open with no headers, or null.
// 1) the link itself (master or media playlist) works bare -> that link
// 2) the master needs headers but its variant playlists don't -> the best variant's absolute URL
async function cleanLink(url, headers) {
  if (process.env.CLEAN_LINKS === "0") return null;
  try {
    if (!/\.(m3u8?|txt)(\?|$)/i.test(new URL(url).pathname)) return null;
    let master = null;
    try {
      const pl = await probeGet(url);
      if (isM3u(pl.text)) {
        if (!/#EXT-X-STREAM-INF/i.test(pl.text)) return (await mediaOk(url)) ? url : null;
        master = pl;
      }
    } catch (e) { console.log(`[probe] bare: ${e.message}`); }
    if (!master) master = await probeGet(url, false, headers);
    console.log(`[probe] with headers: ${master.text.slice(0, 160).replace(/\n/g, " | ")}`);
    if (!isM3u(master.text) || !/#EXT-X-STREAM-INF/i.test(master.text)) return null;
    // Variants, highest bandwidth first.
    const lines = master.text.split(/\r?\n/).map((x) => x.trim());
    const variants = [];
    for (let i = 0; i < lines.length; i++) {
      if (!/^#EXT-X-STREAM-INF/i.test(lines[i])) continue;
      const bw = +((lines[i].match(/BANDWIDTH=(\d+)/i) || [])[1] || 0);
      const uri = lines.slice(i + 1).find((x) => x && !x.startsWith("#"));
      if (uri) variants.push({ bw, url: new URL(uri, master.url).href });
    }
    variants.sort((a, b) => b.bw - a.bw);
    for (const v of variants.slice(0, 3)) {
      try { if (await mediaOk(v.url)) return v.url; } catch (e) { console.log(`[probe] variant: ${e.message}`); }
    }
    return null;
  } catch (e) {
    console.log(`[probe] ${e.message}`);
    return null;
  }
}

builder.defineStreamHandler(async ({ id }) => {
  const [key, c] = await findChannel(id);
  if (!c) return { streams: [] };
  try {
    const s = await PROVIDERS[key].resolveStream(c);
    const lines = s.streams || [s];
    console.log(`[stream] ${id} -> ${lines.map((l) => l.url).join(" | ")}`);
    const relayOnly = RELAY_ALL || RELAY_PROVIDERS.has(key);
    const streams = [];
    for (const l of lines) {
      const headers = l.headers || s.headers || {};
      const title = l.title ? `${c.title}\n${l.title}` : c.title;
      const relay = {
        name: `${PROVIDERS[key].name}${RELAY_ALL ? "" : "\nvia server"}`,
        title,
        url: hls.proxied(PUBLIC_URL, l.url, headers),
        behaviorHints: { notWebReady: true },
      };
      if (RELAY_ALL) { streams.push(relay); continue; }
      const bare = relayOnly ? null : await cleanLink(l.url, headers);
      console.log(`[stream] ${id}: ${bare ? `clean link ${bare}` : "not verified from server"}`);
      if (bare) {
        streams.push({ name: PROVIDERS[key].name, title, url: bare, behaviorHints: { notWebReady: true } });
      } else {
        // Server could not verify (often the CDN blocks the server's IP): offer the plain link
        // and the with-headers link; the player on the user's device fetches them itself.
        streams.push({ name: `${PROVIDERS[key].name}\nplain`, title, url: l.url, behaviorHints: { notWebReady: true } });
        streams.push({
          name: `${PROVIDERS[key].name}\nheaders`,
          title,
          url: hls.clean(l.url),
          behaviorHints: { notWebReady: true, proxyHeaders: { request: headers } },
        });
      }
      if (RELAY_FALLBACK) streams.push(relay);
    }
    return { streams, cacheMaxAge: 0 };
  } catch (e) {
    console.error(`[stream] ${id}: ${e.message}`);
    return { streams: [] };
  }
});

const app = express();
// Behind Render's HTTPS proxy: keeps rewritten playlist URLs on https.
app.set("trust proxy", true);
app.get("/healthz", (_, res) => res.send("ok"));
app.use(hls.router());
app.get("/stb/debug", async (req, res, next) => {
  // Disabled unless DEBUG_KEY is set; then requires ?key=<DEBUG_KEY>.
  if (!DEBUG_KEY || req.query.key !== DEBUG_KEY) return next();
  const stb = require("./stbtv");
  const lines = await stb.debug();
  if (req.query.play !== undefined) {
    try {
      const chans = await stb.getChannels();
      const c = chans[parseInt(req.query.play, 10) || 0];
      if (!c) lines.push("", "play test: no channel at that index");
      else {
        lines.push("", `play test: ${c.title}`);
        const r = await stb.resolveStream(c);
        for (const t of stb.recentTrace(8)) lines.push(`  · ${t}`);
        for (const s of r.streams || [r]) {
          const masked = s.url.replace(/mac=[^&]+/, "mac=***");
          let probe = "";
          try {
            const pr = await fetch(s.url, { headers: s.headers || {}, redirect: "manual", signal: AbortSignal.timeout(8000) });
            const body = await pr.arrayBuffer().catch(() => null);
            const n = body ? body.byteLength : 0;
            const b0 = n ? new Uint8Array(body)[0].toString(16) : "";
            probe = ` => HTTP ${pr.status}${pr.headers.get("location") ? " ->redirect" : ""} ${n}B ${b0 === "47" ? "(TS ✓)" : b0 ? "(0x" + b0 + ")" : ""}`;
          } catch (e) { probe = ` => ${e.message}`; }
          lines.push(`  ${(s.title || "").replace(/\n/g, " ")} ${masked}${probe}`);
        }
      }
    } catch (e) {
      lines.push("", `play test FAILED: ${e.message}`);
      try { for (const t of stb.recentTrace(8)) lines.push(`  · ${t}`); } catch {}
    }
  }
  res.type("text/plain").send(lines.join("\n"));
});
app.use(getRouter(builder.getInterface()));
app.listen(PORT, () => console.log(`Addon running: ${PUBLIC_URL}/manifest.json`));
