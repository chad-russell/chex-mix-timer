// The alarm sound. Two goals: play whenever it possibly can, and when it
// cannot, tell the caller right away so it can ask for a tap.
//
// Why this is fiddly: browsers refuse to start audio without a user
// gesture, and a gesture does not survive "the screen was off for ten
// minutes" or "this page was opened by tapping a notification". The
// classic failure this app shipped with: timer ends in the background →
// push notification → user taps it → page opens → play() rejected →
// silence, and a button that *said* "Play Alarm" while the UI hinted at a
// button called "Play Song".
//
// What makes it work:
//   - Unlock the ONE shared <audio> element with a real (unmuted) play of
//     a tiny silent sample, synchronously inside a gesture. A *muted* play
//     does not count on iPhone, and `volume` is read-only there — so the
//     old muted unlock never worked on iOS at all.
//   - Have the song downloaded and decoded before it is needed, as a
//     Blob on that same element, so nothing depends on the network at the
//     moment the round ends. (It used to be fetched lazily — on crowded
//     Wi-Fi that meant a wait, a timeout, and "no sound".)
//   - Keep a Web Audio context alive from the same gesture as a fallback
//     alarm, so a blocked <audio> still leaves *something* that can ring.
//   - Never leave the caller guessing: play() is "song", "beep" or null.

export type AlarmSound = "song" | "beep" | null;

const SONG_URL = "/audio/stir-it-up.mp3";

let element: HTMLAudioElement | null = null;
let context: AudioContext | null = null;
let unlocked = false;
let songUrl: string | null = null;
let songLoading: Promise<void> | null = null;
let beepTimer: number | null = null;
let unlocking = false;
let alarmActive = false;
let mediaHandlers: { play: (() => void) | null; stop: (() => void) | null } = {
  play: null,
  stop: null,
};

function audio(): HTMLAudioElement {
  if (!element) {
    element = new Audio();
    element.loop = true;
    element.preload = "auto";
  }
  return element;
}

// 100 ms of genuine silence as a Blob URL: instant to load, so the
// unlocking play() resolves inside the gesture window.
let silentUrl: string | null = null;
function silentSample(): string {
  if (silentUrl) return silentUrl;
  const rate = 8000;
  const samples = 800;
  const buffer = new ArrayBuffer(44 + samples);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true); // 8-bit
  text(36, "data");
  view.setUint32(40, samples, true);
  new Uint8Array(buffer, 44).fill(128); // 8-bit silence is the midpoint
  silentUrl = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
  return silentUrl;
}

/** Where the song comes from right now: the local copy if we have one. */
function songSource(): string {
  return songUrl ?? new URL(SONG_URL, location.href).href;
}

/** Download the song now rather than when the round ends. */
export function preloadSong(): Promise<void> {
  if (songLoading) return songLoading;
  if (songUrl) return Promise.resolve();
  songLoading = (async () => {
    try {
      const response = await fetch(SONG_URL); // the service worker caches this
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      songUrl = URL.createObjectURL(await response.blob());
    } catch {
      songUrl = null; // fall back to the network URL; it may still stream
    }
  })().finally(() => {
    songLoading = null;
  });
  return songLoading;
}

/** Make sure the shared element is holding the song, loaded and ready. */
async function armSong(): Promise<void> {
  await preloadSong();
  const el = audio();
  if (el.src !== songSource()) {
    el.src = songSource();
    el.load();
  }
}

/**
 * Call synchronously from a user gesture (Start, or any tap). Everything
 * up to play() runs synchronously: after an `await`, iOS no longer counts
 * the gesture.
 */
export function unlockAudio(): void {
  try {
    context ??= new AudioContext();
    // On iOS the context is suspended whenever the page leaves the
    // foreground, so resume it on every gesture, not just the first.
    if (context.state === "suspended") void context.resume().catch(() => undefined);
  } catch {
    // no Web Audio here; the <audio> path may still work
  }

  if (unlocked || unlocking) return;
  // If the alarm is already sounding, the element is evidently unlocked —
  // and it must be left alone (swapping its source would stop the song).
  if (alarmActive) {
    unlocked = true;
    return;
  }

  unlocking = true;
  const el = audio();
  el.loop = false;
  el.src = silentSample();
  el
    .play()
    .then(() => {
      unlocked = true;
    })
    .catch(() => undefined)
    // Let the silent sample actually run before swapping in the song.
    .then(() => new Promise<void>((resolve) => setTimeout(resolve, 150)))
    .then(() => {
      unlocking = false;
      // A tap on "Play Song" may have taken the element over meanwhile
      // (that aborts the silent play). Then it is the alarm's now.
      if (alarmActive) {
        unlocked = true;
        return;
      }
      el.pause();
      el.loop = true;
      void armSong();
    });
}

/** Wire every user gesture to `unlockAudio`, once. Returns a teardown. */
export function installAudioUnlock(): () => void {
  const unlock = () => unlockAudio();
  for (const type of ["pointerdown", "keydown", "touchend"] as const) {
    window.addEventListener(type, unlock, { capture: true, passive: true });
  }
  void armSong();
  return () => {
    for (const type of ["pointerdown", "keydown", "touchend"] as const) {
      window.removeEventListener(type, unlock, true);
    }
  };
}

function setMediaSession(state: MediaSessionPlaybackState): void {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.playbackState = state;
    if (state === "playing") {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: "Round over — time to mix!",
        artist: "Chex Mix Timer",
        album: "Chex Mix",
        artwork: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        ],
      });
      navigator.mediaSession.setActionHandler("play", () => mediaHandlers.play?.());
      navigator.mediaSession.setActionHandler("pause", () => mediaHandlers.stop?.());
      navigator.mediaSession.setActionHandler("stop", () => mediaHandlers.stop?.());
    } else {
      navigator.mediaSession.metadata = null;
      for (const action of ["play", "pause", "stop"] as const) {
        navigator.mediaSession.setActionHandler(action, null);
      }
    }
  } catch {
    // Media Session is a nicety
  }
}

/** Lock-screen / headset controls while the alarm plays. */
export function onMediaAction(handlers: { play?: () => void; stop?: () => void }): void {
  mediaHandlers = { play: handlers.play ?? null, stop: handlers.stop ?? null };
}

function startBeep(): boolean {
  if (!context || context.state !== "running") return false;
  const ctx = context;
  const ding = (at: number, frequency: number) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.6, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
    oscillator.start(at);
    oscillator.stop(at + 0.5);
  };
  const pattern = () => {
    const now = ctx.currentTime;
    ding(now, 988); // B5
    ding(now + 0.5, 1319); // E6
  };
  pattern();
  beepTimer = window.setInterval(pattern, 1500);
  alarmActive = true;
  setMediaSession("playing");
  return true;
}

/**
 * Ring the alarm and report what happened. Resolving to null means the
 * browser refused (no gesture on this page yet) — the caller should ask
 * for a tap; the next one anywhere will succeed.
 *
 * play() is reached without any `await`, so this is safe to call straight
 * from a gesture handler.
 */
export function playAlarm(): Promise<AlarmSound> {
  const el = audio();
  const source = songSource();
  if (el.src !== source) {
    el.src = source; // the local copy when we have it, else the network
    el.load();
  }
  el.loop = true;
  let playback: Promise<void>;
  try {
    el.currentTime = 0;
    // Resolves only once playback has really started.
    playback = el.play();
  } catch (error) {
    playback = Promise.reject(error);
  }
  return playback.then(
    () => {
      alarmActive = true;
      setMediaSession("playing");
      return "song";
    },
    // Autoplay blocked, or the file is unusable.
    () => (startBeep() ? "beep" : null),
  );
}

export function stopAlarm(): void {
  alarmActive = false;
  const el = element;
  if (el) {
    el.pause();
    try {
      el.currentTime = 0;
    } catch {
      // not seekable yet
    }
  }
  if (beepTimer !== null) {
    window.clearInterval(beepTimer);
    beepTimer = null;
  }
  setMediaSession("none");
}
