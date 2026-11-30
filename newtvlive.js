// NewTV Live, ported from dev.wiojelt.newtvlive (WioSpor). It is a DaddyLive front-end:
//   channel list: embedded in the plugin (newtv_channels.json, 849 channels)
//   GET https://{dlive.sx|dlhd.pk}/stream/stream-<id>.php  (Referer tv.newtane.com) -> <iframe src=...>
//     fallback: https://dembed.st/premiumtv/daddy.php?id=<id>
//   GET player (Referer dlive.sx, embedded) -> const CHANNEL / EDGE / SRC (m3u8)
//   GET <EDGE>/api/playlist-token?slug=<CHANNEL> -> {"token"}  stream = SRC + "t=<token>&_=<now>"
//   Segments are often wrapped in PNG images; hlsproxy strips that.
const path = require("path");
const { http } = require("./util");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const EMBED = "https://dembed.st/";
const SHOW_ADULT = process.env.NEWTV_ADULT === "1";
const ORDER = ["Sports", "General / Regional", "News", "Movies & Entertainment", "Kids", "Music", "Adult (18+)"];

const ALL = require(path.join(__dirname, "newtv_channels.json"));
const LIST = ALL.filter((c) => SHOW_ADULT || c.category !== "Adult (18+)")
  .map((c) => ({ ...c, logo: /assets\/newtvlive\.png$/.test(c.logo) ? undefined : c.logo }))
  .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category));

const iframeHeaders = (referer) => ({
  Referer: referer,
  "Sec-Fetch-Dest": "iframe",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Site": "cross-site",
});

async function findPlayer(id) {
  for (const base of ["https://dlive.sx/stream/stream-", "https://dlhd.pk/stream/stream-"]) {
    try {
      const r = await http(`${base}${encodeURIComponent(id)}.php`, { ua: UA, headers: { Referer: "https://tv.newtane.com/" } });
      if (r.code !== 200) continue;
      const m = r.text.match(/<iframe[^>]+src=["']([^"']+)["']/g) || [];
      for (const tag of m) {
        let src = tag.match(/src=["']([^"']+)["']/)[1];
        if (src.startsWith("//")) src = "https:" + src;
        if (/^https?:\/\//.test(src) && !/javascript:|crwdcntrl|histats|ads/i.test(src)) return { src, referer: new URL(r.url).origin + "/" };
      }
    } catch {}
  }
  return { src: `${EMBED}premiumtv/daddy.php?id=${encodeURIComponent(id)}`, referer: "https://dlive.sx/" };
}

async function getChannels() {
  return LIST;
}

async function resolveStream(ch) {
  const { src, referer } = await findPlayer(ch.id);
  let page = await http(src, { ua: UA, headers: iframeHeaders(referer) });
  if (page.code === 403 && referer !== "https://dlive.sx/") page = await http(src, { ua: UA, headers: iframeHeaders("https://dlive.sx/") });
  if (page.code >= 400) throw new Error(`player ${page.code}`);
  const t = page.text;
  const g = (re) => (t.match(re) || [])[1];
  const channel = g(/const\s+CHANNEL\s*=\s*["']([^"']+)["']/);
  const edge = g(/const\s+EDGE\s*=\s*["']([^"']+)["']/);
  const m3u8 = g(/const\s+SRC\s*=\s*["']([^"']+\.m3u8[^"']*)["']/) || g(/["'](https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)["']/);
  if (!m3u8) throw new Error("No stream in DaddyLive player (layout changed or blocked)");

  const playerOrigin = new URL(page.url).origin;
  const headers = { Referer: playerOrigin + "/", Origin: playerOrigin, "User-Agent": UA };
  let url = new URL(m3u8, page.url).href;

  if (channel) {
    const host = edge ? (/^https?:/.test(edge) ? edge : `https://${edge}`) : new URL(url).origin;
    try {
      const tr = await http(`${host.replace(/\/+$/, "")}/api/playlist-token?slug=${encodeURIComponent(channel)}`, {
        ua: UA,
        headers: { Referer: EMBED, Origin: EMBED.replace(/\/$/, "") },
      });
      const token = JSON.parse(tr.text).token;
      if (token) url += `${url.includes("?") ? "&" : "?"}t=${encodeURIComponent(token)}&_=${Date.now()}`;
    } catch {}
  }
  return { url, headers };
}

module.exports = { getChannels, resolveStream, LIST };
