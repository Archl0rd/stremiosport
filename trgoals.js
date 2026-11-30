// TRGoals, ported from turkspor.trgoals (WioSpor).
//   home: .channel-item, ul.match-list li  [data-url data-name data-target data-source]
//   data-target == "m3u8"  -> data-source is the stream URL
//   otherwise POST <main>/auth.php  (viptv: channel=<source>, else id=<source>)
//     -> {"URL": "...m3u8", "TOKEN": "..."}  play with headers usertoken=<TOKEN>, pl=TrGoals
const cheerio = require("cheerio");
const { http, cached, slug, UA_MOBILE } = require("./util");

const START = parseInt(process.env.TRGOALS_N || "183", 10);
const TTL = 30 * 60 * 1000;
let site = { url: process.env.TRGOALS_URL || null, at: 0 };

function parse(html, base) {
  const $ = cheerio.load(html);
  const out = [];
  const seen = new Set();
  $(".channel-item, ul.match-list li").each((_, el) => {
    const e = $(el);
    const src = (e.attr("data-source") || "").trim();
    const target = (e.attr("data-target") || "").trim();
    let name = (e.attr("data-name") || e.text() || "").replace(/<[^>]+>/g, "").trim().replace(/\s+/g, " ");
    const url = (e.attr("data-url") || "").replace(/^#/, "");
    if (!src || !name) return;
    const id = slug(url || name) || src;
    if (seen.has(id)) return;
    seen.add(id);
    const img = e.find("img").attr("src");
    out.push({
      id,
      title: name,
      category: e.is("li") ? "Canlı Maçlar" : "Spor Kanalları",
      logo: img ? new URL(img, base).href : undefined,
      source: src,
      target,
    });
  });
  return out;
}

async function tryDomain(url) {
  try {
    const r = await http(url, { ua: UA_MOBILE });
    if (r.code !== 200) return null;
    const host = new URL(r.url).hostname;
    if (!/(^|\.)trgoals\d+\.top$/i.test(host)) return null; // redirected away (e.g. to YouTube)
    const base = `https://${host}/`;
    const list = parse(r.text, base);
    return list.length ? { base, list } : null;
  } catch {
    return null;
  }
}

const load = cached(5 * 60 * 1000, async () => {
  if (site.url && Date.now() - site.at < TTL) {
    const ok = await tryDomain(site.url);
    if (ok) return ok;
  }
  const n0 = site.url ? parseInt((site.url.match(/trgoals(\d+)/) || [])[1] || START, 10) : START;
  for (const n of [n0, n0 + 1, n0 + 2, n0 + 3, n0 + 4, n0 + 5, n0 - 1]) {
    for (const u of [`https://www.trgoals${n}.top/`, `https://trgoals${n}.top/`]) {
      const ok = await tryDomain(u);
      if (ok) {
        site = { url: ok.base, at: Date.now() };
        return ok;
      }
    }
  }
  return null;
});

async function getChannels(force) {
  return (await load(force))?.list || [];
}

async function resolveStream(ch) {
  const { base } = (await load()) || {};
  if (!base) throw new Error("No working TRGoals domain");
  const headers = { Referer: base, "User-Agent": UA_MOBILE };
  if (ch.target === "m3u8" && /^https?:/.test(ch.source)) return { url: ch.source, headers };
  const key = ch.target === "viptv" ? "channel" : "id";
  const r = await http(new URL("auth.php", base).href, {
    method: "POST",
    ua: UA_MOBILE,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      Origin: base.replace(/\/$/, ""),
      Referer: base,
    },
    body: new URLSearchParams({ [key]: ch.source }).toString(),
  });
  let auth;
  try {
    auth = JSON.parse(r.text);
  } catch {
    throw new Error(`auth.php returned non-JSON (${r.code})`);
  }
  const url = /^https?:/.test(auth.URL || "") ? auth.URL : /^https?:/.test(ch.source) ? ch.source : null;
  if (!url) throw new Error("Stream not active");
  if (auth.TOKEN) Object.assign(headers, { usertoken: auth.TOKEN, pl: "TrGoals" });
  return { url, headers };
}

module.exports = { getChannels, resolveStream, parse };
