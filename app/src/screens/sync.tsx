import { useEffect, useState } from "preact/hooks";
import { useApp } from "../app";
import { plural } from "../lib";
import type { SyncEntry, SyncState } from "../types";
import { Icon } from "../ui";

const when = (time: number | string) =>
  new Date(time).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function SyncScreen({ sync }: { sync: SyncState }) {
  const { store, data } = useApp();
  const [history, setHistory] = useState<SyncEntry[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = store.pendingChanges?.() ?? [];

  const loadHistory = () =>
    store.history?.().then(
      (entries) => {
        setHistory(entries);
        setHistoryError("");
      },
      () => setHistoryError("History shows when your PC is reachable."),
    );
  useEffect(() => void loadHistory(), [store, data]);

  const syncNow = async () => {
    setBusy(true);
    await store.syncNow?.();
    setBusy(false);
  };

  return (
    <>
      <a class="backlink" href="#/"><Icon name="back" size={18} />Boxes</a>
      <h1>Sync</h1>
      <div class={"note" + (sync.online ? "" : " note-bad")}>
        {sync.online
          ? pending.length ? `Connected. Sending ${plural(pending.length, "change")}.` : "Connected. Everything is synced."
          : `Your PC can't be reached. ${pending.length ? `${plural(pending.length, "change is", "changes are")} saved on this device and will sync when it's back.` : "You can keep making changes."}`}
        {!sync.online && sync.lastError && <p class="muted syncdetail">{sync.lastError}</p>}
      </div>
      <p class="muted pagesub">
        {sync.syncedAt ? `Last synced ${when(sync.syncedAt)}.` : "Not synced yet."} App version {when(__BUILD__)}.
      </p>
      <button class="btn btn-quiet btn-small" disabled={busy} onClick={syncNow}>{busy ? "Syncing" : "Sync now"}</button>

      <h2 class="place">Waiting on this device</h2>
      {pending.length ? (
        <div class="card">{pending.map((text, i) => <div class="row" key={i}><span class="row-main">{text}</span></div>)}</div>
      ) : (
        <p class="muted">Nothing waiting.</p>
      )}

      <h2 class="place">Clashes settled</h2>
      <p class="muted pagesub">When two devices change the same thing, this shows what was kept.</p>
      {historyError && <p class="muted">{historyError}</p>}
      {history && !history.length && <p class="muted">No clashes so far.</p>}
      {history && history.length > 0 && (
        <div class="card">
          {history.map((entry, i) => (
            <div class="row" key={i}>
              <span class="row-main">
                <span>{entry.message}</span>
                <span class="row-sub">{when(entry.at)}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
