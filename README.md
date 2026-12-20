# Crea3D for iPhone (Free Web App / PWA)

This folder contains the complete standalone **Crea3D** Progressive Web App (PWA) for iPhone, iPad, and desktop browsers. It connects to the exact same live Google Sheet, catalog, orders, and Admin password as your Android app—with **$0 Apple Developer fee** and instant updates.

## 1. Host It for Free (Takes ~2 Minutes)

Pick any one of these free HTTPS hosts (iPhone requires HTTPS to install a web app):

### Option A — Netlify Drop (Fastest, No Account Required to Preview)
1. Export or download this project as a ZIP from AI Studio and unzip it.
2. Open [https://app.netlify.com/drop](https://app.netlify.com/drop) in a browser.
3. Drag **only the `ios-pwa` folder** onto the drop zone.
4. Netlify gives you a live `https://...netlify.app` link right away. (Create a free Netlify account to keep the link permanently and update it anytime.)

### Option B — GitHub Pages (Free Forever)
1. Upload the contents of `ios-pwa` (`index.html`, `styles.css`, `app.js`, `manifest.json`, `sw.js`, and the `icons/` folder) into a GitHub repository.
2. Go to **Settings → Pages**.
3. Under **Build and deployment → Source**, pick **Deploy from a branch** → `main` → `/ (root)` and click **Save**.
4. Your free link will appear at `https://<your-username>.github.io/<repo-name>/`.

### Option C — Vercel
1. Go to [https://vercel.com/new](https://vercel.com/new), connect your repository or import the `ios-pwa` folder.
2. Set the **Root Directory** to `ios-pwa` (no build command needed; static site).
3. Click **Deploy** to get your `https://...vercel.app` link.

## 2. Install on iPhone (Safari)

1. Open your live `https://...` link in **Safari** (must be Safari, not Chrome).
2. Tap the **Share** button (square with an upward arrow at the bottom of Safari).
3. Scroll down and tap **Add to Home Screen**.
4. Confirm the name **Crea3D** and tap **Add**.

Crea3D now appears on your iPhone Home Screen with the custom Crea3D icon and launches full-screen just like a native app.

## 3. Face ID / Touch ID Admin Sign-In Tip

1. Open **Admin** in Crea3D and enter your existing Admin password.
2. When Safari asks **Save Password?**, tap **Save Password**.
3. Next time you unlock Admin, tap the password field and use **Face ID / Touch ID AutoFill** for fast sign-in.

## What's Included
- **Visual Catalog Gallery** with search, category filters, and tap-to-order.
- **Order Entry** with cart, **Filament Color chips**, customer notes, and **Share Order Summary**.
- **Active Orders** with print queue workload, read-only **Bulk Batch Print Summary**, instant optimistic status/paid/price/delete actions, and one-tap **Next / Mark Paid** advancement.
- **Past Sales**, **Master Catalog Database** (with camera/photo upload to Drive), and **Stats / Margins / Sales Log / Security** tabs.
- **Auto-Lock** when switching away from the app so your Admin view stays protected.
- **Offline App Shell** via Service Worker (`sw.js`) so the app opens fast every time.

## Updating Later
Whenever you make changes to the files inside `ios-pwa`, re-upload the updated folder to your host (Netlify Drop, GitHub, or Vercel). Your iPhone app will pick up the update automatically next time you open it online.
