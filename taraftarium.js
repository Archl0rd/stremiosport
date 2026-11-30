// Taraftarium24 / iNatTV, ported from turkspor.taraftarium (WioSpor).
//   home: a.channel-item[href="/channel.html?id=<id>"] with .channel-name / .channel-status
//   player page: CONFIG.baseUrl: 'https://<cdn>/'  ->  stream = baseUrl + <id> + "/mono.m3u8"
const cheerio = require("cheerio");
const { http, domainCandidates, origin, cached, slug, UA_MOBILE } = require("./util");

const HOST_RE = /^(www\.)?(taraftarium[0-9]*\.(xyz|ch|io)|inattv[0-9]+\.xyz)$/i;
const FALLBACKS = ["https://taraftarium24.io/", "https://taraftarium1087.xyz/", "https://inattv1329.xyz/"];
const ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;

const siteUrl = (v) => {
  try {
    const u = new URL(String(v).trim());
    return u.protocol === "https:" && HOST_RE.test(u.hostname) ? `https://${u.hostname.toLowerCase()}/` : null;
  } catch {
    return null;
  }
};

function parse(html, base) {
  const $ = cheerio.load(html);
  const title = $("title").text();
  if (!/taraftarium|inat tv/i.test(title)) return { list: [], gateways: [] };
  const gateways = [];
  $("a[href]").each((_, a) => {
    try {
      const s = siteUrl(new URL($(a).attr("href"), base).href);
      if (s && s !== base) gateways.push(s);
    } catch {}
  });
  const list = [];
  const seen = new Set();
  $("a.channel-item[href]").each((_, el) => {
    const a = $(el);
    let player;
    try {
      player = new URL(a.attr("href"), base).href;
    } catch {
      return;
    }
    const id = new URL(player).searchParams.get("id");
    const name = a.find(".channel-name").first().text().trim().replace(/\s+/g, " ");
    const status = a.find(".channel-status").first().text().trim();
    if (!id || !ID_RE.test(id) || !name) return;
    const is247 = status === "7/24";
    const key = is247 ? id : `${id}~${slug(name)}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({
      id: key,
      title: is247 ? name : `${name}${status ? ` (${status})` : ""}`,
      category: is247 ? "Spor Kanalları" : "Canlı Maçlar",
      player,
      stream: id,
    });
  });
  list.sort((a, b) => (a.category === b.category ? 0 : a.category === "Spor Kanalları" ? -1 : 1));
  return { list, gateways: [...new Set(gateways)] };
}

const load = cached(5 * 60 * 1000, async () => {
  const { candidates, gateways } = await domainCandidates("taraftarium24");
  const queue = [...new Set([process.env.TARAFTARIUM_URL, ...candidates, ...gateways, ...FALLBACKS].filter(Boolean))];
  const tried = new Set();
  while (queue.length) {
    const c = queue.shift();
    if (tried.has(c)) continue;
    tried.add(c);
    try {
      const r = await http(c, { ua: UA_MOBILE });
      if (r.code !== 200) continue;
      const base = origin(r.url);
      const { list, gateways: g } = parse(r.text, base);
      if (list.length) return { base, list };
      queue.push(...g); // gateway page: follow links to the real mirror
    } catch {}
  }
  return null;
});

async function getChannels(force) {
  return (await load(force))?.list || [];
}

async function resolveStream(ch) {
  const { base } = (await load()) || {};
  const page = await http(ch.player, { ua: UA_MOBILE, headers: base ? { Referer: base } : {} });
  if (page.code >= 400) throw new Error(`player page ${page.code}`);
  const m = page.text.match(/baseUrl\s*:\s*['"](https:\/\/[^'"]+)['"]/);
  if (!m) throw new Error("baseUrl not found (player layout changed)");
  const url = `${m[1].replace(/\/+$/, "")}/${ch.stream}/mono.m3u8`;
  const po = origin(page.url);
  return { url, headers: { Referer: po, Origin: po.replace(/\/$/, ""), "User-Agent": UA_MOBILE } };
}

module.exports = { getChannels, resolveStream, parse };
