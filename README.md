# Storage bins

A phone-friendly app for storage boxes. Each box gets a QR label. Scan it to see what's inside, and add, edit, move or remove items, even with no connection.

It runs privately on a Windows PC. Phones reach it through [Tailscale](https://tailscale.com), so nothing is on the public internet.

## Features
- Boxes with a short code (B-01…), name, place and notes; items with quantity and notes; photos
- Places and All items views, and one search across items, boxes, places, codes and notes
- Printable QR labels (large QR labels plus side and top labels, packed to save paper); AirPrint from iPhone through the share sheet
- Built-in label scanner
- Installs to the iPhone Home Screen and opens instantly from the device
- Works offline: changes are saved on the device and sync when the PC is reachable; every photo is kept on the device
- Undo for every change, including deletes (a deleted box comes back with its contents)
- Add several items at once from a typed or dictated list ("3 hammers", "tape x2")
- Mark items as taken out, with who has them, and see everything that's out
- Who changed what: each box and item shows who last changed it, with a history that's readable offline
- Clash handling when several devices change the same things (see below)
- Accounts with email password reset; nightly backups to OneDrive

## How it's built
- `app/`: TypeScript + Preact, bundled with Vite. Screens use the `Store` interface (`app/src/store/store.ts`).
  `localStore.ts` keeps data and waiting changes in the device's IndexedDB and syncs with the PC; `memoryStore.ts` is demo data for `npm run dev`.
- `server/`: a small Node server (`index.mjs`) with PostgreSQL. It serves the app and the API on `127.0.0.1` only.
  `sync.mjs` applies changes from devices and settles clashes.
- Tailscale Serve gives the PC a private HTTPS address on your tailnet.
- Data, photos, settings and logs live in `%LOCALAPPDATA%\StorageBins`, outside OneDrive.

## Clash rules
Every change records when it was made and what the device saw, and has an id so a resend is applied only once.

| Situation | Result |
|---|---|
| Two devices edit different fields | Both edits are kept |
| Two devices edit the same field | The newer edit wins, whichever syncs first; the replaced value is logged |
| Two devices change a quantity | Both changes are combined (5→4 and 5→3 gives 2) |
| Delete on one device, edit on another | Whichever happened later wins; an edit after a delete brings it back |
| New item, photo or move into a deleted box | The box comes back with the new things |
| Same box code set up twice with the same name | Merged into one box |
| Same code, different name | The later box gets a free code, such as B-03-2 |
| Same item added twice | Both kept and flagged |

Deleted things are kept for 30 days so a later edit can restore them. Clashes are listed on the app's Sync screen.

## Setting up a PC
1. Install Node.js, PostgreSQL 17 and Tailscale. Save the PostgreSQL superuser password in `%LOCALAPPDATA%\StorageBins\postgres-superuser.secret`.
2. Run `server\deploy.ps1`. It builds the app into `%LOCALAPPDATA%\StorageBins\runtime` and creates the database.
3. Run `server\install-tasks.ps1` as administrator to start the server at boot, back up nightly and show the tray icon.
4. Sign in to Tailscale on the PC, then run `tailscale set --unattended` and `tailscale serve --bg http://127.0.0.1:8787`.
   Put the HTTPS address it prints in `publicUrl` in `%LOCALAPPDATA%\StorageBins\config.json`.
5. Optional: `node server\setup-email.mjs` connects a Gmail App Password for password reset emails.

After changing code, run `server\deploy.ps1` again, then restart the `StorageBinsServer` task.

## Accounts
From `%LOCALAPPDATA%\StorageBins\runtime\server`:
- `node user.mjs add someone@example.com` creates an account and prints a link to choose a password.
- `node user.mjs reset someone@example.com` prints a new password link.
- `node user.mjs name someone@example.com "Sam"` sets the name shown in history and "taken out by".

To let someone else use the app, share the PC with their Tailscale account in the Tailscale admin console (Machines → the PC → Share), then create an app account for them.

## Backups
`server\backup.ps1` runs nightly and saves the database, photos and settings (without passwords) to `OneDrive\Documents\Storage-QR\Backups`, keeping 14.

- Check a backup without touching anything: `server\restore.ps1 -Backup <zip> -Check`
- Restore: `server\restore.ps1 -Backup <zip>`. It backs up the current data first. Everyone signs in again afterwards, and email reset needs `setup-email.mjs` again.

## Changing the app
```
cd app
npm install
npm run dev      # local preview with demo data
npm run check    # type-check
```
QR codes link to `…/#/box/<CODE>`. Keep that route stable so printed labels keep working.
