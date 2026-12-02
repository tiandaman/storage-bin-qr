# Storage bins

A phone-friendly web app for storage boxes. Each box gets a QR label. Scan it to see what's inside, and add, edit, move or remove items.

**Live app:** https://tiandaman.github.io/storage-bin-qr/

## Features
- Sign-in and password reset by email (only accounts created in Supabase can see or edit anything)
- Boxes with a short code (B-01…), name, place and notes, grouped by place
- Items with quantity and notes; move an item to another box
- Search across every box, item and place
- Photos of box contents (stored privately in Supabase Storage)
- Printable QR label sheet, plus a built-in scanner
- Works offline: open the app, look things up, and add, edit, move or delete boxes, items and photos with no connection. Changes are saved on the phone and sync automatically when it's back online (the yellow bar shows how many are waiting)

## How it's built
- TypeScript + Preact, bundled with Vite. Source is in `app/`.
- Data: Supabase (Postgres, Auth, Storage). Setup SQL is in `supabase/schema.sql`.
- Screens only use the `Store` interface (`app/src/store/store.ts`). `supabaseStore.ts` is the real backend; `memoryStore.ts` is a demo backend for development.
- Offline: `offlineStore.ts` keeps a copy of the data on the device (IndexedDB) and queues changes in an outbox that's sent, oldest first, whenever Supabase can be reached. New rows get their ids on the phone, so a box created offline can have items added to it straight away. `app/sw.template.js` becomes `sw.js`, which keeps the app's own files so it opens offline.
- Clashes between devices are settled in `app/src/store/resolve.ts` (rules below), on top of plain storage operations, so Supabase and the demo backend behave the same. The database helps: a `rev` number on each box and item so a write only lands if nobody changed the row since it was read, an `edited` record of when each field was last changed, a `tombstones` table remembering deleted boxes and items, and boxes that can't be deleted while something is still in them.
- `npm test` runs every clash case with simulated phones going on and offline (`app/test/sync.test.ts`).
- To try offline mode in `npm run dev`, use DevTools → Network → Offline.
- GitHub Pages serves the repo root, so the built site (`index.html`, `assets/`) is committed.

## Changing the app
```
cd app
npm install
npm run dev      # local preview with demo data
npm run build    # type-checks, builds, and copies the site to the repo root
```
Commit the result and push to `main` to publish.

QR codes link to `…/#/box/<CODE>`. Keep that route stable so printed labels keep working.

## When two devices clash
Changes sync whenever a phone is online, so an online phone simply syncs first. The rules don't depend on who syncs first. Whatever happened is listed in a bar at the top of the phone whose change was affected.

| What happened | Result |
|---|---|
| Different fields of the same box or item changed on two phones | Both changes kept |
| The same field changed on two phones | The change made **latest** wins (by when it was made, not when it synced). The other phone is told what it lost |
| An item's count changed on two phones | Combined: 4 → 3 on one and 4 → 2 on the other gives 1. Both set to the same number stays that number |
| Two phones create a box with the same code and the same name | Same box: combined into one, with everything both phones put in it |
| Two phones set up the same printed label (scanned an unused label) | Same box: combined, whatever the names |
| Two phones create a box with the same code but different names | Different boxes: the one synced second gets the next free code, and that phone is told to reprint its label |
| The same item (same name) added to the same box on two phones | Combined into one, keeping the larger count |
| Deleted on one phone, changed on another | The action made latest wins. A change made after the delete brings it back; one made before is dropped |
| A box deleted on one phone while another phone added or moved something into it | The box stays (or comes back) holding only the new things. Everything the deleting phone saw in it is deleted |
| A deleted box brought back after its code was reused | It gets the next free code; reprint its label |
| Both phones delete the same thing | Deleted, nothing to report |

"Latest" uses each phone's clock, so a phone with its clock set wrong can win or lose clashes it shouldn't.

## Database updates
If your database was set up before the `tombstones` table was added to `schema.sql`, run `supabase/migrations/003_sync_conflicts.sql` in Supabase → SQL Editor **before** publishing the app version that syncs offline changes. Until it's run, that version keeps changes on the phone and shows "The database needs an update".

## Adding someone
Supabase dashboard → Authentication → Users → Add user → Create new user (tick Auto Confirm).
