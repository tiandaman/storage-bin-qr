// Just enough of a browser for the store to run under Node.
const g = globalThis as any;
g.window = {
  addEventListener() {},
  // Retry timers shouldn't keep the test process alive.
  setTimeout: (fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
};
g.document = { addEventListener() {}, visibilityState: "visible" };
Object.defineProperty(g.navigator, "onLine", { value: true, configurable: true });
g.location = { search: "", hash: "" };
