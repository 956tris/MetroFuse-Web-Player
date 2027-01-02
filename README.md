# MetroFuse Web Player

Offline-first, modular web player for **MetroFuse** JavaScript (.mfp) plugins — built with React, TypeScript, Vite, Cloudflare Pages, and Cloudflare Workers.

**Live:** https://metrofuse-player.pages.dev

## One-Click Self-Host (Cloudflare Workers)

Deploy your own free-tier proxy Worker (100,000 requests/day) in one click to avoid sharing the public proxy quota:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/956tris/MetroFuse-Web-Player)

After deploying:
1. You can use your deployed Worker URL directly as a standalone self-hosted MetroFuse Web Player, **or**
2. Copy your Worker URL (e.g. `https://metrofuse-web-player.yourname.workers.dev`) into **Settings → Player & Audio → Self-Host / Custom Proxy Worker** on https://metrofuse-player.pages.dev.

## Features
- **Modular plugin runtime:** Install and run MetroFuse .mfp universal JS plugins directly in the browser with customizable audio source priority ordering and sequential fast-start + seamless upgrade.
- **Fullscreen Now Playing:** Ambient motion-blurred backdrop, Spotify Canvas support, synced word-by-word lyrics (@uimaxbai/am-lyrics), high-resolution artwork upgrade, and exact codec/source inspection badges.
- **Proxy & streaming worker (worker/):** Cloudflare Worker + Durable Object handling host.http API requests, RANGE_HTTP audio/video streaming, and raw TLS connect() transport for YouTube/YouTube Music googlevideo.com streams.
- **Browser Login Companion (extension/):** Generic Manifest V3 extension for 1-click sign-in through a real browser tab (packaged as public/extensions/metrofuse-login-companion.zip).
- **Turnstile verification page (public/flac-verify.html):** Hosted at /flac-verify for Cloudflare Turnstile verification used by both Web and Desktop/Android FLAC extension clients.

## Local Development
```bash
npm install
npm run dev
```

## Build & Test
```bash
npm test
npm run build
```

## Deployment (Cloudflare)
- **Worker:**
  ```bash
  npx wrangler deploy
  ```
- **Pages (include --cwd pages so Pages Functions are bundled):**
  ```bash
  npx wrangler pages deploy ../dist --cwd pages --project-name metrofuse-player --branch main
  ```

## License
Licensed under the [GNU General Public License v3.0](LICENSE).

## Recommendations and animated artwork

Update the Spotify and YouTube Music plugins through the marketplace for their current recommendation providers. In **Up Next**, use **Radio** to start recommendations or **Autoplay** to continue beyond the end of the queue.

Enable **Apple Music animated covers in the player** under **Settings → Appearance** to animate the player bar and Now Playing. If you enable animated covers for Discord, both player views animate by default. You can override the player setting independently. MetroFuse matches the track and album against Apple Music, uses the square editorial loop when available, and keeps a static cover as a fallback.

## Discord Rich Presence on the web

1. Configure a Discord application with the Social SDK enabled. Register the player URL followed by /api/discord/callback as an OAuth2 redirect. For Pages production, this is https://metrofuse-player.pages.dev/api/discord/callback.
2. The Worker uses the MetroFuse Discord app ID from wrangler.toml. For a public Discord client, keep Public Client enabled on the OAuth2 page. For a confidential client, set DISCORD_CLIENT_SECRET as a Worker secret or in a local .dev.vars file. Deploy the Worker with the DISCORD_SESSIONS binding and v2 migration before serving the new frontend.
3. Open **Settings → Discord → Connect Discord** and authorize playback sharing. Pause playback or disconnect to remove the activity.

The web player uses Discord's Social SDK OAuth scope and the community-documented [headless presence endpoints](https://docs.discord.foundation/resources/presence#create-headless-session). The Worker holds OAuth and activity tokens. An account or application without access to those endpoints cannot publish presence.

**Animated covers on Discord** is off by default. When enabled, FFmpeg runs in the browser and may use more battery. MetroFuse uploads the resulting GIF to [tmpfiles.org](https://tmpfiles.org/api) for about an hour and uses a static image if conversion or upload fails.
