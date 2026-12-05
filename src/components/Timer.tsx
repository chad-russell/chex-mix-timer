import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Play, Pause, StepForward, StepBack, Bell } from "lucide-react";
import useLocalStorage from "../hooks/useLocalStorage";
import { alertState, onInstallStateChange, type AlertState } from "../lib/device";
import {
  cancelAlarm,
  ensurePushSubscription,
  scheduleAlarm,
  sendTestAlert,
  type PushFailure,
  type ScheduleResult,
  type TestResult,
} from "../lib/push";
import {
  onMediaAction,
  playAlarm,
  stopAlarm,
  unlockAudio,
  type AlarmSound,
} from "../lib/audio";
import { onServiceWorkerMessage, showLocalNotification } from "../lib/serviceWorker";

// The Screen Wake Lock API, which the DOM lib does not describe yet.
interface WakeLockSentinel extends EventTarget {
  release(): Promise<void>;
  readonly type: "screen";
}

interface WakeLock {
  request(type: "screen"): Promise<WakeLockSentinel>;
}

type AlertNote = { tone: "ok" | "warn" | "bad"; text: string };

// Same object for the lifetime of the page.
const wakeLockApi = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;

const describe = (error: unknown) =>
  error instanceof Error ? `${error.name}, ${error.message}` : String(error);

const NOTE_STYLE: Record<AlertNote["tone"], string> = {
  ok: "bg-green-50 border-green-500 text-green-800",
  warn: "bg-yellow-50 border-yellow-500 text-yellow-800",
  bad: "bg-red-50 border-red-500 text-red-800",
};

const KEEP_SCREEN_ON = "Keep this screen on to hear the alarm.";

// Every failure is said out loud. The first version swallowed all of
// these, so a timer running with no alert behind it looked exactly like
// one that had one.
function noteFor(
  result: ScheduleResult | TestResult | PushFailure,
  context: "alarm" | "test",
): AlertNote {
  if (result.ok) {
    return context === "test"
      ? { tone: "ok", text: "Test alert sent — it should appear in a few seconds. Check your volume." }
      : { tone: "ok", text: "Alert scheduled — you can lock your phone until the round ends." };
  }
  if (result.reason === "network") {
    return { tone: "warn", text: "You look offline, so no alert could be scheduled. Keep this screen on." };
  }
  if (result.reason === "unavailable") {
    return { tone: "warn", text: "Alerts are unavailable right now. Keep this screen on to hear the alarm." };
  }
  return { tone: "bad", text: "The alert was rejected, so it will not arrive. Keep this screen on." };
}

function formatTime(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60)
    .toString()
    .padStart(2, "0");
  const s = (total % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

/** `onRing` is called the moment a round ends, so the app can show this screen. */
export default function Timer({ onRing }: { onRing?: () => void }) {
  const [alerts, setAlerts] = useState<AlertState>(() => alertState());
  const [alertNote, setAlertNote] = useState<AlertNote | null>(null);
  // What the last attempt to ring achieved: the song, the fallback beep,
  // or nothing (the browser wants a tap first).
  const [alarmSound, setAlarmSound] = useState<AlarmSound>(null);

  const [totalRounds] = useState(4);
  const [intervalMinutes] = useState(15);
  const [testMode] = useLocalStorage<boolean>("cfg_testMode", false);
  const [soundEnabled] = useLocalStorage<boolean>("cfg_sound", true);

  const [currentRound, setCurrentRound] = useLocalStorage<number>(
    "state_currentRound",
    1,
  );
  const [running, setRunning] = useLocalStorage<boolean>(
    "state_running",
    false,
  );
  const [endTime, setEndTime] = useLocalStorage<number | null>(
    "state_endTime",
    null,
  );
  const [now, setNow] = useState(() => Date.now());
  const [celebrate, setCelebrate] = useState(false);
  const [timerEnded, setTimerEnded] = useLocalStorage<boolean>(
    "state_timerEnded",
    false,
  );
  const [alarmSilenced, setAlarmSilenced] = useLocalStorage<boolean>(
    "state_alarmSilenced",
    false,
  );

  const wakeLock = useRef<WakeLockSentinel | null>(null);

  // Stable identities, so the deadline effect below can depend on them.
  const acquireWakeLock = useCallback(async () => {
    if (!wakeLockApi) return;
    try {
      wakeLock.current = await wakeLockApi.request("screen");
    } catch (error) {
      console.warn(`Wake Lock unavailable: ${describe(error)}`);
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    if (!wakeLock.current) return;
    try {
      await wakeLock.current.release();
      wakeLock.current = null;
    } catch (error) {
      console.warn(`Wake Lock release failed: ${describe(error)}`);
    }
  }, []);

  // A page coming back from the background — screen unlocked, tab
  // refocused, restored from back-forward cache, or woken by a tap on the
  // notification — re-reads the clock first. On phones the page is frozen
  // while hidden, so the interval has not run for a while and the round
  // may already be over.
  useEffect(() => {
    const refresh = () => {
      setNow(Date.now());
      setAlerts(alertState());
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("focus", refresh);
    const teardown = onInstallStateChange(refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("pageshow", refresh);
      window.removeEventListener("focus", refresh);
      teardown();
    };
  }, []);

  // Keep the push subscription honest: ask the browser for the live one
  // on load and replace any that is bound to a key the server no longer
  // uses — exactly what a subscription carried over from last season is.
  useEffect(() => {
    if (alerts === "ready") void ensurePushSubscription().catch(() => undefined);
  }, [alerts]);

  // Messages from the service worker: a tap on the notification, or the
  // browser having rotated the subscription under us.
  useEffect(
    () =>
      onServiceWorkerMessage((data) => {
        const message = (data ?? {}) as { type?: string };
        if (message.type !== "alarm-click" && message.type !== "push-subscription-changed") return;
        setNow(Date.now());
        const pending = running && endTime !== null && endTime > 0;
        if (message.type === "push-subscription-changed" && pending && endTime !== null) {
          void scheduleAlarm(endTime, "Time to mix!", `Round ${currentRound} finished`);
        }
      }),
    [running, endTime, currentRound],
  );

  const intervalMs = testMode ? 10 * 1000 : intervalMinutes * 60 * 1000;
  const remaining = endTime ? endTime - now : intervalMs;
  const percent = useMemo(() => {
    const elapsed = endTime
      ? Math.max(0, intervalMs - Math.max(0, remaining))
      : 0;
    const pct = Math.round((elapsed / intervalMs) * 100);
    return Math.min(100, Math.max(0, pct));
  }, [remaining, endTime, intervalMs]);

  const ticking = running && !timerEnded;
  useEffect(() => {
    if (!ticking) return;
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, [ticking]);

  // The round is over the moment the clock says so. An absolute time, so
  // sleeping, freezing and backgrounding cannot make it drift.
  useEffect(() => {
    if (!running || endTime === null) return;
    if (remaining <= 0) {
      setCelebrate(true);
      setTimeout(() => setCelebrate(false), 1200);
      setRunning(false);
      setTimerEnded(true);
      setAlarmSilenced(false);
      void releaseWakeLock();
      // This screen may be hidden behind the recipe or Settings right now.
      onRing?.();
    }
  }, [running, endTime, remaining, soundEnabled, setRunning, setTimerEnded, setAlarmSilenced, releaseWakeLock, onRing]);

  // If the page is merely hidden — not frozen — its JavaScript is still
  // running and will play the song from the background. Say why on screen
  // too, under the same tag the service worker uses, so a push arriving
  // on top replaces this instead of stacking a second notification.
  useEffect(() => {
    if (!timerEnded || document.visibilityState === "visible") return;
    void showLocalNotification(`Round ${currentRound} over!`, "Time to mix and put back in the oven!");
  }, [timerEnded, currentRound]);

  const silenceAlarm = useCallback(() => {
    stopAlarm();
    setAlarmSilenced(true);
    setAlarmSound(null);
  }, [setAlarmSilenced]);

  const retryAlarm = useCallback(
    () =>
      void playAlarm().then((sound) => {
        if (sound) setAlarmSound(sound);
      }),
    [],
  );

  // Lock-screen and headset controls while the alarm rings.
  useEffect(() => {
    onMediaAction({ play: retryAlarm, stop: silenceAlarm });
  }, [retryAlarm, silenceAlarm]);

  const alarmDue = timerEnded && !alarmSilenced && soundEnabled;
  useEffect(() => {
    if (!alarmDue) {
      stopAlarm();
      setAlarmSound(null);
      return;
    }
    let current = true;
    void playAlarm().then((sound) => {
      if (current) setAlarmSound(sound);
    });
    return () => {
      current = false;
    };
  }, [alarmDue]);

  useEffect(() => {
    if (alarmSound) navigator.vibrate?.([200, 100, 200]);
  }, [alarmSound]);

  // When the browser refused (null) the alarm is one tap away: the first
  // tap, key press, or return to the foreground anywhere tries again. The
  // gesture handler that unlocks audio runs first (capture phase, wired at
  // app start), so this play() lands on an unlocked element.
  useEffect(() => {
    if (!alarmDue || alarmSound) return;
    const retry = () => void playAlarm().then((sound) => setAlarmSound(sound));
    const events = ["pointerdown", "keydown", "touchend", "visibilitychange", "pageshow", "focus"] as const;
    for (const type of events) window.addEventListener(type, retry, { capture: true, passive: true });
    return () => {
      for (const type of events) window.removeEventListener(type, retry, true);
    };
  }, [alarmDue, alarmSound]);

  function armAlert(at: number, round: number) {
    void scheduleAlarm(at, "Time to mix!", `Round ${round} finished`).then((result) =>
      setAlertNote(noteFor(result, "alarm")),
    );
  }

  async function enableNotifications() {
    if (!("Notification" in window)) return;
    setAlerts(alertState());
    const permission = await Notification.requestPermission();
    setAlerts(alertState());
    if (permission !== "granted") return;
    const subscription = await ensurePushSubscription().catch(() => null);
    setAlertNote(
      subscription
        ? { tone: "ok", text: "Notifications on. Send a test alert to check your volume." }
        : { tone: "warn", text: "Permission granted, but this device could not be subscribed." },
    );
  }

  async function testAlert() {
    setAlertNote(noteFor(await sendTestAlert(), "test"));
  }

  // unlockAudio() is the first thing each of these does, synchronously: it
  // is the user gesture that buys the right to play the song later —
  // possibly after the screen has been off for ten minutes.
  function startTimer() {
    if (running) return;
    unlockAudio();
    setAlertNote(null);
    setEndTime(Date.now() + intervalMs);
    setRunning(true);
    setTimerEnded(false);
    stopAlarm();
    void acquireWakeLock();
    if (alerts === "ready") armAlert(Date.now() + intervalMs, currentRound);
  }

  function pauseTimer() {
    if (!running || endTime === null) return;
    const left = Math.max(0, endTime - Date.now());
    setEndTime(-left);
    setRunning(false);
    stopAlarm();
    void releaseWakeLock();
    setAlertNote(null);
    void cancelAlarm();
  }

  function resumeTimer() {
    if (running || endTime === null) return;
    unlockAudio();
    setAlertNote(null);
    const snapshot = endTime < 0 ? -endTime : intervalMs;
    const at = Date.now() + snapshot;
    setEndTime(at);
    setRunning(true);
    setTimerEnded(false);
    stopAlarm();
    void acquireWakeLock();
    if (alerts === "ready") armAlert(at, currentRound);
  }

  function startNextRound() {
    unlockAudio();
    stopAlarm();
    setAlertNote(null);
    setTimerEnded(false);
    setAlarmSilenced(false);
    if (currentRound < totalRounds) {
      const round = currentRound + 1;
      const at = Date.now() + intervalMs;
      setCurrentRound(round);
      setEndTime(at);
      setRunning(true);
      void acquireWakeLock();
      if (alerts === "ready") armAlert(at, round);
    } else {
      setRunning(false);
      setEndTime(null);
      setCurrentRound(1);
      void releaseWakeLock();
      void cancelAlarm();
    }
  }

  function prevRound() {
    stopAlarm();
    setTimerEnded(false);
    setAlarmSilenced(false);
    setCurrentRound((r) => Math.max(1, r - 1));
    setEndTime(null);
    setRunning(false);
    void releaseWakeLock();
    void cancelAlarm();
  }

  function nextRound() {
    stopAlarm();
    setTimerEnded(false);
    setAlarmSilenced(false);
    setCurrentRound((r) => Math.min(totalRounds, r + 1));
    setEndTime(null);
    setRunning(false);
    void releaseWakeLock();
    void cancelAlarm();
  }

  const isPausedSnapshot = !running && (endTime ?? 0) < 0;
  const displayRemaining = timerEnded
    ? 0
    : isPausedSnapshot
      ? -Number(endTime)
      : running && endTime
        ? endTime - now
        : intervalMs;

  if (timerEnded) {
    if (!alarmSilenced) {
      return (
        <div className="section-card bg-white border-2 border-yellow-500 rounded-3xl shadow-xl p-6 md:p-10 w-full max-w-sm sm:max-w-md md:max-w-xl flex flex-col items-center justify-center">
          <h2 className="text-5xl font-bold text-green-800 mb-6">
            Round {currentRound} Over!
          </h2>
          <div className="text-xl md:text-2xl font-semibold text-yellow-800 mb-6 text-center">
            Time to mix and put back in the oven!
          </div>
          {alarmSound ? (
            <button
              className="btn btn-primary bg-green-500 border-2 border-green-600 hover:bg-green-600 text-white rounded-xl shadow-lg font-semibold focus:outline-none focus:ring-2 focus:ring-green-400 btn-lg text-2xl"
              onClick={silenceAlarm}
            >
              Stop Playing
            </button>
          ) : (
            <button
              className="btn btn-primary bg-yellow-500 border-2 border-yellow-600 hover:bg-yellow-600 text-white rounded-xl shadow-lg font-semibold focus:outline-none focus:ring-2 focus:ring-yellow-400 btn-lg text-2xl"
              onClick={retryAlarm}
            >
              <Play className="text-white" size={22} /> Play Song
            </button>
          )}
          {!alarmSilenced && (
            <button
              className="btn btn-secondary btn-outline border-2 border-green-500 hover:bg-green-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-400 text-green-700 mt-6"
              onClick={startNextRound}
            >
              {currentRound < totalRounds
                ? `Start Round ${currentRound + 1}`
                : "Restart Timer"}
            </button>
          )}
          {alarmSound === null && (
            <div className="mt-4 text-yellow-800 bg-yellow-50 border-2 border-yellow-500 rounded-xl p-3 text-center">
              Your phone blocked auto-play — this happens when the app is
              opened from a notification. Tap anywhere to play the song, and
              check Silent Mode and volume.
            </div>
          )}
        </div>
      );
    } else {
      return (
        <div className="section-card bg-white border-2 border-green-500 rounded-3xl shadow-xl p-8 md:p-12 flex flex-col items-center justify-center">
          <button
            className="btn btn-primary bg-green-500 border-2 border-green-600 hover:bg-green-600 text-white rounded-xl shadow-lg font-semibold focus:outline-none focus:ring-2 focus:ring-green-400 btn-lg text-2xl"
            onClick={startNextRound}
          >
            {currentRound < totalRounds
              ? `Start Round ${currentRound + 1}`
              : "Restart Timer"}
          </button>
        </div>
      );
    }
  }

  return (
    <div className="section-card bg-white border-2 border-green-500 rounded-3xl shadow-xl p-4 md:p-12 w-full mx-auto">
      <div className="flex flex-col md:flex-row gap-4 md:gap-16 items-center">
        <div className="flex-1 grid place-items-center p-4 md:p-8">
          <motion.div
            className="relative"
            initial={{ scale: 0.95, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 120, damping: 12 }}
          >
            <div
              className="timer-progress"
              style={
                {
                  "--value": percent,
                } as React.CSSProperties
              }
              role="progressbar"
            >
              <div className="text-center">
                <div className="text-6xl md:text-7xl font-bold tabular-nums text-green-600">
                  {formatTime(displayRemaining)}
                </div>
              </div>
            </div>
            <motion.div
              className="absolute -inset-4 rounded-full pointer-events-none border-2 border-dashed border-green-500"
              animate={{ rotate: 360 }}
              transition={{ duration: 20, repeat: Infinity, ease: "linear" }}
            />
            <motion.div
              className="absolute -inset-2 rounded-full pointer-events-none"
              initial={false}
              animate={
                celebrate
                  ? {
                      boxShadow:
                        "0 0 0 8px rgba(22,163,74,0.3), 0 0 60px 12px rgba(22,163,74,0.2)",
                    }
                  : { boxShadow: "0 0 0 0 rgba(0,0,0,0)" }
              }
              transition={{ duration: 0.5 }}
            />
          </motion.div>
        </div>

        <div className="flex-1 w-full flex flex-col">
          <div className="flex items-center justify-center mb-4 md:mb-6">
            <div className="bg-green-100 rounded-2xl p-3 md:p-4 border-2 border-green-500 text-center w-full">
              <div className="text-2xl md:text-3xl font-medium text-green-600 mb-1">
                Round
              </div>
              <div className="text-4xl md:text-3xl font-bold text-green-600">
                {currentRound} / {totalRounds}
              </div>
            </div>
          </div>

          <div className="grid lg:grid-cols-3 md:grid-cols-1 gap-3 w-full">
            <button
              className="btn btn-secondary btn-outline border-2 border-green-500 hover:bg-green-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-400 text-green-700 disabled:border-gray-300 disabled:text-gray-400 disabled:bg-gray-100 md:col-start-1"
              onClick={prevRound}
              disabled={currentRound <= 1 || running || timerEnded}
            >
              <StepBack className="inline" size={18} /> Prev
            </button>

            {!running && !isPausedSnapshot && !timerEnded && (
              <button
                className="btn btn-primary bg-green-500 border-2 border-green-600 hover:bg-green-600 text-white rounded-xl shadow-lg font-semibold focus:outline-none focus:ring-2 focus:ring-green-400"
                onClick={startTimer}
              >
                <Play className="text-white" size={18} /> Start
              </button>
            )}

            {running && (
              <button
                className="btn bg-green-500 hover:bg-green-600 text-white rounded-xl shadow-lg font-semibold"
                onClick={pauseTimer}
              >
                <Pause className="text-white" size={18} /> Pause
              </button>
            )}

            {!running && isPausedSnapshot && !timerEnded && (
              <button
                className="btn btn-primary bg-green-500 hover:bg-green-600 text-white rounded-xl shadow-lg font-semibold focus:outline-none focus:ring-2 focus:ring-green-400"
                onClick={resumeTimer}
              >
                <Play className="text-white" size={18} /> Resume
              </button>
            )}

            <button
              className="btn btn-secondary btn-outline border-2 border-green-500 hover:bg-green-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-green-400 text-green-700 disabled:border-gray-300 disabled:text-gray-400 disabled:bg-gray-100"
              onClick={nextRound}
              disabled={currentRound >= totalRounds || running || timerEnded}
            >
              <StepForward className="inline" size={18} /> Next
            </button>
          </div>
        </div>
      </div>

      <div className="mt-6 space-y-3">
        {alertNote && (
          <div
            role="status"
            className={`p-3 rounded-xl border-2 text-sm ${NOTE_STYLE[alertNote.tone]}`}
          >
            {alertNote.text}
          </div>
        )}

        {alerts === "ready" && (
          <div className="flex items-center justify-between gap-3 p-3 bg-green-50 border-2 border-green-500 rounded-xl text-green-800 text-sm">
            <span>🔔 Alerts on — you can lock your phone until the round ends.</span>
            <button
              className="btn btn-sm btn-outline border-2 border-green-500 hover:bg-green-100 focus:outline-none focus:ring-2 focus:ring-green-400 text-green-700 whitespace-nowrap"
              onClick={testAlert}
            >
              Test alert
            </button>
          </div>
        )}

        {alerts === "needs-install" && (
          <div className="p-3 bg-yellow-50 border-2 border-yellow-500 rounded-xl text-yellow-800 text-sm">
            <div className="font-semibold mb-1">Want alerts with sound on iPhone?</div>
            <div>
              Add this app to your Home Screen (Share → Add to Home Screen),
              open it from there, then enable notifications. Until then, keep
              this screen on to hear the alarm.
            </div>
          </div>
        )}

        {alerts === "default" && (
          <button
            className="btn btn-outline border-2 border-yellow-500 hover:bg-yellow-50 rounded-xl focus:outline-none focus:ring-2 focus:ring-yellow-400 text-yellow-700 w-full"
            onClick={enableNotifications}
          >
            <Bell className="inline mr-2" size={18} />
            Enable Notifications
          </button>
        )}

        {alerts === "denied" && (
          <div className="p-3 bg-gray-50 border-2 border-gray-300 rounded-xl text-gray-700 text-sm">
            Notifications are blocked for this site (re-enable them in your
            browser’s site settings). {KEEP_SCREEN_ON}
          </div>
        )}

        {alerts === "unsupported" && (
          <div className="p-3 bg-gray-50 border-2 border-gray-300 rounded-xl text-gray-700 text-sm">
            This browser can’t show notifications. {KEEP_SCREEN_ON}
          </div>
        )}
      </div>
    </div>
  );
}
