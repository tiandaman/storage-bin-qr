import { createContext } from "preact";
import { useCallback, useContext, useEffect, useRef, useState } from "preact/hooks";
import { useRoute } from "./lib";
import { ItemsScreen } from "./screens/items";
import { PlaceScreen, PlacesScreen } from "./screens/places";
import { LoginScreen, SetPasswordScreen } from "./screens/auth";
import { BoxScreen } from "./screens/box";
import { BoxFormScreen } from "./screens/boxForm";
import { HomeScreen } from "./screens/home";
import { LabelsScreen } from "./screens/labels";
import { ScanScreen } from "./screens/scan";
import { SyncScreen } from "./screens/sync";
import type { Store } from "./store";
import type { AuthState, Data, SyncState } from "./types";
import { Icon } from "./ui";

interface AppContext {
  store: Store;
  data: Data;
  /**
   * Runs a change, reloads the data, and shows `done` (or the error) as a toast.
   * With `undo`, the toast offers an Undo button that runs it.
   */
  act: (change: () => Promise<unknown>, done?: string, undo?: () => Promise<unknown>) => Promise<boolean>;
  toast: (message: string, undo?: () => void) => void;
}

const Ctx = createContext<AppContext | null>(null);
export const useApp = () => useContext(Ctx)!;

function SyncBadge({ sync }: { sync: SyncState }) {
  const label =
    sync.pending && !sync.online ? `${sync.pending} waiting for PC`
    : sync.pending ? `Syncing ${sync.pending}`
    : sync.online ? "Synced"
    : "Offline";
  return (
    <a href="#/sync" class={"syncbadge" + (sync.online ? "" : " syncbadge-off")} aria-label={`${label}. Open sync details`}>
      <span class="syncdot" aria-hidden="true" />
      {label}
    </a>
  );
}

export function App({ store }: { store: Store }) {
  const [auth, setAuth] = useState<AuthState>("loading");
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState("");
  const [toastText, setToastText] = useState("");
  const [toastUndo, setToastUndo] = useState<(() => void) | null>(null);
  const [sync, setSync] = useState<SyncState>({ online: true, syncedAt: null, pending: 0 });
  const toastTimer = useRef(0);
  const loadId = useRef(0);
  const route = useRoute();

  const toast = useCallback((message: string, undo?: () => void) => {
    setToastText(message);
    setToastUndo(() => undo ?? null);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToastText("");
      setToastUndo(null);
    }, undo ? 6000 : 2600);
  }, []);

  // Only the newest load may update the screen, so a slow response can't undo a newer one.
  const refresh = useCallback(async () => {
    const id = ++loadId.current;
    const next = await store.load();
    if (id === loadId.current) setData(next);
  }, [store]);

  const load = useCallback(async () => {
    try {
      await refresh();
      setLoadError("");
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [refresh]);

  useEffect(() => store.onAuth(setAuth), [store]);
  useEffect(() => store.onSync?.(setSync), [store]);
  useEffect(() => store.onNotice?.(toast), [store, toast]);
  useEffect(
    () =>
      store.onData?.((next) => {
        loadId.current++;
        setData(next);
        setLoadError("");
      }),
    [store],
  );
  useEffect(() => {
    if (auth === "signedIn") load();
    if (auth === "signedOut") setData(null);
  }, [auth, load]);
  useEffect(() => {
    if (auth === "signedIn") return store.onRemoteChange?.(load);
  }, [auth, store, load]);

  const act = useCallback<AppContext["act"]>(
    async function run(change, done, undo) {
      try {
        await change();
        await refresh();
        if (undo) toast(done ?? "Saved", () => void run(undo, "Undone", undefined));
        else if (done) toast(done);
        return true;
      } catch (e) {
        toast((e as Error).message);
        return false;
      }
    },
    [refresh, toast],
  );

  let screen;
  let signedIn = false;
  if (auth === "loading") screen = <p class="status">Loading</p>;
  else if (auth === "signedOut") screen = <LoginScreen store={store} />;
  else if (auth === "recovery") screen = <SetPasswordScreen store={store} toast={toast} />;
  else if (loadError)
    screen = (
      <div class="status">
        <p>Your boxes couldn't be loaded. {loadError}</p>
        <button class="btn" onClick={load}>Try again</button>
      </div>
    );
  else if (!data) screen = <p class="status">Loading your boxes</p>;
  else {
    signedIn = true;
    const { page, arg } = route;
    screen =
      page === "box" && arg ? <BoxScreen key={arg} code={arg} />
      : page === "new" ? <BoxFormScreen key="new" presetCode={arg} />
      : page === "edit" && arg ? <BoxFormScreen key={arg} editCode={arg} />
      : page === "labels" ? <LabelsScreen key={arg} only={arg} />
      : page === "scan" ? <ScanScreen />
      : page === "places" ? <PlacesScreen />
      : page === "place" ? <PlaceScreen key={arg} place={arg} />
      : page === "items" ? <ItemsScreen key={arg} outOnly={arg === "out"} />
      : page === "sync" ? <SyncScreen sync={sync} />
      : <HomeScreen />;
  }

  const tab =
    route.page === "scan" || route.page === "labels" || route.page === "items" ? route.page
    : route.page === "places" || route.page === "place" ? "places"
    : "boxes";
  return (
    <Ctx.Provider value={data ? { store, data, act, toast } : null}>
      <header class="topbar noprint">
        <a href="#/" class="wordmark">
          <span class="wordmark-lid" aria-hidden="true" />
          Storage bins
        </a>
        {signedIn && (
          <span class="topbar-right">
            <SyncBadge sync={sync} />
            <button class="textbtn" onClick={() => store.signOut().catch((e: Error) => toast(e.message))}>Sign out</button>
          </span>
        )}
      </header>
      <main class={signedIn ? "with-tabs" : ""}>{screen}</main>
      {signedIn && (
        <nav class="tabs noprint" aria-label="Main">
          <a href="#/" aria-current={tab === "boxes" ? "page" : undefined}><Icon name="box" />Boxes</a>
          <a href="#/places" aria-current={tab === "places" ? "page" : undefined}><Icon name="pin" />Places</a>
          <a href="#/items" aria-current={tab === "items" ? "page" : undefined}><Icon name="list" />Items</a>
          <a href="#/scan"aria-current={tab === "scan" ? "page" : undefined}><Icon name="scan" />Scan</a>
          <a href="#/labels" aria-current={tab === "labels" ? "page" : undefined}><Icon name="label" />Labels</a>
        </nav>
      )}
      <div class={"toast noprint" + (toastText ? " show" : "")} role="status" aria-live="polite">
        <span>{toastText}</span>
        {toastText && toastUndo && (
          <button class="toast-undo" onClick={() => {
            const undo = toastUndo;
            setToastText("");
            setToastUndo(null);
            undo();
          }}>Undo</button>
        )}
      </div>
    </Ctx.Provider>
  );
}
