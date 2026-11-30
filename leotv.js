// LeoTV, ported from turkspor.leotv (WioSpor).
//   home: const serverData = [ {channel, home_name, away_name, league, time, sport, home_icon}, ... ];
//   player: https://bc4liveiframe1001.shop/player/player2.php?id=<channel>
//     <div id="_vGuard" data-val=b64(offset) data-enc=b64(JSON ivArray)>, var keyArray=[...]
//     key/iv = chars(arr[i] - offset); primaryStream = AES-CBC-decrypt(b64)
const crypto = require("crypto");
const { http, cached, slug, UA_DESKTOP } = require("./util");

const SITE = process.env.LEOTV_URL || "https://leograndtv11.com";
const PLAYER = "https://bc4liveiframe1001.shop/player/player2.php?id=";

function category(item) {
  const c = String(item.channel).toLowerCase();
  if (item.sport !== "tv") return "Canlı Maçlar";
  if (c.includes("bein")) return "beIN Sports";
  if (c.includes("tabii")) return "Tabii Spor";
  if (c.includes("plus") || c.includes("tivibu") || c.includes("s-sport")) return "S Sport & Tivibu";
  return "Ulusal & Spor Kanalları";
}

function parseItems(html) {
  const m = html.match(/const\s+serverData\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return [];
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    return [];
  }
  const seen = new Set();
  const out = [];
  for (const it of data) {
    if (!it || !it.channel || it.channel === "info") continue;
    const ch = String(it.channel);
    const title = it.away_name ? `${it.home_name} - ${it.away_name}` : String(it.home_name || ch);
    const isTv = it.sport === "tv";
    const id = isTv ? ch : `${ch}~${slug(title)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: isTv ? title : `${title}${it.time ? ` (${it.time})` : ""}`,
      category: category(it),
      logo: it.home_icon ? String(it.home_icon).replace(/\\\//g, "/") : undefined,
      stream: ch,
      league: it.league,
    });
  }
  const order = ["beIN Sports", "S Sport & Tivibu", "Tabii Spor", "Ulusal & Spor Kanalları", "Canlı Maçlar"];
  return out.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
}

function decryptPlayer(html) {
  const val = (html.match(/id=["']_vGuard["'][^>]*data-val=["']([^"']+)/) || html.match(/data-val=["']([^"']+)["'][^>]*id=["']_vGuard/) || [])[1];
  const enc = (html.match(/id=["']_vGuard["'][^>]*data-enc=["']([^"']+)/) || html.match(/data-enc=["']([^"']+)["'][^>]*id=["']_vGuard/) || [])[1];
  const keyArr = (html.match(/var\s+keyArray\s*=\s*(\[[^\]]+\]);/) || [])[1];
  const ct = (html.match(/var\s+primaryStream\s*=\s*decryptUrl\(['"]([^'"]+)/) || [])[1];
  if (!val || !enc || !keyArr || !ct) throw new Error("LeoTV player layout changed");
  const off = parseInt(Buffer.from(val, "base64").toString(), 10);
  const restore = (arr) => Buffer.from(arr.map((c) => String.fromCharCode(c - off)).join(""), "utf8");
  const key = restore(JSON.parse(keyArr));
  const iv = restore(JSON.parse(Buffer.from(enc, "base64").toString()));
  const algo = key.length === 32 ? "aes-256-cbc" : key.length === 24 ? "aes-192-cbc" : "aes-128-cbc";
  const d = crypto.createDecipheriv(algo, key, iv);
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
}

const load = cached(5 * 60 * 1000, async () => parseItems((await http(SITE + "/", { headers: { Referer: SITE + "/" } })).text));

async function getChannels(force) {
  return (await load(force)) || [];
}

async function resolveStream(ch) {
  const r = await http(PLAYER + encodeURIComponent(ch.stream), { headers: { Referer: SITE + "/" } });
  if (r.code >= 400) throw new Error(`LeoTV player ${r.code}`);
  const url = decryptPlayer(r.text);
  if (!url.startsWith("http")) throw new Error("LeoTV decrypt failed");
  return { url, headers: { Referer: "https://bc4liveiframe1001.shop/", "User-Agent": UA_DESKTOP } };
}

module.exports = { getChannels, resolveStream, parseItems, decryptPlayer };
