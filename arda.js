// ArdaSpor provider, ported from turkspor.arda (WioSpor) and updated for the
// current site layout:
//   home: a[href*="/canli-mac/<id>"]          -> channels + live matches
//   GET /channel/watch/<id>                    -> <iframe src="/loadstream.php?...&id=N">
//   GET /loadstream.php?...                    -> base64 "d2luZG93..." = window.config={match:{source:"<m3u8>"}}
const cheerio = require("cheerio");

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const DOMAINS_JSON = "https://raw.githubusercontent.com/Wiojelt/TurkSpor/main/domains.json";
const FALLBACKS = ["https://ardaspor.live/", "https://ardaspor39.top/", "https://ardaspor37.top/", "https://www.ardasporgiris.site/"];
const ID_RE = /^[a-z0-9-]{1,120}$/;
const CHANNEL_WORDS = ["BEIN", "S SPORT", "TRT", "A SPOR", "SMART", "EXXEN", "TIVIBU", "TABII", "TV8"];
const SITE_TTL = 30 * 60 * 1000;
const LIST_TTL = 5 * 60 * 1000;

let site = { url: null, at: 0 };
let cache = { list: [], at: 0 };

async function get(url, { referer, timeout = 12000 } = {}) {
  const headers = { "User-Agent": UA };
  if (referer) headers.Referer = referer;
  const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(timeout) });
  return { code: res.status, url: res.url, text: await res.text() };
}

const origin = (u) => {
  const x = new URL(u);
  return `${x.protocol}//${x.host}/`;
};

function isSource(html) {
  const t = cheerio.load(html)("title").text();
  return /ardaspor|atomsportv/i.test(t);
}

function parseList(html) {
  const $ = cheerio.load(html);
  const seen = new Set();
  const out = [];
  $("a[href*='/canli-mac/']").each((_, el) => {
    const a = $(el);
    const id = (a.attr("href") || "").split("/canli-mac/")[1]?.replace(/[/?#].*$/, "");
    if (!id || !ID_RE.test(id) || seen.has(id)) return;
    let title = a.find(".team-name, .match-teams").first().text().trim();
    if (!title) title = (a.attr("title") || "").trim() || a.text().trim();
    title = title.replace(/\s+/g, " ");
    if (!title) return;
    seen.add(id);
    const upper = title.toLocaleUpperCase("tr").replace(/İ/g, "I");
    const isChannel = CHANNEL_WORDS.some((w) => upper.includes(w)) && !/ - /.test(title);
    out.push({ id, title, category: isChannel ? "Spor Kanalları" : "Canlı Maçlar" });
  });
  // Channels first, then matches.
  return out.sort((a, b) => (a.category === b.category ? 0 : a.category === "Spor Kanalları" ? -1 : 1));
}

function decodeSource(html) {
  const b = (html.match(/(d2luZG93[A-Za-z0-9+/=]+)/) || [])[1];
  if (b) {
    const padded = b.padEnd(b.length + ((4 - (b.length % 4)) % 4), "=");
    const dec = Buffer.from(padded, "base64").toString("utf8");
    const m = dec.match(/source["']?\s*:\s*["']([^"']+)["']/);
    if (m && m[1].startsWith("https://")) return m[1];
  }
  const m = html.match(/["'](https:\/\/[^"']+\.m3u8[^"']*)["']/);
  return m ? m[1] : null;
}

async function remoteCandidates() {
  try {
    const j = JSON.parse((await get(DOMAINS_JSON, { timeout: 8000 })).text);
    const s = j?.sources?.ardaspor || {};
    return [...(s.candidates || []), ...(s.gateways || [])];
  } catch {
    return [];
  }
}

async function resolveSite(force = false) {
  if (!force && site.url && Date.now() - site.at < SITE_TTL) return site.url;
  const cands = [
    ...(process.env.ARDA_URL ? [process.env.ARDA_URL] : []),
    ...(site.url ? [site.url] : []),
    ...(await remoteCandidates()),
    ...FALLBACKS,
  ];
  for (const c of [...new Set(cands)]) {
    try {
      const r = await get(c); // follows redirects to the newest ardasporNN.top
      if (r.code !== 200 || !isSource(r.text)) continue;
      const list = parseList(r.text);
      if (!list.length) continue;
      site = { url: origin(r.url), at: Date.now() };
      cache = { list, at: Date.now() };
      return site.url;
    } catch {}
  }
  throw new Error("ArdaSpor could not be reached (all candidate domains failed).");
}

async function getChannels(force = false) {
  if (!force && cache.list.length && Date.now() - cache.at < LIST_TTL) return cache.list;
  const url = await resolveSite();
  try {
    const list = parseList((await get(url)).text);
    if (list.length) {
      cache = { list, at: Date.now() };
      return list;
    }
  } catch {}
  await resolveSite(true);
  return cache.list;
}

async function resolveStream(channel) {
  const base = await resolveSite();
  const watchUrl = new URL(`channel/watch/${encodeURIComponent(channel.id)}`, base).href;
  const watch = await get(watchUrl, { referer: new URL(`canli-mac/${channel.id}`, base).href });
  if (watch.code >= 400) throw new Error(`watch page ${watch.code}`);

  // Some pages may embed the config directly.
  let src = decodeSource(watch.text);
  if (!src) {
    const $ = cheerio.load(watch.text);
    const iframe = $("iframe[src]").first().attr("src");
    if (!iframe) throw new Error("No player iframe on watch page");
    const loadUrl = new URL(iframe, watch.url).href;
    const load = await get(loadUrl, { referer: watch.url });
    if (load.code >= 400) throw new Error(`loadstream ${load.code}`);
    src = decodeSource(load.text);
  }
  if (!src) throw new Error("Stream source not found (player layout changed)");
  return { url: src, headers: { Referer: base, Origin: base.replace(/\/$/, ""), "User-Agent": UA } };
}

module.exports = { getChannels, resolveStream, resolveSite, parseList, decodeSource };
