// Page-side glue for the service worker.

export function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  // Production only: this worker caches the app shell, which would serve
  // stale modules under Vite's dev server.
  if (import.meta.env.DEV || !("serviceWorker" in navigator)) return Promise.resolve(null);
  return navigator.serviceWorker
    .register("/service-worker.js")
    .catch((error: unknown) => {
      console.warn("service worker registration failed", error);
      return null;
    });
}

/** Listen for messages from the service worker. Returns a teardown. */
export function onServiceWorkerMessage(handler: (data: unknown) => void): () => void {
  const listener = (event: MessageEvent) => handler(event.data);
  navigator.serviceWorker.addEventListener("message", listener);
  return () => navigator.serviceWorker.removeEventListener("message", listener);
}

/**
 * Raise a notification from the page itself, with the same `tag` the
 * service worker uses for pushes, so the two can never double up.
 */
export async function showLocalNotification(title: string, body: string): Promise<void> {
  if (!("serviceWorker" in navigator) || Notification.permission !== "granted") return;
  try {
    const registration = await navigator.serviceWorker.ready;
    registration.active?.postMessage({ type: "show-notification", title, body, kind: "alarm" });
  } catch {
    // no active worker yet
  }
}
