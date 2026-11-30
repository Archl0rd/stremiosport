// Minimal HLS proxy: fetches playlists/segments with the required headers,
// fixes disguised segments (MPEG-TS served as .avif/.jpg/.png, or wrapped in
// an image header) and rewrites every URI in a playlist to go through here.
// Playlists are detected by content (#EXTM3U), not by file extension.
const express = require("express");
const { unwrapPayload, tsOffset } = require("./unwrap");

const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const dec = (s) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

// Collapse accidental "//" in the path (e.g. https://host//b1/x.m3u8).
function clean(u) {
  const x = new URL(u);
  x.pathname = x.pathname.replace(/\/{2,}/g, "/");
  return x.href;
}

const looksLikePlaylist = (u) => /\.(m3u8?|txt)(\?|$)/i.test(new URL(u).pathname);

function rewrite(text, playlistUrl, headers, base) {
  const wrap = (u) => {
    const a = clean(new URL(u, playlistUrl).href);
    return `${base}/hls/${enc({ u: a, h: headers })}.${looksLikePlaylist(a) ? "m3u8" : "ts"}`;
  };
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith("#")) return t.replace(/URI="([^"]+)"/g, (_, u) => `URI="${wrap(u)}"`);
      return wrap(t);
    })
    .join("\n");
}

const baseOf = (req) => `${req.protocol}://${req.get("host")}`;

function router() {
  const r = express.Router();
  r.use((_, res, next) => {
    res.set("Access-Control-Allow-Origin", "*");
    next();
  });

  r.get("/hls/:p.:ext(m3u8|ts)", async (req, res) => {
    let u, h;
    try {
      ({ u, h } = dec(req.params.p));
    } catch {
      return res.status(400).end();
    }
    try {
      const up = await fetch(u, { headers: h, redirect: "follow", signal: AbortSignal.timeout(30000) });
      if (!up.ok) return res.status(up.status === 404 ? 404 : 502).send(`upstream ${up.status}`);
      const buf = Buffer.from(await up.arrayBuffer());
      const head = buf.subarray(0, 64).toString("utf8").replace(/^﻿/, "").trimStart();
      if (head.startsWith("#EXTM3U")) {
        res.set("Content-Type", "application/vnd.apple.mpegurl");
        res.set("Cache-Control", "no-cache");
        return res.send(rewrite(buf.toString("utf8"), up.url, h, baseOf(req)));
      }
      const ts = unwrapPayload(buf);
      if (ts) {
        res.set("Content-Type", "video/mp2t");
        return res.send(ts);
      }
      // Not TS (e.g. fMP4 segment or AES key): pass through unchanged.
      res.set("Content-Type", up.headers.get("content-type") || "application/octet-stream");
      res.send(buf);
    } catch (e) {
      res.status(502).send(String(e.message || e));
    }
  });
  // Continuous streams (live .ts from IPTV panels): pipe through without buffering.
  r.get("/pipe/:p.ts", async (req, res) => {
    let u, h;
    try {
      ({ u, h } = dec(req.params.p));
    } catch {
      return res.status(400).end();
    }
    const ac = new AbortController();
    req.on("close", () => ac.abort());
    try {
      const up = await fetch(u, { headers: h, redirect: "follow", signal: ac.signal });
      if (!up.ok || !up.body) return res.status(502).send(`upstream ${up.status}`);
      const ct = up.headers.get("content-type") || "";
      // Some panels answer with an HLS playlist anyway: handle it like /hls.
      if (/mpegurl/i.test(ct)) {
        const text = await up.text();
        res.set("Content-Type", "application/vnd.apple.mpegurl");
        return res.send(rewrite(text, up.url, h, baseOf(req)));
      }
      res.set("Content-Type", /video|octet/i.test(ct) ? ct : "video/mp2t");
      require("stream").Readable.fromWeb(up.body).on("error", () => res.end()).pipe(res);
    } catch (e) {
      if (!res.headersSent) res.status(502).send(String(e.message || e));
    }
  });
  return r;
}

// Public URL for a stream behind the proxy. HLS playlists go through /hls,
// anything else (e.g. a live .ts from an IPTV panel) is piped through /pipe.
function proxied(host, url, headers) {
  const p = enc({ u: clean(url), h: headers || {} });
  return looksLikePlaylist(url) ? `${host}/hls/${p}.m3u8` : `${host}/pipe/${p}.ts`;
}

module.exports = { router, proxied, rewrite, clean, tsOffset };
