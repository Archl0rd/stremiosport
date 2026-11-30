# stremio-selcuksports (TurkSpor)

Stremio port of WioSpor CloudStream providers:

- **AtomSpor** (`atomspor.js`): 22 fixed channels. The domain comes from `domains.json` plus numbered fallbacks, the `teletvNN.top` host is read from the site, and `/load/yayinlink.php?id=<channel>` returns the m3u8 as JSON. Override the domain with `ATOM_URL`.
- **ArdaSpor** (`arda.js`): channels and live matches are read from the homepage's `/canli-mac/<id>` links. The stream comes from `/channel/watch/<id>`, then the `loadstream.php` iframe, then the base64 `window.config.match.source`. The domain comes from `domains.json` and follows redirects to the newest `ardasporNN.top`. Override it with `ARDA_URL`.
- **Taraftarium24 / İnatTV** (`taraftarium.js`): `channel.html?id=` → `baseUrl` + `<id>/mono.m3u8`. Has 7/24 channels plus today's matches, and follows the `taraftarium24.io` gateway to the current mirror. Override with `TARAFTARIUM_URL`.
- **JestYayın** (`jestyayin.js`): the `data-reality.com` API (`channels.php`, `matches.php`, `domain.php`) gives `baseurl` + `<id>/mono.m3u8`.
- **LeoTV** (`leotv.js`): reads `serverData` from the homepage. The player page's AES-CBC-encrypted `primaryStream` is decrypted the same way the site does it.
- **TRGoals** (`trgoals.js`): `.channel-item` data attributes, then `POST /auth.php` returns `{URL, TOKEN}`, played with the `usertoken` and `pl` headers. It probes `trgoals<N>.top`. Override with `TRGOALS_URL` or `TRGOALS_N`.
- **VionTV** (`viontv.js`): the AES-encrypted `/api/channels` list (≈150 TV channels) is played with a generated `x-vion-sign` header.
- **NewTV Live** (`newtvlive.js`): the plugin's built-in list of ≈830 channels (adult channels are hidden unless `NEWTV_ADULT=1`), played through DaddyLive (`dlhd`/`dembed.st`, playlist token). The video pieces come hidden inside PNG images, and `unwrap.js` decodes them.
- **StbTV (your IPTV)** (`stbtv.js`): a MAG / Stalker-portal client for **your own** IPTV subscriptions. It ships no accounts — you create `stb_portals.json` next to the code (see `stb_portals.example.json`):
  ```json
  [ { "name": "My IPTV", "url": "http://your-portal-host:8080/", "mac": "00:1A:79:XX:XX:XX" } ]
  ```
  It handshakes and tries the portal's own channel list (`get_all_channels` / `get_ordered_list`). Many panels keep that browse API switched off and return nothing — in that case it reads the channel lineup from the decompiled `StbDatabase.java` (`../decompiled/sources/dev/wiojelt/stbtv/StbDatabase.java`, or set `STB_DB`), keeping only the lines whose host **and** MAC match a portal you listed. Those entries are already complete `play/live.php` links, played directly. Add `"mode": "direct"` to build `play/live.php?mac=..&stream=..&extension=ts` yourself when the portal API does list channels but `create_link` is unreliable. `STB_CONFIG` points elsewhere for the config file; with no config file the catalog is empty.
- **SelçukSports** (`selcuk.js`): currently broken upstream. The site's new obfuscated player no longer exposes `baseStreamUrl`.

## Run

```
npm install
npm start
```

Then in Stremio: Add-ons → paste `http://127.0.0.1:7000/manifest.json` → Install.
The channels appear under Discover → TV, with one catalog per source.

Options (environment variables):
- `PORT` — server port (default 7000)
- `SELCUK_URL` — force a site address, e.g. `https://www.selcuksportshd123.xyz/`

## How it works

1. Finds the working domain: `SELCUK_URL`, then `domains.json` from Wiojelt/TurkSpor, then the built-in fallbacks, then the mirrors linked from the `selcuksportshd.is` gateway. A domain counts as working if its title contains "SelcukSports" and `#tab5` lists channels.
2. Channels come from `#tab5 a[data-url]`. The `data-url` is the player page and `?id=` is the channel id.
3. The player page is fetched with the site as Referer. The stream is `this.baseStreamUrl` (when `privateStream = 1`) or `{baseStreamUrl}/{id}/playlist.m3u8`.
4. The m3u8 is checked for `#EXTM3U`, then returned with `Referer`/`Origin` = player origin through `behaviorHints.proxyHeaders`.

Streams go through a small HLS proxy built into this server (`hlsproxy.js`). It adds the Referer/User-Agent headers, fixes `//` in paths and serves disguised segments (AtomSpor sends MPEG-TS as `.avif` / `image/avif`) as `video/mp2t`. Stremio must be able to reach this server; if it runs on another device, start with `PUBLIC_URL=http://<pc-ip>:7000`.

`npm test` runs the offline parser tests.

Not ported: KralSports, Mahsun and PapazSports (sites unreachable; KralSports shares JestYayın's backend), KoalaTV (it obtains EasyPlay IPTV credentials rather than using your own), and the international sources. StbTV is included but config-driven: it carries none of the APK's embedded portal list and plays only the portals you add to `stb_portals.json`.

## Hosting on Render (free)

`render.yaml` sets everything up: in Render choose **New → Blueprint** and pick this repo.
The addon URL is then `https://<service>.onrender.com/manifest.json`. `PUBLIC_URL` is filled in from Render's `RENDER_EXTERNAL_URL` automatically.

Streams are returned **direct** by default: Stremio fetches the video itself and sends the needed Referer/Origin/User-Agent headers (`behaviorHints.proxyHeaders`), so video does not pass through Render. This needs Stremio desktop, Android or Android TV (not Stremio Web / iOS). Each direct channel also has a **"via server"** option that relays through Render as a fallback.

- `RELAY_PROVIDERS` — providers that skip the server-side check (default `atom,newtv`); they still get plain + headers links and the "via server" option.
- `CLEAN_LINKS=0` — skip the no-headers check (by default the server tests each link without headers and, if it plays, hands Stremio the plain link so no local proxy is involved).
- `RELAY_ALL=1` — relay everything (old behaviour). `RELAY_FALLBACK=0` — hide the "via server" options.
- `DEBUG_KEY` — `/stb/debug` only answers with `?key=<DEBUG_KEY>` (Render generates one).
- StbTV: add your `stb_portals.json` in Render as a **Secret File** with that name (read from `/etc/secrets/stb_portals.json`).

The free instance sleeps after ~15 min idle; the first catalog load after that takes 30–60 s.
