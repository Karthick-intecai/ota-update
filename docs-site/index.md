# Getting started

Publish signed over-the-air updates for Expo and bare React Native apps.

1. **Create an account** in the dashboard and an organization, project and app.
2. **Install the CLI** and sign in: `ota login`.
3. **Connect your app:** `ota init` in the app folder, then `ota keys init` to create the signing
   key (it stays on your machine).
   - Expo: paste the `updates` settings it prints into your app config and run `npx expo prebuild`.
   - React Native: add the three values it prints to `AndroidManifest.xml` and `Info.plist`, and
     call `markHealthy()` after your first screen renders.
4. **Ship a store build** with those settings.
5. **Publish an update:** `ota release --deploy production`. Roll it out gradually with
   `ota rollout 10`, pause or roll back from the CLI or the dashboard.

Run `ota doctor` any time to check the setup.
