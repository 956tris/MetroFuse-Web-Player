# MetroFuse Login Companion (Brave / Chrome / Edge)

Generic 1-click browser sign-in bridge for MetroFuse Web (`https://metrofuse-player.pages.dev`).

## Install
1. Unzip `metrofuse-login-companion.zip`.
2. Open `brave://extensions` (or `chrome://extensions` / `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select this folder.
5. Refresh `https://metrofuse-player.pages.dev` and click **Sign in** on any plugin.

## How it works
- When a plugin requests login, the extension checks if you are already signed in to that plugin's domain in your browser.
- If not, it opens the provider's real sign-in page in a normal browser tab so CAPTCHAs, BotGuard, passkeys, and 2FA work natively.
- Once the plugin's required session cookies exist, the extension closes the tab and hands the session straight back to MetroFuse Web.
