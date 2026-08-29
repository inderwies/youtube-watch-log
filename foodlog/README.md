# Food Log

A private calorie and protein tracker that lives on your iPhone home screen. Photograph
a meal, get a per-item estimate from Claude, adjust anything that looks off, and log it
against your daily goals. Everything is stored on the device; the CSV is how data leaves.

Defaults: **2200 kcal** and **160 g protein** per day, both editable in Settings.

It is a plain static web app — HTML, CSS and three-ish JavaScript modules, no build step,
no server, no accounts, no dependencies.

---

## Install it on your iPhone

The app has to be served over **https** (or `localhost`). iOS only allows "Add to Home
Screen" to install a real app, and only registers the offline service worker, in a secure
context. Pick whichever host is least annoying for you:

**Netlify Drop** (fastest, no account needed to start) — drag the `foodlog` folder onto
<https://app.netlify.com/drop>. You get an https URL immediately. Re-drag to update.

**GitHub Pages** — push this repo, then Settings → Pages → deploy from branch, folder
`/foodlog`. Note that Pages on a private repo needs a paid plan; a public repo publishes
the code, which is fine here (your data and API key are never in it).

**Cloudflare Pages / Vercel** — point either at this repo with `foodlog` as the output
directory. No build command.

Then on the iPhone:

1. Open the URL in **Safari** (not Chrome — only Safari can install to the home screen).
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. Launch it from the icon. It opens full screen with no browser chrome and works offline,
   apart from photo estimates, which need the network.

### Running it locally instead

```bash
cd foodlog
python3 serve.py          # prints a localhost and a LAN URL
```

On your Mac, `http://localhost:8000` is a secure context, so everything works including
install and offline. Over the LAN URL on your phone the app runs and stores data normally
but **will not** install to the home screen or work offline, because plain http isn't a
secure context. For a phone that behaves like the real thing, use one of the hosts above
or an https tunnel.

---

## Photo estimates

Estimates go straight from your phone to the Claude API using **`claude-opus-5`** with
vision. Paste an Anthropic API key into Settings once
(<https://console.anthropic.com> → API keys); it is stored in this browser's database on
this device only.

**The tradeoff, stated plainly:** a static app with no backend has to hold the key in the
browser, so the request sets Anthropic's `anthropic-dangerous-direct-browser-access`
header. Anyone with your unlocked phone, or anyone who gets the device, can read that key
out of the app. That is acceptable for a personal app you never publish — use a key you're
willing to rotate, and don't reuse a production key. If you later want the key off the
device, run a tiny proxy that injects it and change `API_BASE` at the top of
`js/estimate.js` to point at it; nothing else changes.

Photos are downscaled to 1024px and re-encoded as JPEG before sending, which keeps each
estimate to a fraction of a cent. The **estimate quality** setting maps to the model's
effort parameter — Fast is snappy, Careful thinks harder about ambiguous portions.

The model returns each food separately with a portion assumption and a note about anything
worth double-checking (hidden oil, an assumed cooking method). **Every number lands in an
editable review sheet before it is saved** — treat the estimate as a starting point, not a
measurement. Photos of packaging and labels work well, because the model reads the label
rather than guessing from the picture.

The original photo is kept on the device next to the entry, so you can look back at what
you actually ate. Photos never go into the CSV.

---

## The CSV

You asked whether the app can write a CSV to local device storage and read history back
from it. Here is exactly what is and isn't possible, because iOS is the constraint:

| | iPhone (Safari) | Desktop Chrome / Edge |
|---|---|---|
| Write a CSV into device storage | Yes — **Export** opens the iOS share sheet; **Save to Files** writes it into Files or iCloud Drive (or send it straight to your coach from the same sheet) | Yes |
| Read a CSV back to restore history | Yes — **Import** opens the Files picker | Yes |
| Silently overwrite the *same* file every time, no tapping | **No.** iOS Safari has no API for it | Yes — **Link a CSV file** once, then **Save to linked file** overwrites it in place |

So on the phone it is one deliberate tap per save rather than a background sync, but the
file genuinely lives in your Files app, and the app genuinely reads it back. On a Mac in
Chrome or Edge the app can own a real `.csv` and rewrite it in place, which is the closer
match to what you described — the same file, read and written, forever.

**Import is idempotent.** Rows carry a stable id, so re-importing the same file changes
nothing, and importing an older export alongside newer entries merges rather than
duplicates. Import into an empty app and your whole history comes back.

Columns: `id, date, time, name, serving, calories, protein_g, carbs_g, fat_g, source,
confidence, notes, created_at, updated_at`. Header names are matched by name, so your coach
can reorder columns, add their own, and the file will still import.

### Back it up now and then

Safari clears a website's local database after about seven idle days. **Apps added to the
home screen are exempt**, and the app also asks the browser for persistent storage — but
the database still lives only on that one phone. Exporting a CSV occasionally is the real
backup, and it's the same file your coach wants anyway.

---

## Using it

- **Camera button** — photograph a meal, review the estimate, save.
- **+** — type an entry in by hand. Same editable form, no API key needed.
- **Tap any entry** to correct its numbers, change its time, or delete it.
- **‹ ›** at the top move between days; tap the date to jump back to today. Anything you
  add while looking at a past day is logged to that day.
- **History** shows every logged day with its totals, 7-day averages, and how often you hit
  the protein goal. Tap a day to open it.

Changing your goals applies everywhere, including days already logged — the goals are
targets, not per-day snapshots.

---

## Files

```
foodlog/
├── index.html              app shell and views
├── styles.css              iOS-shaped dark/light styling, safe-area aware
├── manifest.webmanifest    makes it installable
├── sw.js                   offline cache (never touches the API call)
├── serve.py                local dev server
├── icons/                  home-screen icons
└── js/
    ├── app.js              views, rendering, event wiring
    ├── store.js            IndexedDB: entries, photos, settings
    ├── csv.js              RFC 4180 serialize/parse and idempotent merge
    ├── files.js            share sheet, file picker, File System Access API
    └── estimate.js         image prep and the Claude vision call
```

## Privacy

Entries, photos, goals and the API key are stored in IndexedDB on the device and are never
sent anywhere — except the one photo you choose to estimate, which goes to the Anthropic
API and comes back as numbers. There is no analytics, no telemetry and no backend.
