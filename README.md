# Roblox Audio Manager

A local Windows desktop app to upload, reupload, migrate and manage Roblox audio with official Roblox APIs (OAuth 2.0 + Open Cloud), FFmpeg validation, and a Roblox Studio companion plugin.

Everything runs and is stored on your computer. There is no cloud backend, no subscription and no telemetry.

## Features

- **Dashboard** – connected accounts, upload totals (successful / failed / pending), recent assets and migrations, quota overview, quick actions.
- **Audio Uploader** – drag and drop, browse or import a folder (MP3, WAV, OGG, FLAC); preview audio locally; detect duplicates by SHA-256; validate size/duration/sample rate/channels; convert or trim locally with FFmpeg; upload single files or batches to a chosen account.
- **Audio Reuploader** – analyze a Studio scan, group duplicate Sound IDs, pick the audio file you own for each old ID, queue a migration, get an Old ID → New ID mapping, send it to Studio and replace `Sound.SoundId` with confirmation and undo. Migration history is permanent and exportable (JSON / CSV).
- **Experience Scanner** – import manifests from the Studio plugin (or paste JSON), review Sound IDs, instance counts and hierarchy paths.
- **Audio Library** – search by name / asset ID / old asset ID, filter by account, category, folder or upload date, organize into folders, preview, copy `ID` or `rbxassetid://ID`, edit details, export CSV / JSON, see migration links.
- **Upload Queue** – one unified queue for uploads, migrations and permission grants; per-task and overall progress, pause/resume, retry, cancel, remove, move queued tasks to another account, error details, durable across restarts.
- **Accounts** – multi-account OAuth sign-in, profile info, connection status, quota display with reset time, reconnect / disconnect / remove, manual active account switch.
- **Experience Permissions** – add experiences, group them, associate audio, grant permissions through the official Asset Permissions API, track Roblox-confirmed status with manual Creator Hub fallback.
- **Settings** – OAuth app credentials and redirect port, scopes, Studio bridge port and pairing token, Studio plugin install, data folder, FFmpeg check.

## Requirements

- Windows 10/11 (x64)
- [FFmpeg](https://ffmpeg.org/) and `ffprobe` on `PATH` (used locally for validation, conversion and trim)
- Node.js 18+ only if you run from source (`npm install`, `npm start`)
- Roblox Studio only for scanning the hierarchy and applying/undoing replacements
- A Roblox account and your own OAuth 2.0 app (free) registered in the Roblox Creator Dashboard

## Run from source

```bash
cd AudioManager
npm install
npm start
```

If Electron fails to start after `npm install` with a missing binary, run `node node_modules/electron/install.js` once.

Build the Windows installer and the portable zip:

```bash
npm run package
```

The results are in `release/`:

- `Roblox Audio Manager 1.0.0 x64.exe` – installer (Start Menu and desktop shortcuts, optional install folder, uninstaller; keeps your data on uninstall).
- `Roblox Audio Manager 1.0.0 x64.zip` – portable build: unzip it and run `Roblox Audio Manager.exe`.

FFmpeg must still be installed on the machine and be on `PATH`.

## Download

Built releases are on the GitHub Releases page of this repository. Download the installer `.exe` and run it, or download the portable `.zip` and unzip it.

## Manual Roblox configuration

### 1. Register an OAuth 2.0 app (required for sign-in and uploads)

1. Open the [Creator Dashboard credentials page](https://create.roblox.com/dashboard/credentials?activeTab=OAuthTab) and create an OAuth 2.0 app.
2. Add the redirect URL exactly as the app shows it in **Settings → OAuth redirect URL** (default `http://localhost:47823/oauth/callback`).
3. Select the scopes the app shows in **Settings → Scopes** (default `openid profile asset:read asset:write asset-permissions:write`). If your app category does not allow `asset-permissions:write`, you can remove it; grants will then use the manual Creator Hub workflow.
4. Copy the **Client ID** (and Client Secret if your app has one) into **Settings** and click **Save settings**.
5. Open **Accounts → Connect account**. Your browser opens the Roblox sign-in and consent page. After approval, the account is added.

Notes:
- If you change the redirect port, add the matching redirect URL to your OAuth app first.
- Passwords and `.ROBLOSECURITY` cookies are never requested or stored. Only OAuth tokens are kept, encrypted with Windows DPAPI (Electron `safeStorage`).
- To use another Roblox account, connect it on the Accounts page; each account can also have its own OAuth app credentials if you prefer.

### 2. Roblox limits applied by the app

Based on Roblox documentation at build time (check the docs if Roblox changes them):

- Audio file size under 20 MB
- Duration at most 7 minutes (the trim target is 419 s because MP3 padding pushes 420 s over)
- Sample rate at most 48 kHz
- Audio channels 1, 2, 3 or 6
- Formats: MP3, WAV, OGG, FLAC (local conversion targets MP3, 44.1 kHz, stereo)

The app reads the per-account upload quota from the Open Cloud asset-quotas API. When an account is out of quota, its queue pauses, the reset date from Roblox is shown, and a notification appears. Accounts are never rotated automatically and queued uploads are never moved between accounts silently; you choose when to move a queued task or queue a batch on another account.

### 3. Install the Roblox Studio plugin

1. In the app, open **Settings → Studio bridge** (the default local bridge is `http://127.0.0.1:47824`; a pairing token is generated for you) and click **Install Studio plugin**.
2. The plugin file `RobloxAudioManager.lua` is copied to `%LOCALAPPDATA%\Roblox\Plugins`. If Studio was open, restart it once (later plugin updates do not need the app closed).
3. In Studio, enable **Game Settings → Security → Allow HTTP Requests**, then open **Plugins → Audio Manager**. The dock widget shows the bridge port and pairing token. If the token is blank or different, copy it from Settings.
4. The plugin talks only to `127.0.0.1:47824` with the `x-ram-token` header. If the bridge is unreachable, use **Export Audio Manifest** in Studio and paste/import the JSON in **Experience Scanner**; the replacement flow also has **Import Replacement Mappings** with a paste box.

The plugin never changes anything by itself. Scanning is read-only; replacements happen only after **Apply Replacements** and a second confirmation click, and only `Sound.SoundId` is changed.

## Migration workflow

1. Studio plugin → **Scan Entire Experience** (or **Scan Selected Objects**). The scan is sent to the app and appears in **Audio Reuploader** and **Experience Scanner**.
2. In **Audio Reuploader**, select the scan and click **Re-analyze**. The app groups duplicate IDs and checks public ownership/catalog information.
3. Finding a Sound ID does not give you the audio file. The app never downloads private or restricted audio through unofficial means. For each old ID you own or are authorized to reuse, use **Import file…** to pick the original audio from your computer (or reuse a previously uploaded file with the same hash).
4. Confirm the ownership/authorization checkbox, choose the destination account and click **Queue migration**.
5. The task is uploaded through the official Open Cloud Assets API. When Roblox confirms the upload, the mapping Old ID → New ID is saved (and if the old ID was already migrated, the completed upload is reused instead of uploading again).
6. In Studio, open the plugin, click **Import Replacement Mappings**, review the old → new rows, select rows (or click them), click **Preview Changes**, then **Apply Replacements** and **Confirm**. A backup of the affected instances is saved first; volume, playback speed, looping, roll-off and all other properties are untouched.
7. **Undo Replacements** restores the previous Sound IDs from the backup. Replacement status is reported back to the app's migration history.
8. Export the migration report from the Reuploader header as JSON or CSV.

## Audio permissions

**Experience Permissions** associates uploaded assets with a universe and calls `PATCH https://apis.roblox.com/asset-permissions-api/v1/assets/permissions` (`subjectType: Universe`, `action: Use`, batches of 50, `grantToDependencies: false`). An asset is marked **Granted** only when its ID appears in Roblox's `successAssetIds` response. You must own the audio and have edit access to the experience.

If Roblox refuses the call (for example the OAuth app is not allowed the `asset-permissions:write` scope, or the request is unauthorized), the error is shown per asset and the app offers the manual path: **Creator Hub → Creations → Development Items → Audio → select asset → Permissions → add the experience**.

## Data and security

- Local database: `ram.db` in the app's data folder, normally `%APPDATA%\Roblox Audio Manager` (use **Settings → Data folder** to open it). Imported audio copies are kept in `audio-files/` inside the data folder; original files are never modified.
- OAuth tokens: encrypted with Windows DPAPI in `secrets.dat`; they are used only in the main process and never sent to the UI.
- OAuth flow: authorization code + PKCE (S256), public client, localhost callback, rotating refresh tokens; expired tokens refresh automatically and accounts that need new consent are marked "Reconnect".
- Queue state is saved locally; interrupted tasks return to the queue on restart.
- Settings such as OAuth client ID, ports and bridge token are stored in the local database.

## Verified API endpoints used

- OAuth: `https://apis.roblox.com/oauth/v1/authorize`, `/token`, `/token/revoke`, `/userinfo`
- Assets: `POST https://apis.roblox.com/assets/v1/assets` (multipart `request` + `fileContent`), `GET https://apis.roblox.com/assets/v1/operations/{operationId}`
- Quotas: `GET https://apis.roblox.com/cloud/v2/users/{userId}/asset-quotas?filter=quotaType == RateLimitUpload && assetType == Audio`
- Permissions: `PATCH https://apis.roblox.com/asset-permissions-api/v1/assets/permissions`
- Public info: `https://games.roblox.com/v1/games?universeIds=…`, `https://economy.roblox.com/v2/assets/{id}/details`, `https://apis.roblox.com/oauth/v1/userinfo`

## Tests and checks

```bash
cd AudioManager
npm test
```

32 unit/contract tests cover the database, Roblox API client (against a fake fetch), FFmpeg validation/conversion, queue engine (retries, quota pause, dedupe, migration reuse, permissions), and the Studio bridge.

The app also has a built-in smoke mode used during development:

```bash
node tools/seed-smoke.js "%LOCALAPPDATA%/Temp/ram-smoke-profile"
./node_modules/electron/dist/electron.exe . --user-data-dir="$(cygpath -m "$LOCALAPPDATA/Temp/ram-smoke-profile")" --smoke="$(cygpath -m "$LOCALAPPDATA/Temp/ram-smoke")/dashboard.png" --verbose
```

It exercises every view, converts an invalid WAV with FFmpeg, opens the library and permission dialogs, runs scanner analysis and queues a migration.

The Studio plugin was compiled with the `luau-compile` CLI from the Luau release to confirm it parses cleanly.

## What was not verified here

- Live Roblox calls (OAuth sign-in, uploads, quota reads, permission grants) were verified only against the documented contracts and a fake-fetch test suite. A real end-to-end run needs your OAuth app credentials and a Roblox account; the first live run is the remaining check.
- The Studio plugin has not been run inside Roblox Studio in this environment. Its structure compiles and follows Studio plugin APIs, but the HTTP bridge round-trip and replacement/undo should be tried once in Studio with a test place.
- Roblox quotas and limits in the docs have changed before; the app reads quota at runtime but treats size/duration/sample-rate/channel limits as constants.
- A custom application icon is not included; the packaged exe uses the default Electron icon.
