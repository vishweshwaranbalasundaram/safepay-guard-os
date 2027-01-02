# Firebase setup (free Spark plan, about 10 minutes)

SafePay Guard OS uses Firebase **Authentication** (email + Google sign-in) and **Cloud Firestore** (reports and the scam-number list). Everything below fits the free Spark plan. No card is needed.

Project: `safepay-guard` (already created). Open https://console.firebase.google.com/project/safepay-guard

## 1. Create the database
> Status (Jan 2027): done. The database ID is `default` (not `(default)`), and `firebase.js` points at it. Rules are published and Google sign-in is on.

Build → **Firestore Database** → **Create database** → choose **Production mode** → location **asia-south1 (Mumbai)** → Enable.

## 2. Publish the security rules
Firestore Database → **Rules** tab → delete what is there → paste the whole of [`firestore.rules`](firestore.rules) → **Publish**.

## 3. Add the two indexes
Firestore Database → **Indexes** → **Composite** → **Create index**, twice:

| Collection | Field 1 | Field 2 |
|---|---|---|
| `reports` | `city` Ascending | `createdAt` Ascending |
| `reports` | `uid` Ascending | `createdAt` Descending |

(Or, with the Firebase CLI: `firebase deploy --only firestore:rules,firestore:indexes` from this folder.)
If you skip this, the browser console shows a "requires an index" link; opening it creates the index too.

## 4. Turn on sign-in methods
Build → **Authentication** → **Sign-in method**:
- **Email/Password** → Enable (already on).
- **Google** → Enable → pick a support email → Save.

Authentication → **Settings** → **Authorized domains** → Add:
- `safepay-guard-os.vercel.app`
- `vishweshwaranbalasundaram.github.io`

Authentication → **Settings** → **User actions** → keep **Email enumeration protection** on.

## 5. Lock the web API key to your sites (recommended)
The key in `firebase.js` is public by design, but you can stop other sites from using it:
Google Cloud Console → APIs & Services → **Credentials** → the "Browser key (auto created by Firebase)" → **Application restrictions: Websites** → add
`https://safepay-guard-os.vercel.app/*`, `https://*.vercel.app/*` (for previews), `https://vishweshwaranbalasundaram.github.io/*`, `https://safepay-guard.firebaseapp.com/*`, `http://localhost/*` → Save.

## 6. Optional: App Check (invisible bot protection)
1. Create a reCAPTCHA **v3** site at https://www.google.com/recaptcha/admin with your domains.
2. Firebase → Build → **App Check** → Apps → register the web app with that reCAPTCHA v3 **secret** key.
3. Paste the **site** key into `APP_CHECK_SITE_KEY` in `firebase.js`, deploy, watch App Check metrics for a day, then press **Enforce** for Firestore and Authentication.

## What the rules guarantee
- Profiles (`users/{uid}`) are readable and editable only by their owner.
- Only verified-email (or Google) accounts can report, with a 20-second cooldown per account.
- Reports can't be edited; only the author can delete them. Text holding phone/account numbers, UPI IDs or emails is rejected.
- Scam numbers are stored under a SHA-256 hash with a masked label. Each account can add +1 once; who reported stays private. A number shows as a "known scam" after 3 different reporters.

## Test the rules locally
```bash
npm i -g firebase-tools
firebase emulators:start --only firestore,auth
# then open index.html with window.SPG_EMULATOR = true set before firebase.js to use the emulators
```
