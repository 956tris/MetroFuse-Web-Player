# MetroFuse Web Player

Modular, offline-first web player for **MetroFuse** JavaScript (`.mfp`) plugins — built with React, TypeScript, Vite, and Cloudflare Workers.

**Live:** https://metrofuse-player.pages.dev

## Quick Start

Requires **Node.js 20+** and npm.

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Run the frontend locally:**
   ```bash
   npm run dev
   ```
3. **Run the API/proxy Worker locally** (needed for `/api/*` requests — Vite alone only serves the UI):
   ```bash
   npx wrangler dev
   ```
4. **Run tests & build:**
   ```bash
   npm test
   npm run build
   ```

## One-Click Self-Host (Cloudflare Workers)

Deploy your own free-tier Worker (100,000 requests/day) in one click. **Cloudflare Pages is optional** — the Worker serves the built `dist/` app and `/api/proxy` together.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/956tris/MetroFuse-Web-Player)

After deploying, either:
1. Open your deployed `*.workers.dev` URL directly as a standalone self-hosted player, **or**
2. Paste your Worker URL (e.g. `https://metrofuse-web-player.yourname.workers.dev`) into **Settings → Player & Audio → Self-Host / Custom Proxy Worker** on https://metrofuse-player.pages.dev.

For CLI deployments, run `npx wrangler login` once, then:
- **Worker only (standalone):** `npm run deploy` (runs `npm run build && wrangler deploy`)
- **Pages + Worker:** `npm run deploy:all` (adds `wrangler pages deploy ../dist --cwd pages --project-name metrofuse-player --branch main`)

## Getting `.mfp` Plugins

- Open **Plugins → Browse Marketplace** in the player to install universal JavaScript (`.mfp`) plugins in one click (no native `.jar`/`.apk` plugins run on Web).
- Browse source and authoring guides at [MetroFuse-Plugin-Docs](https://github.com/956tris/MetroFuse-Plugin-Docs) (including [Web plugin runtime](https://github.com/956tris/MetroFuse-Plugin-Docs/blob/main/docs/web-plugin-runtime.md) and AI skills for Claude, Gemini, and ChatGPT).

## Self-Hosting Gotchas & Security

- **Protect your proxy quota (`PROXY_ALLOWED_ORIGINS`):** By default, `/api/proxy` allows any origin so a newly deployed Worker works immediately from both `*.workers.dev` and `metrofuse-player.pages.dev`. To prevent strangers from burning your Worker quota, set the `PROXY_ALLOWED_ORIGINS` environment variable (comma-separated origins, e.g. `https://metrofuse-player.pages.dev,https://your-worker.workers.dev`). Requests from unlisted origins will be rejected with `403`.
- **Login Companion browser extension:** `extension/manifest.json` matches `metrofuse-player.pages.dev`, `*.workers.dev`, and `localhost`. If you bind a **custom domain** to your self-hosted player, add it under `content_scripts[0].matches` and reload the unpacked extension.
- **External services still used by default:** While open-source `.mfp` plugins (YouTube Music, JioSaavn, Spotify, SoundCloud, Audiomack, etc.) run on your browser and your own Worker, optional **lyrics**, **Spotify Canvas**, and **FLAC Turnstile verification** still call external/private relays by default.

## Architecture

- **Frontend (`src/`):** React + TypeScript + Vite SPA with a browser ES-module plugin runtime, sequential fast-start + deferred lossless swap, dual-deck Web Audio engine (Automix, 10-band EQ), synced word-by-word lyrics (`@uimaxbai/am-lyrics`), and fullscreen Now Playing.
- **Proxy & streaming worker (`worker/`):** Cloudflare Worker + Durable Object handling `host.http` API requests, `RANGE_HTTP` audio/video streaming, and raw TLS `connect()` transport for YouTube/YouTube Music `googlevideo.com` streams.
- **Browser Login Companion (`extension/`):** Manifest V3 extension for 1-click sign-in through a real browser tab (packaged to `public/extensions/metrofuse-login-companion.zip`).
- **Turnstile verification page (`public/flac-verify.html`):** Hosted at `/flac-verify` for Cloudflare Turnstile verification used by Web and Desktop/Android FLAC extension clients.
- **Optional Pages wrapper (`pages/`):** Thin Cloudflare Pages Functions shim (`pages/functions/api/[[path]].ts`) forwarding `/api/*` to the Worker via a service binding. Always pass `--cwd pages` when deploying Pages so Functions are bundled.

## Recommendations and animated artwork

Update the Spotify and YouTube Music plugins through the marketplace for their current recommendation providers. In **Up Next**, use **Radio** to start recommendations or **Autoplay** to continue beyond the end of the queue.

Enable **Apple Music animated covers in the player** under **Settings → Appearance** to animate the player bar and Now Playing. If you enable animated covers for Discord, both player views animate by default. You can override the player setting independently. MetroFuse matches the track and album against Apple Music, uses the square editorial loop when available, and keeps a static cover as a fallback.

## Discord Rich Presence on the web

1. Configure a Discord application with the Social SDK enabled. Register the player URL followed by `/api/discord/callback` as an OAuth2 redirect. For Pages production, this is `https://metrofuse-player.pages.dev/api/discord/callback`.
2. The Worker uses the MetroFuse Discord app ID from `wrangler.toml`. For a public Discord client, keep Public Client enabled on the OAuth2 page. For a confidential client, set `DISCORD_CLIENT_SECRET` as a Worker secret or in a local `.dev.vars` file. Deploy the Worker with the `DISCORD_SESSIONS` binding and v2 migration before serving the new frontend.
3. Open **Settings → Discord → Connect Discord** and authorize playback sharing. Pause playback or disconnect to remove the activity.

The web player uses Discord's Social SDK OAuth scope and the community-documented [headless presence endpoints](https://docs.discord.foundation/resources/presence#create-headless-session). The Worker holds OAuth and activity tokens. An account or application without access to those endpoints cannot publish presence.

**Animated covers on Discord** is off by default. When enabled, FFmpeg runs in the browser and may use more battery. MetroFuse uploads the resulting GIF to [tmpfiles.org](https://tmpfiles.org/api) for about an hour and uses a static image if conversion or upload fails.

## License

Licensed under the [GNU General Public License v3.0](LICENSE).
