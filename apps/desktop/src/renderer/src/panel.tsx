import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/base.css";
import { flint } from "./lib/api";
import { shortcuts } from "./lib/shortcuts";
import { startThemeSync } from "./lib/theme";
import { ErrorBoundary } from "./ui/ErrorBoundary";
import { ToastProvider } from "./ui/Toast";
import { AlertWindow } from "./features/calendar/panel/AlertWindow";
import { Panel } from "./features/calendar/panel/Panel";

// The windows of the menu bar calendar. Apart from main.tsx, so they load only the calendar.
startThemeSync(flint);
shortcuts.attach(document);
const event = new URLSearchParams(window.location.search).get("event");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <ToastProvider>{event ? <AlertWindow eventId={event} /> : <Panel />}</ToastProvider>
    </ErrorBoundary>
  </StrictMode>,
);
