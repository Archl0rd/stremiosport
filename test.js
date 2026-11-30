// Offline checks of the parser against fixture HTML shaped like the real site.
const assert = require("assert");
const { parseChannels, streamUrl, siteUrl, gatewayTargets } = require("./selcuk");

const home = `<html><head><title>SelcukSports HD</title></head><body>
<div id="tab5">
  <a data-url="https://player.example.net/index.php?id=selcukbeinsports1#x"><span class="name">beIN Sports 1</span><time>20:00</time></a>
  <a data-url="https://player.example.net/index.php?id=selcukbeinsports1"><span class="name">beIN Sports 1</span></a>
  <a data-url="http://insecure.example/?id=x"><span class="name">Bad</span></a>
  <a data-url="https://player.example.net/index.php?id=bad id"><span class="name">Bad2</span></a>
</div></body></html>`;
const ch = parseChannels(home);
assert.strictEqual(ch.length, 1);
assert.deepStrictEqual(ch[0], { id: "selcukbeinsports1", title: "beIN Sports 1", player: "https://player.example.net/index.php?id=selcukbeinsports1", time: "20:00" });
assert.strictEqual(parseChannels("<title>Other</title>").length, 0);

const player = `<script>this.baseStreamUrl = 'https://cdn.example.org/live/'; fetch(x + "/playlist.m3u8")</script>`;
assert.strictEqual(streamUrl(player, ch[0].player), "https://cdn.example.org/live/selcukbeinsports1/playlist.m3u8");
assert.strictEqual(streamUrl(`this.baseStreamUrl="https://a.b/p.m3u8"; const privateStream = 1;`, ch[0].player), "https://a.b/p.m3u8");
assert.strictEqual(streamUrl("nothing", ch[0].player), null);

assert.strictEqual(siteUrl("https://WWW.SelcukSportsHD1234.xyz/abc"), "https://www.selcuksportshd1234.xyz/");
assert.strictEqual(siteUrl("https://evil.com/"), null);
assert.deepStrictEqual(gatewayTargets(`<a href="https://www.selcuksportshd99.xyz/">x</a><a href="https://x.com">y</a>`, "https://www.selcuksportshd.is/"), ["https://www.selcuksportshd99.xyz/"]);
console.log("all tests passed");

const atom = require("./atomspor");
assert.deepStrictEqual(atom.bumped("https://atomsportv519.top/", 2), ["https://atomsportv520.top/", "https://atomsportv521.top/"]);
assert.strictEqual(atom.CHANNELS.length, 22);
console.log("atomspor tests passed");

const arda = require("./arda");
const ah = `<title>ArdaSpor TV</title>
<a href="https://ardaspor39.top/canli-mac/bein-sports-1"><span class="team-name">BEIN SPORTS 1</span></a>
<a href="/canli-mac/gaziantep-fk-kasimpasa"><span class="match-teams">Gaziantep FK - Kasımpaşa</span></a>
<a href="/canli-mac/al-wakrah-x"><span class="team-name">Al-Wakrah Sport C - Al-Shahaniya Spor</span></a>
<a href="/canli-mac/bein-sports-1">dup</a>`;
const al = arda.parseList(ah);
assert.deepStrictEqual(al.map((c) => [c.id, c.category]), [["bein-sports-1", "Spor Kanalları"], ["gaziantep-fk-kasimpasa", "Canlı Maçlar"], ["al-wakrah-x", "Canlı Maçlar"]]);
const cfg = Buffer.from('window.config={match:{source:"https://css.example.help//b1/tracks-v1a1/mono.m3u8",poster:""}}').toString("base64").replace(/=+$/, "");
assert.strictEqual(arda.decodeSource(`<script>eval(atob("${cfg}"))</script>`), "https://css.example.help//b1/tracks-v1a1/mono.m3u8");
console.log("arda tests passed");

// --- Taraftarium
const tara = require("./taraftarium");
const th = `<title>Taraftarium24</title>
<a class="channel-item" href="/channel.html?id=b1"><span class="channel-name">beIN Sports 1</span><span class="channel-status">7/24</span></a>
<a class="channel-item" href="/channel.html?id=patron"><span class="channel-name">Gaziantep FK - Kasımpaşa</span><span class="channel-status">20:00</span></a>
<a href="https://taraftarium1087.xyz/">mirror</a>`;
const tp = tara.parse(th, "https://taraftarium24.io/");
assert.deepStrictEqual(tp.list.map((c) => [c.id, c.category, c.stream]), [["b1", "Spor Kanalları", "b1"], ["patron~gaziantep-fk-kasimpasa", "Canlı Maçlar", "patron"]]);
assert.deepStrictEqual(tp.gateways, ["https://taraftarium1087.xyz/"]);

// --- JestYayın
const jest = require("./jestyayin");
const jc = jest.parseRows(`<a class="single-match show" href="channel?id=zirve"><div class="teams"><div class="home">BEIN SPORTS 1</div></div></a>`, "channels");
assert.deepStrictEqual(jc, [{ id: "zirve", title: "beIN Sports 1", category: "Spor Kanalları", stream: "zirve" }]);
const jm = jest.parseRows(`<a class="single-match hidden" href="channel?id=smarts"><div class="event">03:30 | Brezilya Serie A</div><div class="teams"><div class="home">Cruzeiro</div><div class="away">Bahia</div></div></a>`, "matches");
assert.strictEqual(jm[0].stream, "smarts");
assert.strictEqual(jm[0].title, "Cruzeiro - Bahia (03:30 | Brezilya Serie A)");

// --- LeoTV: build a fake player page with the same scheme and decrypt it
const leo = require("./leotv");
const crypto = require("crypto");
{
  const off = 40, key = "0123456789abcdef0123456789abcdef", iv = "fedcba9876543210";
  const c = crypto.createCipheriv("aes-256-cbc", Buffer.from(key), Buffer.from(iv));
  const ct = Buffer.concat([c.update("https://cdn.example/x/index.m3u8?md5=a&expires=1"), c.final()]).toString("base64");
  const arr = (s) => JSON.stringify([...s].map((ch) => ch.charCodeAt(0) + off));
  const page = `<div id="_vGuard" data-val="${Buffer.from(String(off)).toString("base64")}" data-enc="${Buffer.from(arr(iv)).toString("base64")}"></div>
<script>var keyArray = ${arr(key)};\n var primaryStream = decryptUrl('${ct}');</script>`;
  assert.strictEqual(leo.decryptPlayer(page), "https://cdn.example/x/index.m3u8?md5=a&expires=1");
}
const li = leo.parseItems(`<script>const serverData = [{"channel":"info","sport":"tv","home_name":"INFO"},{"channel":"trtspor","sport":"tv","home_name":"TRT Spor","home_icon":"https:\\/\\/x\\/a.png"},{"channel":"20896617","sport":"futbol","home_name":"A","away_name":"B","time":"20:00"}];</script>`);
assert.deepStrictEqual(li.map((x) => [x.id, x.category]), [["trtspor", "Ulusal & Spor Kanalları"], ["20896617~a-b", "Canlı Maçlar"]]);

// --- TRGoals
const trg = require("./trgoals");
const tg = trg.parse(`<div class="channel-item" data-url="#tivibuspor-4-canli-izle" data-name="TiViBUSPOR 4" data-target="viptv" data-source="100024"><img src="/lib/img/channels/tivibu-spor-4.png"></div>`, "https://www.trgoals183.top/");
assert.deepStrictEqual([tg[0].id, tg[0].source, tg[0].target, tg[0].logo], ["tivibuspor-4-canli-izle", "100024", "viptv", "https://www.trgoals183.top/lib/img/channels/tivibu-spor-4.png"]);

// --- VionTV: round-trip envelope + sign
const vion = require("./viontv");
{
  const pass = Buffer.from("babaylazoryarışırlar", "utf8");
  const c = crypto.createCipheriv("aes-256-cbc", crypto.createHash("sha256").update(pass).digest(), crypto.createHash("md5").update(pass).digest());
  const r = Buffer.concat([c.update('[{"id":"a"}]'), c.final()]).toString("base64");
  assert.strictEqual(vion.decryptEnvelope(JSON.stringify({ r })), '[{"id":"a"}]');
  const k = Buffer.from("tvvion01tvvion01");
  const d = crypto.createDecipheriv("aes-128-cbc", k, k);
  const pt = Buffer.concat([d.update(Buffer.from(vion.sign(), "base64url")), d.final()]).toString();
  assert.match(pt, /^\{"ts":\d{13}\}$/);
}

// --- HLS proxy helpers
const hp = require("./hlsproxy");
const tsb = Buffer.alloc(188 * 3); tsb[0] = tsb[188] = tsb[376] = 0x47;
assert.strictEqual(hp.tsOffset(Buffer.concat([Buffer.from("\x89PNGjunk", "latin1"), tsb])), 8);
console.log("provider tests passed");

// --- PNG-wrapped TS (NewTV Live / DaddyLive)
{
  const zlib = require("zlib");
  const { unwrapPayload } = require("./unwrap");
  const ts = Buffer.alloc(188 * 4); for (let i = 0; i < 4; i++) ts[i * 188] = 0x47; ts[5] = 0x99;
  const gz = zlib.gzipSync(ts);
  const payload = Buffer.concat([Buffer.from("TIKTIKPX"), Buffer.alloc(4), gz]); payload.writeUInt32BE(gz.length, 8);
  for (const ctype of [2, 6]) {
    const bpp = ctype === 6 ? 4 : 3, w = 16, h = Math.ceil(payload.length / 3 / w);
    const rgb = Buffer.alloc(w * h * 3); payload.copy(rgb);
    const rows = [];
    for (let y = 0; y < h; y++) {
      const row = Buffer.alloc(1 + w * bpp); row[0] = y % 2 ? 1 : 2; // Sub / Up filters
      const pix = Buffer.alloc(w * bpp);
      for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) pix[x * bpp + c] = rgb[(y * w + x) * 3 + c];
      if (bpp === 4) for (let x = 0; x < w; x++) pix[x * 4 + 3] = 255;
      for (let i = 0; i < pix.length; i++) {
        const pred = row[0] === 1 ? (i >= bpp ? pix[i - bpp] : 0) : (y ? rows[y - 1].pix[i] : 0);
        row[1 + i] = (pix[i] - pred) & 0xff;
      }
      rows.push({ row, pix });
    }
    const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8); return b; };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = ctype;
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows.map((r) => r.row)))), chunk("IEND", Buffer.alloc(0))]);
    assert.ok(unwrapPayload(png).equals(ts), `png ctype ${ctype}`);
  }
  assert.ok(unwrapPayload(Buffer.concat([Buffer.from("xxTIKTIKRAW"), ts])).equals(ts));
  assert.ok(unwrapPayload(Buffer.concat([Buffer.from("TIKTIKTSGZ"), gz])).equals(ts));
}
const nt = require("./newtvlive");
assert.ok(nt.LIST.length > 800 && !nt.LIST.some((c) => c.category === "Adult (18+)"));
console.log("newtv tests passed");

// --- StbTV config helpers (no network)
const stb = require("./stbtv");
assert.strictEqual(stb.apiBase("http://h:8080/c/"), "http://h:8080");
assert.strictEqual(stb.apiBase("http://h:8080/stalker_portal/server/load.php"), "http://h:8080");
assert.strictEqual(stb.apiBase("http://h:8080/portal.php"), "http://h:8080");
assert.strictEqual(stb.apiBase("http://h:8080"), "http://h:8080");
process.env.STB_CONFIG = "/tmp/_stb_test.json";
require("fs").writeFileSync(process.env.STB_CONFIG, JSON.stringify([{ name: "T", url: "http://h:8080/", mac: "00:1A:79:aa:bb:cc" }]));
assert.strictEqual(stb.portals().length, 1);
assert.strictEqual(stb.portals()[0].key, "p0");
require("fs").unlinkSync(process.env.STB_CONFIG);
delete process.env.STB_CONFIG;
console.log("stbtv tests passed");

assert.deepStrictEqual(stb.apiCandidates("http://h/stalker_portal/c/"), ["http://h/stalker_portal/server/load.php", "http://h/stalker_portal/portal.php"]);
assert.deepStrictEqual(stb.apiCandidates("http://h:8080/c/"), ["http://h:8080/server/load.php", "http://h:8080/portal.php", "http://h:8080/stalker_portal/server/load.php"]);
assert.deepStrictEqual(stb.apiCandidates("http://h:8080/portal.php"), ["http://h:8080/portal.php"]);
console.log("stb candidate tests passed");
