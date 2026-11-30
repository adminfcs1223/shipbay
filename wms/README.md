# ShipBay WMS

wms.shipbay3pl.com. Warehouse management for every brand in the building; shares the Supabase project and the staff
logins with the dashboard (`portal/`), so what the floor records here is what a brand sees in its portal.

- Netlify project `shipbay-wms`: base directory `wms`, custom domain `wms.shipbay3pl.com`. The public Supabase URL and
  key are in `netlify.toml`.
- Step 1 (2026-11-13): receiving station + pallet register. Table `wms_pallets`, functions `wms_receive_pallets`,
  `wms_mark_printed`, `wms_void_pallet` (migration `20261113210000_wms_pallets.sql`).
- Check the UI: `VITE_SUPABASE_URL=https://stub.supabase.co VITE_SUPABASE_KEY=stub npx vite build && node preview-wms.cjs out`
  (screens with sample data + `labels.pdf`, the 4x6 labels exactly as they print).

## iPad app (Capacitor)

The same WMS, bundled into a native iPad app with [Capacitor](https://capacitorjs.com) 8. The web build and Netlify are
unchanged: Netlify never runs the iOS steps, and `.env.ios` is read only by `npm run ios:sync`.

- `capacitor.config.json`: app id `com.shipbay3pl.wms`, name "ShipBay WMS", web files from `dist`.
- `ios/`: the Xcode project (Swift Package Manager, no CocoaPods). `ios/App/App/public` is generated and not committed.
- `.env.ios`: the production database and Nexus bridge settings for the app build (the same public values as `netlify.toml`).
- Sign-in is the employee number + PIN or the admin email login, as on the web. Neither uses a redirect, so Supabase Auth
  needs no new redirect URLs.

### Build it on the Mac

Once: install Xcode from the App Store (open it once so it installs its components) and Node 22 or newer.

```
git clone https://github.com/adminfcs1223/shipbay.git   # or: cd shipbay && git pull
cd shipbay/wms
npm ci
npm run ios:sync      # builds the WMS with .env.ios and copies it into the Xcode project
npm run ios:open      # opens ios/App/App.xcodeproj in Xcode
```

In Xcode:
1. Click **App** in the left column, then the **App** target, then **Signing & Capabilities**. Tick *Automatically manage
   signing* and pick your **Team** (your Apple Developer account). The bundle identifier is `com.shipbay3pl.wms`.
2. **Simulator:** pick an iPad (for example *iPad Pro 11-inch*) in the device menu at the top and press **Run** (▶).
3. **A real iPad:** plug it in, trust the Mac, turn on Settings → Privacy & Security → Developer Mode on the iPad, pick it
   in the device menu and press **Run**.

### TestFlight (install on the floor iPads without a cable)

1. In [App Store Connect](https://appstoreconnect.apple.com) → Apps → **+** → New App: platform iOS, name "ShipBay WMS",
   bundle ID `com.shipbay3pl.wms`.
2. In Xcode, set the device menu to **Any iOS Device (arm64)**, then Product → **Archive**. When the Organizer opens,
   **Distribute App** → App Store Connect → Upload.
3. In App Store Connect → TestFlight, add the staff Apple IDs as internal testers. They install the TestFlight app on the
   iPad and accept the invite.

### Updating the app

The app carries the WMS as it was when it was synced; a push to `main` updates the website, not the app. To ship a new
version: `git pull`, `npm run ios:sync`, raise **Build** under the App target's General tab, then Archive and upload again.

### Known gaps in the app (the website is not affected)

- **Label printing.** iOS apps cannot use the browser's print window, so the label print buttons do nothing in the app
  until a print plugin is added. Printing works in Safari on the same iPad.
- **Nexus bridge.** The app calls the bridge from the origin `capacitor://localhost`. Add it to the `BRIDGE_ALLOWED_ORIGINS`
  edge-function secret (comma-separated, next to the existing origins), or guided receiving and the Warehouse Map cannot
  reach the floor.
- **Demo Brand** (Orders → load sample data) posts to `/api/orders`, which only exists on wms.shipbay3pl.com.
- **Barcode scanning** works as on the web with a Bluetooth scanner in keyboard mode. Scanning with the iPad camera would
  need a plugin such as `@capacitor/barcode-scanner`; none is added.
