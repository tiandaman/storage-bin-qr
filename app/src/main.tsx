import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow-condensed/latin-700.css";
import "./styles.css";
import { render } from "preact";
import { App } from "./app";
import { createStore } from "./store";

createStore().then((store) => render(<App store={store} />, document.getElementById("app")!));

// Keeps the app itself on the device so it opens without a connection.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
