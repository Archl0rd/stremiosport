// SelçukSports scraping logic, ported from the WioSpor CloudStream plugin
// (turkspor.SelcukSports / SportsParser / DomainResolver).
const cheerio = require("cheerio");

const UA =
  "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const DOMAINS_JSON = "https://raw.githubusercontent.com/Wiojelt/TurkSpor/main/domains.json";
const GATEWAY = "https://www.selcuksportshd.is/";
const FALLBACKS = ["https://www.selcuksportshd14e17ba2ad.xyz/", GATEWAY];
const HOST_RE = /^(www\.)?selcuksportshd[a-z0-9]*\.(xyz|is)$/i;
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const SITE_TTL = 30 * 60 * 1000;
const CHANNEL_TTL = 5 * 60 * 1000;

async function get(url, { referer, timeout = 15000 } = {}) {
  const headers = { "User-Agent": UA };
  if (referer) headers.Referer = referer;
  const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(timeout) });
  return { code: res.status, url: res.url, text: await res.text() };
}

// --- SportsParser ---------------------------------------------------------

function siteUrl(value) {
  try {
    const u = new URL(String(value).trim());
    if (u.protocol !== "https:" || u.username || u.password) return null;
    if (u.port && u.port !== "443") return null;
    if (!HOST_RE.test(u.hostname)) return null;
    return `https://${u.hostname.toLowerCase()}/`;
  } catch {
    return null;
  }
}

function gatewayTargets(html, base) {
  const $ = cheerio.load(html);
  const out = new Set();
  $("a[href]").each((_, a) => {
    try {
      const s = siteUrl(new URL($(a).attr("href"), base).href);
      if (s) out.add(s);
    } catch {}
  });
  return [...out];
}

function queryParam(url, name) {
  try {
    return new URL(url).searchParams.get(name);
  } catch {
    return null;
  }
}

function parseChannels(html) {
  const $ = cheerio.load(html);
  if (!/selcuksports/i.test($("title").text())) return [];
  const seen = new Set();
  const list = [];
  $("#tab5 a[data-url]").each((_, el) => {
    const a = $(el);
    const title = a.find(".name").first().text().trim();
    const player = (a.attr("data-url") || "").split("#")[0];
    let u;
    try {
      u = new URL(player);
    } catch {
      return;
    }
    if (u.protocol !== "https:" || u.username) return;
    const id = queryParam(player, "id");
    if (!title || !id || !ID_RE.test(id)) return;
    const key = `${title}|${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ id, title, player, time: a.find("time").first().text().trim() });
  });
  return list;
}

function streamUrl(html, player) {
  const m = html.match(/this\.baseStreamUrl\s*=\s*['"](https:\/\/[^'"]+)['"]/);
  if (!m) return null;
  const base = m[1];
  try {
    const u = new URL(base);
    if (u.protocol !== "https:" || u.username) return null;
  } catch {
    return null;
  }
  if (/(?:const|let|var)\s+privateStream\s*=\s*1\b/.test(html)) return base;
  const id = queryParam(player, "id");
  if (id && ID_RE.test(id) && html.includes("/playlist.m3u8")) {
    return `${base.replace(/\/+$/, "")}/${id}/playlist.m3u8`;
  }
  return null;
}

// --- DomainResolver -------------------------------------------------------

let site = { url: null, at: 0 };

function domainNumber(u) {
  const m = u.match(/(\d+)/);
  return m ? parseInt(m[1], 10) : -1;
}

async function remoteCandidates() {
  try {
    const { text } = await get(DOMAINS_JSON, { timeout: 8000 });
    const arr = JSON.parse(text)?.sources?.selcuksports?.candidates || [];
    return arr.map(siteUrl).filter(Boolean);
  } catch {
    return [];
  }
}

async function verify(url) {
  try {
    const r = await get(url, { timeout: 10000 });
    if (r.code >= 400) return null;
    const final = siteUrl(r.url) || url;
    const channels = parseChannels(r.text);
    return channels.length ? { url: final, channels } : null;
  } catch {
    return null;
  }
}

async function resolveSite(force = false) {
  if (!force && site.url && Date.now() - site.at < SITE_TTL) return site.url;

  const manual = siteUrl(process.env.SELCUK_URL || "");
  const candidates = [
    ...(manual ? [manual] : []),
    ...(site.url ? [site.url] : []),
    ...(await remoteCandidates()).sort((a, b) => domainNumber(b) - domainNumber(a)),
    ...FALLBACKS,
  ];
  // Gateway page links to the current mirror(s).
  try {
    const g = await get(GATEWAY, { timeout: 10000 });
    candidates.push(...gatewayTargets(g.text, g.url));
  } catch {}

  for (const c of [...new Set(candidates)]) {
    const ok = await verify(c);
    if (ok) {
      site = { url: ok.url, at: Date.now() };
      channelCache = { list: ok.channels, at: Date.now() };
      return ok.url;
    }
  }
  throw new Error("SelçukSports could not be reached (all candidate domains failed).");
}

// --- Channels & streams ---------------------------------------------------

let channelCache = { list: [], at: 0 };

async function getChannels(force = false) {
  if (!force && channelCache.list.length && Date.now() - channelCache.at < CHANNEL_TTL) {
    return channelCache.list;
  }
  let url = await resolveSite();
  let list = [];
  try {
    list = parseChannels((await get(url)).text);
  } catch {}
  if (!list.length) {
    url = await resolveSite(true);
    list = channelCache.list;
  }
  channelCache = { list, at: Date.now() };
  return list;
}

async function resolveStream(channel) {
  const siteRef = await resolveSite();
  const page = await get(channel.player, { referer: siteRef });
  if (page.code >= 400) throw new Error(`Player did not respond (${page.code}).`);

  const m3u8 = streamUrl(page.text, channel.player);
  if (!m3u8) throw new Error("Player page structure changed; scraper needs an update.");

  const po = new URL(page.url);
  const origin = `${po.protocol}//${po.host}`;
  const referer = `${origin}/`;

  const pl = await get(m3u8, { referer, timeout: 10000 });
  if (pl.code >= 400 || !pl.text.trimStart().startsWith("#EXTM3U")) {
    throw new Error(`Stream offline or unreachable (${pl.code}).`);
  }
  return { url: pl.url || m3u8, headers: { Referer: referer, Origin: origin, "User-Agent": UA } };
}

module.exports = { getChannels, resolveStream, resolveSite, parseChannels, streamUrl, siteUrl, gatewayTargets };
