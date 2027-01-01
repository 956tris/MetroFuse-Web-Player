# MetroFuse Web Player

Offline-first, modular web player for **MetroFuse** JavaScript (.mfp) plugins — built with React, TypeScript, Vite, Cloudflare Pages, and Cloudflare Workers.

**Live:** https://metrofuse-player.pages.dev

## Features
- **Modular plugin runtime:** Install and run MetroFuse .mfp universal JS plugins directly in the browser with customizable audio source priority ordering and sequential fast-start + seamless upgrade.
- **Fullscreen Now Playing:** Ambient motion-blurred backdrop, Spotify Canvas support, synced word-by-word lyrics (@uimaxbai/am-lyrics), high-resolution artwork upgrade, and exact codec/source inspection badges.
- **Proxy & streaming worker (worker/):** Cloudflare Worker + Durable Object handling host.http API requests, RANGE_HTTP audio/video streaming, and raw TLS connect() transport for YouTube/YouTube Music googlevideo.com streams.
- **Browser Login Companion (extension/):** Generic Manifest V3 extension for 1-click sign-in through a real browser tab (packaged as public/extensions/metrofuse-login-companion.zip).
- **Turnstile verification page (public/flac-verify.html):** Hosted at /flac-verify for Cloudflare Turnstile verification used by both Web and Desktop/Android FLAC extension clients.

## Local Development
`ash
npm install
npm run dev
`

## Build & Test
`ash
npm test
npm run build
`

## Deployment (Cloudflare)
- **Worker:**
  `ash
  npx wrangler deploy
  `
- **Pages (include --cwd pages so Pages Functions are bundled):**
  `ash
  npx wrangler pages deploy ../dist --cwd pages --project-name metrofuse-player --branch main
  `

## License
Licensed under the [GNU General Public License v3.0](LICENSE).
