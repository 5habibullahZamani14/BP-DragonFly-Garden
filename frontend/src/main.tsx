/*
 * main.tsx — React application entry point.
 *
 * This is the very first file that runs when the browser loads the app.
 * It mounts the React component tree into the <div id="root"> element
 * that lives in index.html.
 *
 * App.tsx owns the shared provider stack, including accessibility settings,
 * so this entry point only mounts the application once.
 */

import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import "./i18n";
import { reportCustomerStartup } from "./lib/startupDiagnostics";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Application root element is missing.");

createRoot(rootElement).render(<App />);

const query = new URLSearchParams(window.location.search);
if (query.has("qr") || query.has("qr_code") || query.has("table") || query.get("view") === "customer") {
  reportCustomerStartup({
    stage: "app_start",
    result: "started",
    duration_ms: performance.now(),
  });
}
document.dispatchEvent(new Event("dfg-app-ready"));
