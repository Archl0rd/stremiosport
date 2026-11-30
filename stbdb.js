// Parse the decompiled StbDatabase.java and return channels whose stream lines
// match a given set of {host, mac} portals. Nothing is embedded in this addon;
// it reads the user's local decompiled file at runtime.
const fs = require("fs");
const path = require("path");

function dbPath() {
  if (process.env.STB_DB) return process.env.STB_DB;
  const rel = path.join(__dirname, "..", "decompiled", "sources", "dev", "wiojelt", "stbtv", "StbDatabase.java");
  if (fs.existsSync(rel)) return rel;
  const local = path.join(__dirname, "StbDatabase.java");
  return fs.existsSync(local) ? local : rel;
}

function parseCategories(src) {
  const map = {};
  const m = src.match(/CATEGORIES\s*=\s*CollectionsKt\.listOf\(new Pair\[\]\{([\s\S]*?)\}\)/);
  if (m) for (const p of m[1].matchAll(/TuplesKt\.to\("([^"]*)",\s*"([^"]*)"\)/g)) map[p[1]] = p[2];
  return map;
}

// host:port and mac from a play/live.php URL (returns null mac for non-mac panels).
function hostMac(url) {
  try {
    const u = new URL(url);
    const host = u.host.toLowerCase();
    const mac = (u.searchParams.get("mac") || "").toUpperCase() || null;
    return { host, mac };
  } catch {
    return { host: null, mac: null };
  }
}

function parse(src) {
  const cats = parseCategories(src);
  const channels = [];
  const re = /new StbChannel\(\s*"((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)",\s*CollectionsKt\.listOf\(new StbStream\[\]\{([\s\S]*?)\}\)\s*\)\s*\)/g;
  let m;
  while ((m = re.exec(src))) {
    const [, id, name, logo, cat, streamsBlock] = m;
    const streams = [];
    for (const s of streamsBlock.matchAll(/new StbStream\("((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)",\s*"((?:[^"\\]|\\.)*)"\)/g)) {
      const url = s[3];
      const { host, mac } = hostMac(url);
      streams.push({ line: s[1], quality: s[2], url, host, mac });
    }
    channels.push({ id, name, logo: /^https?:/.test(logo) ? logo : undefined, category: cats[cat] || cat, streams });
  }
  return channels;
}

// Channels that have at least one stream on one of the given portals.
// portals: [{host, mac}] with host like "zerotv.eu:8080", mac uppercased or null.
function channelsForPortals(portals, src) {
  const want = portals.map((p) => ({ host: (p.host || "").toLowerCase(), mac: (p.mac || "").toUpperCase() || null }));
  const matchStream = (s) => want.some((w) => w.host === s.host && (w.mac ? w.mac === s.mac : true));
  const out = [];
  for (const ch of parse(src)) {
    const mine = ch.streams.filter(matchStream);
    if (mine.length) out.push({ ...ch, streams: mine });
  }
  return out;
}

function load(portals) {
  const p = dbPath();
  if (!fs.existsSync(p)) return { ok: false, path: p, channels: [] };
  const src = fs.readFileSync(p, "utf8");
  return { ok: true, path: p, channels: channelsForPortals(portals, src) };
}

module.exports = { load, parse, channelsForPortals, hostMac, dbPath };
