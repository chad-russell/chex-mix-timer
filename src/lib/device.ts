// Platform facts the alert logic depends on.

/** iPadOS identifies as Macintosh; a touch-capable "Mac" is an iPad. */
export function isIOS(): boolean {
  const ua = navigator.userAgent;
  const touchPoints = navigator.maxTouchPoints ?? 0;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
}

/** Running as an installed (Home Screen) app rather than a browser tab. */
export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  const mq = window.matchMedia?.("(display-mode: standalone)");
  return nav.standalone === true || mq?.matches === true;
}

export function isPushCapable(): boolean {
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

/**
 * iOS delivers Web Push to Home Screen apps only — never to a Safari tab,
 * even though the tab reports full push support.
 */
export function pushNeedsInstall(): boolean {
  return isIOS() && !isStandalone();
}

export type AlertState =
  | "ready"
  | "needs-install"
  | "denied"
  | "default"
  | "unsupported";

/** What stands between this device and a working push alert, if anything. */
export function alertState(): AlertState {
  if (!isPushCapable()) return "unsupported";
  if (pushNeedsInstall()) return "needs-install";
  const permission = Notification.permission;
  if (permission === "granted") return "ready";
  if (permission === "denied") return "denied";
  return "default";
}

export function onInstallStateChange(listener: () => void): () => void {
  const mq = window.matchMedia?.("(display-mode: standalone)");
  mq?.addEventListener?.("change", listener);
  return () => mq?.removeEventListener?.("change", listener);
}
