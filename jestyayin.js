// JestYayın, ported from turkspor.jestyayin (WioSpor). Uses the data-reality.com API
// shared by JestYayın/KralSports:
//   channels.php / matches.php -> a.single-match[href*="channel?id="]
//   domain.php                 -> {"baseurl":"https://<cdn>/"}  stream = baseurl + id + "/mono.m3u8"
const cheerio = require("cheerio");
const { http, cached, slug, UA_MOBILE } = require("./util");

const API = "https://data-reality.com";
const SITE = "https://www.jestyayin970.com/";
const PLAYER_ORIGIN = "https://kralsportshd.com/";

const NAMES = {
  zirve: "beIN Sports 1", b2: "beIN Sports 2", b3: "beIN Sports 3", b4: "beIN Sports 4", b5: "beIN Sports 5",
  bm1: "beIN Sports Max 1", bm2: "beIN Sports Max 2", ss: "S Sport", ss2: "S Sport 2", smarts: "Smart Spor",
  sms2: "Smart Spor 2", t1: "Tivibu Spor 1", t2: "Tivibu Spor 2", t3: "Tivibu Spor 3", t4: "Tivibu Spor 4",
  ex7: "Tabii Spor", ex1: "Tabii Spor 1", ex2: "Tabii Spor 2", ex3: "Tabii Spor 3", ex4: "Tabii Spor 4",
  ex5: "Tabii Spor 5", ex6: "Tabii Spor 6", eu1: "Eurosport 1", eu2: "Eurosport 2", trt1: "TRT 1",
  trtspor: "TRT Spor", trtspor2: "TRT Spor Yıldız", as: "A Spor", atv: "ATV", tv8: "TV8", tv85: "TV8.5",
};

function parseRows(html, kind) {
  const $ = cheerio.load(html);
  const out = [];
  $("a.single-match[href*='channel?id=']").each((_, el) => {
    const a = $(el);
    const id = (a.attr("href").split("channel?id=")[1] || "").split(/[&#]/)[0];
    if (!/^[a-z0-9_-]{1,40}$/i.test(id)) return;
    const home = a.find(".teams .home, .match-name, .match-title").first().text().trim();
    const away = a.find(".teams .away").first().text().trim();
    const event = a.find(".event").first().text().trim().replace(/\s+/g, " ");
    if (kind === "channels") {
      out.push({ id, title: NAMES[id] || home || id, category: "Spor Kanalları", stream: id });
    } else {
      if (!home) return;
      const title = away ? `${home} - ${away}` : home;
      out.push({
        id: `${id}~${slug(title)}`,
        title: event ? `${title} (${event})` : title,
        category: "Canlı Maçlar",
        stream: id,
      });
    }
  });
  return out;
}

const load = cached(5 * 60 * 1000, async () => {
  const headers = { Referer: SITE };
  const [c, m] = await Promise.allSettled([
    http(`${API}/channels.php`, { ua: UA_MOBILE, headers }),
    http(`${API}/matches.php`, { ua: UA_MOBILE, headers }),
  ]);
  const seen = new Set();
  const list = [];
  for (const [r, kind] of [[c, "channels"], [m, "matches"]]) {
    if (r.status !== "fulfilled" || r.value.code !== 200) continue;
    for (const row of parseRows(r.value.text, kind)) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      list.push(row);
    }
  }
  return list;
});

const baseUrl = cached(10 * 60 * 1000, async () => {
  const r = await http(`${API}/domain.php`, { ua: UA_MOBILE, headers: { Referer: SITE } });
  const b = JSON.parse(r.text).baseurl;
  if (!b || !b.startsWith("https://")) throw new Error("no baseurl");
  return b;
});

async function getChannels(force) {
  return (await load(force)) || [];
}

async function resolveStream(ch) {
  const base = await baseUrl();
  return {
    url: `${base.replace(/\/+$/, "")}/${ch.stream}/mono.m3u8`,
    headers: { Referer: PLAYER_ORIGIN, Origin: PLAYER_ORIGIN.replace(/\/$/, ""), "User-Agent": UA_MOBILE },
  };
}

module.exports = { getChannels, resolveStream, parseRows };
