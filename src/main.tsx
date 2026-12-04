import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { alertState } from "./lib/device";
import { installAudioUnlock } from "./lib/audio";
import { ensurePushSubscription } from "./lib/push";
import { registerServiceWorker } from "./lib/serviceWorker";

// Bootstrap, once per page load — no component needed.
// From here on, every user gesture unlocks audio for later alarms.
const teardownAudio = installAudioUnlock();
void import.meta.hot?.dispose(teardownAudio);

void registerServiceWorker().then((registration) => {
  if (!registration || alertState() !== "ready") return;
  // Permission already granted on this device: make sure the subscription
  // under it is one the server can still use.
  void ensurePushSubscription().catch(() => undefined);
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
