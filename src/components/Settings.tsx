import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import useDisplayMode from "../hooks/useDisplayMode";
import useLocalStorage from "../hooks/useLocalStorage";
import {
  alertState,
  isPushCapable,
  onInstallStateChange,
  type AlertState,
} from "../lib/device";
import {
  ensurePushSubscription,
  getSavedSubscription,
  sendTestAlert,
  unsubscribePush,
  type PushFailure,
  type TestResult,
} from "../lib/push";

const ALERT_LABEL: Record<AlertState, string> = {
  ready: "Ready",
  "needs-install": "Not installed (iOS needs Home Screen)",
  default: "Not asked yet",
  denied: "Blocked in browser settings",
  unsupported: "Not supported here",
};

function testOutcome(result: TestResult | PushFailure): string {
  if (result.ok) return "Test alert sent — it should appear in a few seconds.";
  if (result.reason === "network") return "Could not reach the server (offline?).";
  if (result.reason === "unavailable") return "Alerts are unavailable right now.";
  return `The server rejected the test: ${result.detail ?? "unknown reason"}.`;
}

export default function Settings() {
  const { isStandalone, isIOS } = useDisplayMode();
  const [alerts, setAlerts] = useState<AlertState>(() => alertState());
  const [status, setStatus] = useState<string>("");
  const [sub, setSub] = useState(() => getSavedSubscription());
  const [testMode, setTestMode] = useLocalStorage<boolean>("cfg_testMode", false);

  // Permission and install state can change while the app is open (the
  // user flips a system setting, or adds the app to the Home Screen).
  useEffect(() => {
    const refresh = () => {
      setAlerts(alertState());
      setSub(getSavedSubscription());
    };
    document.addEventListener("visibilitychange", refresh);
    const teardown = onInstallStateChange(refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      teardown();
    };
  }, []);

  useEffect(() => {
    if (alerts !== "ready") return;
    void ensurePushSubscription()
      .then((fresh) => setSub(fresh ?? getSavedSubscription()))
      .catch(() => undefined);
  }, [alerts]);

  const canPush = isPushCapable();

  async function enableNotifications() {
    if (!("Notification" in window)) return;
    const permission = await Notification.requestPermission();
    setAlerts(alertState());
    if (permission === "granted") {
      setSub((await ensurePushSubscription().catch(() => null)) ?? getSavedSubscription());
      setStatus("Notifications enabled. Send a test alert to check your volume.");
    } else {
      setStatus("Notifications were not enabled.");
    }
  }

  async function testAlert() {
    setStatus(testOutcome(await sendTestAlert()));
  }

  async function resubscribe() {
    const fresh = await ensurePushSubscription({ force: true }).catch(() => null);
    setSub(fresh ?? getSavedSubscription());
    setStatus(fresh ? "Subscribed again with a fresh subscription." : "Could not subscribe this device.");
  }

  async function unsubscribeNotifications() {
    await unsubscribePush();
    setSub(getSavedSubscription());
    setStatus("Unsubscribed from push notifications.");
  }

  return (
    <div className="section-card bg-white border-2 border-green-500 rounded-3xl shadow-xl p-6 md:p-10 w-full max-w-xl">
      <motion.h2 className="text-3xl font-bold text-green-800 mb-4">
        Settings
      </motion.h2>

      <div className="space-y-3 text-sm">
        <div className="p-4 rounded-xl border-2 bg-blue-50 border-blue-500">
          <label className="flex items-center justify-between cursor-pointer">
            <div>
              <div className="font-semibold text-blue-800 text-base">Test Mode</div>
              <div className="text-blue-700 text-xs mt-1">
                Timer runs for 10 seconds instead of 15 minutes
              </div>
            </div>
            <input
              type="checkbox"
              className="toggle toggle-primary border-2 border-blue-600 bg-blue-200"
              checked={testMode}
              onChange={(e) => setTestMode(e.target.checked)}
            />
          </label>
        </div>

        <div className="p-3 rounded-xl border bg-green-50 border-green-200 text-black">
          <div>
            <span className="font-semibold">PWA installed:</span>{" "}
            {isStandalone ? "Yes" : "No"}
          </div>
          <div>
            <span className="font-semibold">Device:</span>{" "}
            {isIOS ? "iOS" : "Other"}
          </div>
          <div>
            <span className="font-semibold">Push capable:</span>{" "}
            {canPush ? "Yes" : "No"}
          </div>
          <div>
            <span className="font-semibold">Alerts:</span> {ALERT_LABEL[alerts]}
          </div>
          <div>
            <span className="font-semibold">App Version:</span>{" "}
            {__APP_VERSION__}
          </div>
          <div className="truncate">
            <span className="font-semibold">Subscribed endpoint:</span>{" "}
            {sub?.endpoint ? new URL(sub.endpoint).host + " …" : "None"}
          </div>
        </div>

        {!isStandalone && isIOS && (
          <div className="p-3 bg-yellow-50 border-2 border-yellow-500 rounded-xl text-yellow-800">
            On iPhone, install this app to Home Screen (Share → Add to Home
            Screen) to enable push notifications.
          </div>
        )}

        {alerts === "default" && (
          <button
            className="btn btn-outline border-2 border-yellow-500 hover:bg-yellow-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-yellow-400 text-yellow-700 w-full"
            onClick={enableNotifications}
          >
            Enable Notifications
          </button>
        )}

        {alerts === "ready" && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                className="btn btn-primary bg-green-500 border-2 border-green-600 hover:bg-green-600 text-white rounded-xl shadow-lg font-semibold w-full"
                onClick={testAlert}
              >
                Send Test Alert
              </button>
              <button
                className="btn btn-secondary btn-outline border-2 border-green-500 hover:bg-green-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-400 text-green-700 w-full"
                onClick={resubscribe}
              >
                Resubscribe
              </button>
            </div>
            {sub && (
              <button
                className="btn btn-secondary btn-outline border-2 border-red-500 hover:bg-red-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-400 text-red-700 w-full mt-3"
                onClick={unsubscribeNotifications}
              >
                Unsubscribe from Push Notifications
              </button>
            )}
          </>
        )}

        <button
          className="btn btn-secondary btn-outline border-2 border-red-500 hover:bg-red-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-400 text-red-700 w-full mt-3"
          onClick={() => {
            try {
              localStorage.clear();
            } catch {
              // ignore
            }
            try {
              navigator.vibrate?.(50);
            } catch {
              // ignore
            }
            // Reload to ensure all state resets to defaults
            window.location.reload();
          }}
        >
          Clear Local Storage
        </button>
        {status && (
          <div
            role="status"
            className="p-3 text-sm text-green-800 bg-green-50 border border-green-200 rounded-xl"
          >
            {status}
          </div>
        )}
      </div>
    </div>
  );
}
