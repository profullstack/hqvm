# hqvm mobile

A phone remote for an [hqvm](../../) server you run on your own machine. The phone never runs
QEMU: it talks to the server's HTTP API and embeds the server's own web console.

Expo SDK 58, React Native, TypeScript, expo-router. Android package and iOS bundle id:
`com.profullstack.hqvm`.

## What it does

- **Servers**: add by pasting (or scanning the QR of) the connection link `http://host:7780/#key=...`,
  or by typing URL and key. Saving checks `/api/health` and `/api/v1/host`. Several servers, switch, remove.
- **VM list**: state, CPUs, memory, live CPU%, pull to refresh, polls every 3 s while on screen, quick Start/Stop.
- **VM detail**: screen preview (every 2 s), Start / Stop / Kill / Pause / Resume / Reset, CPU and memory
  charts, config, port forwards, snapshots, ISO attach and eject, type text and special keys, delete (typed confirm).
- **Console**: the live noVNC console in a WebView (`<server>/#key=<key>&console=<vm>`), portrait or landscape.
- **Create VM**: name, CPUs, memory, disk, ISO (store, catalog, URL or none), UEFI, compat, start now.

## Run

On the machine with the VMs:

```sh
hqvm serve -H 0.0.0.0     # prints the connection link with the key
```

Here:

```sh
npm install
npx expo start            # then press a (Android) or i (iOS)
```

The app uses native modules that Expo Go may not carry at this SDK (camera, secure store, WebView),
so use a development build: `npx expo run:android` or `npx expo run:ios` (needs Android Studio / Xcode).

Checks:

```sh
npx tsc --noEmit
npx expo-doctor
HQVM_URL=http://127.0.0.1:7780 HQVM_KEY=hqvm_... npm run test:api   # read-only run of src/api.ts against a live server
```

`npx expo start --web` gives a browser preview for layout work. It is not a shipped target: there
is no keystore in a browser, so the web preview keeps keys in localStorage (`src/secure.web.ts`).

## Build

No EAS account is needed. CI (`.github/workflows/mobile.yml`) builds an APK on every `v*` tag and
on manual dispatch, uploads it as an artifact (kept 1 day) and attaches `hqvm-<version>.apk` to the
GitHub release for a tag.

Locally, with JDK 17 and the Android SDK:

```sh
npx expo prebuild --platform android --no-install
cd android && ./gradlew assembleRelease
# android/app/build/outputs/apk/release/app-release.apk
```

The release APK is signed with the **debug keystore** that prebuild generates. That is fine for
sideloading and not acceptable for the Play Store; a build from one machine or CI run will not
install over a build from another. Add a real keystore before publishing.

iOS: `npx expo prebuild --platform ios && npx expo run:ios --configuration Release` on a Mac. Not built in CI.

`android/` and `ios/` are generated: never edit or commit them. Native settings live in `app.json`.

## Security

- The server key is God Mode (start, stop, delete every VM). It is stored only in the device keystore
  through `expo-secure-store`, one item per server, never in AsyncStorage.
- Plain `http://` is allowed so the app works on a LAN: Android `usesCleartextTraffic: true`
  (via `expo-build-properties`), iOS `NSAllowsLocalNetworking`. On a LAN anyone on that network can
  read the key off the wire. **A server reachable beyond the LAN should sit behind HTTPS**; the app
  warns when a plain-http server is not on a local address, and iOS refuses plain http to non-local hosts.
- The console WebView gets the key in the URL fragment, which is not sent to the server in the request line.

## Layout

```
app.json                     Expo config (ids, cleartext, ATS, camera text)
src/api.ts                   typed API client, ApiError, link parsing (no React: runs under Node)
src/servers.tsx              saved servers + active server (secure store)
src/secure.ts, secure.web.ts keystore wrapper, and the web-preview stand-in
src/ui.tsx                   buttons, fields, banners, confirm dialog, usePoll
src/Sparkline.tsx            react-native-svg chart
src/ConsoleView.tsx          WebView console (ConsoleView.web.tsx: iframe)
src/app/                     routes: index (servers), add, vms/index, vms/new, vms/[name]/index, vms/[name]/console
scripts/api-smoke.ts         live API check
```
