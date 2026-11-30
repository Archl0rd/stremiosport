// VionTV / "Mien TV", ported from dev.wiojelt.viontv (WioSpor).
//   GET <main>/api/channels -> {"r": b64(AES-256-CBC(key=SHA256(pass), iv=MD5(pass)))}
//     -> [{id,name,img,category,url,headers}]
//   play: url with channel headers + x-vion-sign = b64url(AES-128-CBC(k=iv="tvvion01tvvion01", {"ts":now+1d}))
const crypto = require("crypto");
const { http, cached, UA_MOBILE } = require("./util");

const MAIN = process.env.VION_URL || "https://mahmutabi.qzz.io";
const UA = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Mobile Safari/537.36";
const PASS = Buffer.from("babaylazoryarışırlar", "utf8");
const SIGN_KEY = Buffer.from("tvvion01tvvion01", "utf8");

const CATS = { ulusal: "Ulusal", spor: "Spor", sport: "Spor", haber: "Haber", belgesel: "Belgesel", sinema: "Sinema", sinemat: "Sinema", cocuk: "Çocuk", "çocuk": "Çocuk", muzik: "Müzik", "müzik": "Müzik" };
const ORDER = ["Spor", "Ulusal", "Haber", "Belgesel", "Sinema", "Çocuk", "Müzik", "Diğer"];

function decryptEnvelope(text) {
  const r = JSON.parse(text).r;
  const key = crypto.createHash("sha256").update(PASS).digest();
  const iv = crypto.createHash("md5").update(PASS).digest();
  const d = crypto.createDecipheriv("aes-256-cbc", key, iv);
  return Buffer.concat([d.update(Buffer.from(r, "base64")), d.final()]).toString("utf8");
}

function sign() {
  const c = crypto.createCipheriv("aes-128-cbc", SIGN_KEY, SIGN_KEY);
  const pt = `{"ts":${Date.now() + 86400000}}`;
  return Buffer.concat([c.update(pt, "utf8"), c.final()]).toString("base64url");
}

const load = cached(10 * 60 * 1000, async () => {
  const r = await http(`${MAIN}/api/channels`, { ua: UA, headers: { Accept: "application/json" } });
  const arr = JSON.parse(decryptEnvelope(r.text));
  const seen = new Set();
  return arr
    .filter((c) => c && c.id && c.name && c.url && !["test", "bugün"].includes(String(c.category).toLowerCase()))
    .filter((c) => (seen.has(c.id) ? false : seen.add(c.id)))
    .map((c) => ({
      id: c.id,
      title: c.name,
      category: CATS[String(c.category).toLowerCase()] || "Diğer",
      logo: c.img || undefined,
      url: c.url,
      headers: c.headers || {},
    }))
    .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category));
});

async function getChannels(force) {
  return (await load(force)) || [];
}

async function resolveStream(ch) {
  const headers = {
    Referer: "https://google.com",
    "User-Agent": UA,
    Accept: "*/*",
    "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
  };
  for (const [k, v] of Object.entries(ch.headers || {})) {
    if (!v) continue;
    for (const ek of Object.keys(headers)) if (ek.toLowerCase() === k.toLowerCase()) delete headers[ek];
    headers[k] = v;
  }
  headers["x-vion-sign"] = sign();
  return { url: ch.url, headers };
}

module.exports = { getChannels, resolveStream, decryptEnvelope, sign };
