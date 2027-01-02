# @ota/react-native

Over-the-air updates for a bare React Native app. The native engine (Kotlin in `sdk/android`, Swift in `sdk/ios`) picks the bundle to launch, checks the server, verifies the Ed25519 signature, installs in the background, and rolls back on its own when an update keeps crashing. This package is the thin JavaScript side: `markHealthy`, `getCurrentUpdate`, `checkForUpdate`, `installCrashHandler`.

Expo apps don't use this package: they use the stock `expo-updates` client (see `cli/README.md`).

## Installing

```sh
npm install @ota/react-native
```

The OTA engine's iOS and Android code ships inside this package, so there is nothing else to add:

- **iOS, CocoaPods:** `cd ios && pod install`. No extra Podfile line.
- **iOS, Swift Package Manager** (React Native 0.89's SPM mode): `npx react-native spm update`. The package
  ships its own `Package.swift`. React Native installed from a URL ("remote" SPM mode) isn't supported yet.
- **Android:** autolinked; nothing to add to Gradle.

Native code that calls the engine (`OTAEngine`, below) uses `import OtaReactNative` in both iOS modes.

To check a change to the packaging, `bash scripts/check-packed-install.sh` (repo root) packs this package
and `@ota/observability`, installs them into a fresh React Native app and builds it with CocoaPods, with
SPM and for Android. It runs locally only (30–60 minutes).

## Setup

1. In the app folder, with the `ota` CLI:

   ```sh
   ota login
   ota init          # picks the org, project and app; writes ota.json
   ota keys init     # creates the Ed25519 key pair; the private key stays on your machine
   ```

   `ota init` prints the values to paste, and `ota keys init` prints the public key line.

2. **Android:** inside `<application>` in `android/app/src/main/AndroidManifest.xml`:

   ```xml
   <meta-data android:name="dev.ota.serverUrl" android:value="https://ota.example.com" />
   <meta-data android:name="dev.ota.appId" android:value="app_…" />
   <meta-data android:name="dev.ota.channel" android:value="production" />
   <meta-data android:name="dev.ota.runtimeVersion" android:value="1.0.0" />
   <meta-data android:name="dev.ota.publicKey" android:value="…44 base64 characters…" />
   ```

   Then, in `MainApplication`, choose the bundle when React Native starts. Don't do it in `onCreate`: a process started for a push or a background job never runs JavaScript and must not count as a launch.

   ```kotlin
   override val reactHost: ReactHost by lazy {
     val bundle = if (BuildConfig.DEBUG) null else OtaEngine.launchBundlePath(this)
     if (!BuildConfig.DEBUG) OtaEngine.start(this)
     getDefaultReactHost(applicationContext, PackageList(this).packages, jsBundleFilePath = bundle)
   }
   ```

3. **iOS:** the same values in the app's `Info.plist`, as `OTAServerURL`, `OTAAppId`, `OTAChannel`, `OTARuntimeVersion` and `OTAPublicKey`. Then, in the React Native delegate:

   ```swift
   override func bundleURL() -> URL? {
     #if DEBUG
     RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
     #else
     Self.otaBundleURL ?? Bundle.main.url(forResource: "main", withExtension: "jsbundle")
     #endif
   }
   private static let otaBundleURL: URL? = { let u = OTAEngine.launchBundleURL(); OTAEngine.start(); return u }()
   ```

4. **JavaScript:** once the first screen has rendered, tell the engine the update works:

   ```tsx
   import { markHealthy } from '@ota/react-native';
   useEffect(() => { markHealthy(); }, []);
   ```

   If `markHealthy()` is never called, the engine counts the update healthy after 10 seconds without a crash.

5. `ota doctor` checks the values. A value filled in at build time (`${gradleProperty}` or `$(XCODE_SETTING)`) is reported as "set at build time, not checked"; then put `"runtimeVersion"` in `ota.json` too, because `ota release` can't read it from the native files.

## Releasing

```sh
ota release --deploy production          # build, upload, sign locally, commit, deploy
ota rollout 50 | ota pause | ota resume  # the deployment
ota rollback                             # every device goes back to the bundle built into the app
```

## What the engine guarantees

- **Signed releases only.** Every release and rollback is signed with your key; the engine checks the signature before downloading anything and checks each file's SHA-256.
- **No replays.** The server numbers releases per app. The engine remembers the highest number it accepted (per app id and runtime version) and refuses a release or rollback that isn't newer, so an old signed reply can't take a phone back.
- **Automatic rollback.** A new update that crashes in the crash handler, or fails to reach healthy on two launches, is marked bad and the engine goes back to the last good bundle. On Android 11 and later, a launch the user closed themselves isn't counted.
- **Rotating the key needs a new store build:** the public key is built into the app.
