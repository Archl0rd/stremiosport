// AtomSpor provider, ported from turkspor.atomspor.AtomSporProvider (WioSpor).
// Flow: find live atomsportv domain -> read teletvNN.top host from its HTML ->
// GET https://{teletv}/load/yayinlink.php?id={channel} -> JSON {deismackanal|URL} = m3u8.

const UA = "Mozilla/5.0";
const DOMAINS_JSON = "https://raw.githubusercontent.com/Wiojelt/TurkSpor/main/domains.json";
const START = "https://atomsportv519.top/";
const TTL = 30 * 60 * 1000;

const LOGO = "https://raw.githubusercontent.com/tv-logo/tv-logos/main/countries";
const CHANNELS = [
  ["bein-sports-1", "beIN Sports 1", "beIN Sports", `${LOGO}/international/beinsports/old/horizontal/bein-sports-1-hz-int.png`],
  ["bein-sports-2", "beIN Sports 2", "beIN Sports", `${LOGO}/international/beinsports/old/horizontal/bein-sports-2-hz-int.png`],
  ["bein-sports-3", "beIN Sports 3", "beIN Sports", `${LOGO}/international/beinsports/old/horizontal/bein-sports-3-hz-int.png`],
  ["bein-sports-4", "beIN Sports 4", "beIN Sports", `${LOGO}/international/beinsports/old/horizontal/bein-sports-4-hz-int.png`],
  ["bein-sports-5", "beIN Sports 5", "beIN Sports", `${LOGO}/international/beinsports/old/horizontal/bein-sports-5-hz-int.png`],
  ["bein-sports-max-1", "beIN Sports Max 1", "beIN Sports", `${LOGO}/international/beinsports/old/horizontal/bein-sports-1-max-hz-int.png`],
  ["bein-sports-max-2", "beIN Sports Max 2", "beIN Sports", `${LOGO}/international/beinsports/old/horizontal/bein-sports-2-max-hz-int.png`],
  ["s-sport", "S Sport 1", "S Sport & Tivibu", `${LOGO}/turkey/s-sport-tr.png`],
  ["s-sport-2", "S Sport 2", "S Sport & Tivibu", `${LOGO}/turkey/s-sport-2-tr.png`],
  ["tivibu-spor-1", "Tivibu Spor 1", "S Sport & Tivibu", "https://i.imgur.com/qvrKQY3.png"],
  ["tivibu-spor-2", "Tivibu Spor 2", "S Sport & Tivibu", "https://i.imgur.com/fZMSjNE.png"],
  ["tivibu-spor-3", "Tivibu Spor 3", "S Sport & Tivibu", "https://i.imgur.com/xLrgt2O.png"],
  ["tivibu-spor-4", "Tivibu Spor 4", "S Sport & Tivibu", "https://i.imgur.com/LgGxe7z.png"],
  ["smart-spor", "Smart Spor 1", "Exxen & Smart Spor", `${LOGO}/turkey/spor-smart-hd-tr.png`],
  ["smart-spor-2", "Smart Spor 2", "Exxen & Smart Spor", "https://i.imgur.com/qyUKCUa.png"],
  ["exxen-spor-1", "Exxen Spor 1", "Exxen & Smart Spor", "https://upload.wikimedia.org/wikipedia/commons/d/db/Exxen.png"],
  ["exxen-spor-2", "Exxen Spor 2", "Exxen & Smart Spor", "https://upload.wikimedia.org/wikipedia/commons/d/db/Exxen.png"],
  ["exxen-spor-3", "Exxen Spor 3", "Exxen & Smart Spor", "https://upload.wikimedia.org/wikipedia/commons/d/db/Exxen.png"],
  ["exxen-spor-4", "Exxen Spor 4", "Exxen & Smart Spor", "https://upload.wikimedia.org/wikipedia/commons/d/db/Exxen.png"],
  ["tv8-5", "TV8.5", "Ulusal & Spor Kanalları", `${LOGO}/turkey/tv85-tr.png`],
  ["trt-spor", "TRT Spor", "Ulusal & Spor Kanalları", `${LOGO}/turkey/trt-spor-tr.png`],
  ["a-spor", "A Spor", "Ulusal & Spor Kanalları", `${LOGO}/turkey/a-spor-tr.png`],
].map(([id, title, category, logo]) => ({ id, title, category, logo }));

let state = { mainUrl: START, teletv: "teletv15.top", at: 0 };

async function get(url, { referer, timeout = 10000 } = {}) {
  const headers = { "User-Agent": UA };
  if (referer) headers.Referer = referer;
  const res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(timeout) });
  return { code: res.status, url: res.url, text: await res.text() };
}

// "https://atomsportv519.top/" -> next numbered domains, like the plugin's (\d+) bump.
function bumped(url, n = 3) {
  try {
    const host = new URL(url).hostname;
    const m = [...host.matchAll(/\d+/g)].pop();
    if (!m) return [];
    const base = parseInt(m[0], 10);
    return Array.from({ length: n }, (_, i) => {
      const h = host.slice(0, m.index) + (base + i + 1) + host.slice(m.index + m[0].length);
      return `https://${h}/`;
    });
  } catch {
    return [];
  }
}

async function updateDomain(force = false) {
  if (!force && state.at && Date.now() - state.at < TTL) return state;
  const cands = new Set();
  if (process.env.ATOM_URL) cands.add(process.env.ATOM_URL);
  cands.add(state.mainUrl);
  try {
    const j = JSON.parse((await get(DOMAINS_JSON, { timeout: 8000 })).text);
    for (const c of j?.sources?.atomspor?.candidates || []) if (c && c.trim()) cands.add(c.trim());
  } catch {}
  for (const c of [...cands]) bumped(c).forEach((b) => cands.add(b));

  for (const c of cands) {
    try {
      const r = await get(c);
      if (r.code !== 200) continue;
      const u = new URL(r.url);
      state.mainUrl = `${u.protocol}//${u.host}/`;
      const m = r.text.match(/https:\/\/(teletv\d+\.top)\/load\//);
      if (m) state.teletv = m[1];
      state.at = Date.now();
      return state;
    } catch {}
  }
  state.at = Date.now(); // keep last known values; retry after TTL
  return state;
}

async function getChannels() {
  return CHANNELS;
}

async function resolveStream(channel) {
  const { mainUrl, teletv } = await updateDomain();
  const api = `https://${teletv}/load/yayinlink.php?id=${encodeURIComponent(channel.id)}`;
  const r = await get(api, { referer: mainUrl });
  let json;
  try {
    json = JSON.parse(r.text);
  } catch {
    throw new Error(`yayinlink returned non-JSON (${r.code})`);
  }
  const url = (json.deismackanal || json.URL || "").replace(/\\\//g, "/").trim();
  if (!url) throw new Error("No stream URL in yayinlink response");
  return { url, headers: { Referer: mainUrl, "User-Agent": UA } };
}

module.exports = { getChannels, resolveStream, updateDomain, bumped, CHANNELS };
