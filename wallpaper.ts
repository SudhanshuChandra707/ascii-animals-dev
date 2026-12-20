/**
 * A live desktop wallpaper: the animals full screen with no UI, for wallpaper tools that show a
 * web page (Wallpaper Engine or Lively Wallpaper on Windows, Plash on macOS, KDE's web
 * wallpaper…) and for the native app in native/. Built into one self-contained HTML file by
 * `npm run build:wallpaper`, which also makes a Wallpaper Engine project folder.
 *
 * Settings (wallpaper/settings.ts) come from three places, all optional:
 *   - the URL: ?show=scene:pond&mood=calm&weather=mix… (the settings' names; the old scene=,
 *     animal= and play= still work);
 *   - Wallpaper Engine's user properties (window.wallpaperPropertyListener);
 *   - the runtime API, window.asciiZoo: get(), apply({...}), choices(), next(), exports, stats(),
 *     onChange(). A WebView2 host is also told over chrome.webview.postMessage when it's ready
 *     and whenever a setting changes.
 * Every setting takes effect at once, except the renderer, which reloads the page.
 */
import { AnimalEngine, SCENES, Soundscape, type AnimalKey, type SceneKey, type Theme } from "./src";
import { themeAt, weatherFor } from "./ui";
import {
  changedKeys,
  choices,
  effectiveFps,
  fromWallpaperEngine,
  resolveSettings,
  settingsFromQuery,
  settingsToQuery,
  showsOf,
  tuningOf,
  wallpaperEngineFps,
  type AsciiZooChoices,
  type AsciiZooSettings,
  type Pick,
  type WallpaperEngineProperties,
} from "./wallpaper/settings";

export type { AsciiZooChoices, AsciiZooSettings };
export { weatherFor };

/** The runtime API, as window.asciiZoo. */
export interface AsciiZooApi {
  version: 1;
  /** The settings in effect. */
  get(): AsciiZooSettings;
  /** Check and clamp a change, apply it at once, and return the settings now in effect. */
  apply(partial: Partial<AsciiZooSettings>): AsciiZooSettings;
  /** Everything a host's menu can offer, with the limits and the defaults. */
  choices(): AsciiZooChoices;
  /** Skip to the next scene or animal in the cycle. */
  next(): void;
  /** The current frame as a PNG data: URL. */
  exportPNG(): Promise<string>;
  /** The current frame as plain ASCII, one line per row. */
  exportText(): string;
  /** The next `seconds` (default 3) as a looping GIF data: URL. */
  exportGIF(seconds?: number): Promise<string>;
  stats(): { fps: number; frameMs: number; detail: number };
  /** Called with the settings after every change; returns a function that stops it. */
  onChange(fn: (s: AsciiZooSettings) => void): () => void;
}

/** Wallpaper Engine's web wallpaper hooks. */
export interface WallpaperPropertyListener {
  applyUserProperties(props: WallpaperEngineProperties): void;
  applyGeneralProperties(props: Record<string, unknown>): void;
  setPaused?(paused: boolean): void;
}

/** What the wallpaper posts to a WebView2 host. */
export type HostMessage = { type: "asciizoo:ready"; settings: AsciiZooSettings } | { type: "asciizoo:settings"; settings: AsciiZooSettings };

interface WebView2 {
  postMessage(message: unknown): void;
  addEventListener?(type: "message", fn: (e: { data: unknown }) => void): void;
}

declare global {
  interface Window {
    asciiZoo?: AsciiZooApi;
    wallpaperPropertyListener?: WallpaperPropertyListener;
    chrome?: { webview?: WebView2 };
  }
}

const blobToDataURL = (blob: Blob) =>
  new Promise<string>((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => fail(reader.error ?? new Error("Couldn't read the image"));
    reader.readAsDataURL(blob);
  });

function start() {
  let settings = settingsFromQuery(location.search);
  /** The renderer the page was made with: a canvas keeps it for life, so changing it reloads. */
  const builtWith = settings.renderer;
  /** Wallpaper Engine's own frame limit, when it sends one. */
  let hostFps: number | null = null;
  /** Wallpaper Engine or a WebView2 host: they can let audio start without a click. */
  let permissiveHost = !!window.chrome?.webview;

  const canvas = document.querySelector("canvas")!;
  const system = matchMedia("(prefers-color-scheme: light)");
  const themeNow = (): Theme => (settings.theme === "clock" ? themeAt() : settings.theme === "auto" ? (system.matches ? "light" : "dark") : settings.theme);
  let theme = themeNow();
  document.documentElement.dataset.theme = theme;

  // The mono face, unless the single-file build already put it in the page.
  if (!document.querySelector("style[data-inline-font]")) {
    const url = new URL("fonts/geist-mono-latin.woff2", document.baseURI).href;
    const face = new FontFace("Geist Mono", `url(${url}) format("woff2")`, { weight: "600" });
    document.fonts.add(face);
    face.load().catch(() => {
      // No font file next to the page: the fallback monospace face does fine.
    });
  }

  // Start somewhere different each time it's put up.
  let shows = showsOf(settings.show);
  let at = Math.floor(Math.random() * shows.length);
  const membersOf = (pick: Pick): AnimalKey[] => (pick.startsWith("scene:") ? SCENES[pick.slice(6) as SceneKey].animals.map((a) => a.animal) : [pick as AnimalKey]);
  /** A show's animals with their knobs (each with its share in a scene). */
  const lineup = (pick: Pick) => {
    const scene = pick.startsWith("scene:") ? SCENES[pick.slice(6) as SceneKey] : null;
    return membersOf(pick).map((key, i) => ({ animal: key, share: scene?.animals[i].share, tuning: tuningOf(key, settings) }));
  };

  const engine = new AnimalEngine(canvas, {
    animals: lineup(shows[at]),
    theme,
    weather: weatherFor(settings.weather),
    cursor: settings.pointer,
    maxFps: effectiveFps(settings.fps, hostFps),
    glyphs: settings.glyphs,
    renderer: settings.renderer,
  });
  (window as unknown as { engine: AnimalEngine }).engine = engine;

  // ── sound: off by default; a browser may only let it start after a click or key ──

  const sound = new Soundscape({ volume: settings.volume, animals: membersOf(shows[at]) });
  let paused = false;
  const mayPlay = () =>
    permissiveHost ||
    (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive === true ||
    (navigator as Navigator & { getAutoplayPolicy?: (kind: string) => string }).getAutoplayPolicy?.("audiocontext") === "allowed";
  const syncSound = () => {
    const want = settings.sound && !paused;
    if (want && !sound.enabled && mayPlay()) sound.setEnabled(true);
    else if (!want && sound.enabled) sound.setEnabled(false);
  };
  const onGesture = () => {
    if (!settings.sound || paused) return;
    // Switched on before audio was allowed: off and on again resumes it, now that it may.
    if (sound.enabled) sound.setEnabled(false);
    sound.setEnabled(true);
    removeEventListener("pointerdown", onGesture);
    removeEventListener("keydown", onGesture);
  };
  addEventListener("pointerdown", onGesture);
  addEventListener("keydown", onGesture);
  canvas.addEventListener("pointerdown", (e) => sound.enabled && sound.poke(1, (e.clientX / innerWidth) * 2 - 1));

  // ── theme ──

  const applyTheme = () => {
    const t = themeNow();
    if (t === theme) return;
    theme = t;
    document.documentElement.dataset.theme = t;
    engine.setTheme(t);
  };
  // Day and night (and a system theme change), checked every minute.
  setInterval(applyTheme, 60_000);
  system.addEventListener("change", applyTheme);

  // ── the cycle ──

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let swapTimer = 0;
  /** Show the current pick: fade out, swap (new weather too, with mix), fade back in. */
  const showCurrent = (fade = true) => {
    clearTimeout(swapTimer);
    const swap = () => {
      engine.setAnimals(lineup(shows[at]));
      engine.setWeather(weatherFor(settings.weather));
      sound.setAnimals(membersOf(shows[at]));
      canvas.classList.remove("fading");
    };
    if (!fade || still.matches) return swap();
    canvas.classList.add("fading");
    swapTimer = window.setTimeout(swap, 1200);
  };
  let cycleTimer = 0;
  const restartCycle = () => {
    clearInterval(cycleTimer);
    if (settings.cycle > 0 && shows.length > 1) {
      cycleTimer = window.setInterval(() => {
        at = (at + 1) % shows.length;
        showCurrent();
      }, settings.cycle * 60_000);
    }
  };
  restartCycle();

  /** The knobs again on the animals on screen, without refilling it: each animal's defaults, the mood, the multipliers. */
  const retune = () => {
    for (const [i, a] of engine.animals.entries()) {
      const now = engine.tuningOf(a.key);
      const want: Record<string, unknown> = { ...a.defaults, ...tuningOf(a.key as AnimalKey, settings) };
      for (const [k, v] of Object.entries(want)) {
        // Detail and grid are the whole picture's, the first animal's: not each animal's own default.
        if (i > 0 && (k === "grid" || k === "detail")) continue;
        if ((typeof v === "number" || typeof v === "boolean") && now?.[k] !== v) engine.set(k, v, a.key);
      }
    }
  };

  // ── applying settings ──

  const listeners = new Set<(s: AsciiZooSettings) => void>();
  const post = (message: HostMessage) => {
    try {
      window.chrome?.webview?.postMessage(message);
    } catch {
      // The host went away: nothing to tell.
    }
  };

  const apply = (partial: Partial<AsciiZooSettings>): AsciiZooSettings => {
    const before = settings;
    const after = resolveSettings(partial, before);
    const changed = changedKeys(before, after);
    if (!changed.length) return { ...settings };
    settings = after;
    const has = (k: keyof AsciiZooSettings) => changed.includes(k);

    if (has("renderer") && settings.renderer !== builtWith) {
      // A canvas keeps the kind of drawing it started with: a fresh page, the settings in its URL.
      const query = settingsToQuery(settings);
      location.replace(location.href.split(/[?#]/)[0] + (query ? `?${query}` : ""));
    }
    if (has("show")) {
      shows = showsOf(settings.show);
      at = settings.show.startsWith("cycle:") ? Math.floor(Math.random() * shows.length) : 0;
      showCurrent(false);
    } else if (has("mood") || has("density") || has("speed") || has("size") || has("detail")) {
      retune();
    }
    if (has("show") || has("cycle")) restartCycle();
    if (has("theme")) applyTheme();
    if (has("weather") && !has("show")) engine.setWeather(weatherFor(settings.weather));
    if (has("pointer")) engine.setCursor(settings.pointer);
    if (has("glyphs")) engine.glyphs = settings.glyphs;
    if (has("fps")) engine.maxFps = effectiveFps(settings.fps, hostFps);
    if (has("volume")) sound.setVolume(settings.volume);
    if (has("sound")) syncSound();

    const snapshot = { ...settings };
    for (const fn of listeners) {
      try {
        fn({ ...snapshot });
      } catch (e) {
        console.error(e);
      }
    }
    post({ type: "asciizoo:settings", settings: snapshot });
    return snapshot;
  };

  const next = () => {
    if (shows.length < 2) return;
    at = (at + 1) % shows.length;
    showCurrent();
    restartCycle();
  };

  const api: AsciiZooApi = {
    version: 1,
    get: () => ({ ...settings }),
    apply,
    choices,
    next,
    exportPNG: () => engine.toPNG().then(blobToDataURL),
    exportText: () => engine.toText(),
    exportGIF: (seconds = 3) => engine.recordGif(Math.max(0.5, Math.min(30, Number(seconds) || 3))).then(blobToDataURL),
    stats: () => {
      const { fps, frameMs, detail } = engine.stats;
      return { fps, frameMs, detail };
    },
    onChange: (fn) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
  window.asciiZoo = api;

  // ── Wallpaper Engine ──

  window.wallpaperPropertyListener = {
    applyUserProperties(props) {
      permissiveHost = true;
      apply(fromWallpaperEngine(props));
      syncSound();
    },
    applyGeneralProperties(props) {
      permissiveHost = true;
      const fps = wallpaperEngineFps(props);
      if (fps === null) return;
      hostFps = fps;
      engine.maxFps = effectiveFps(settings.fps, hostFps);
    },
    setPaused(on) {
      paused = !!on;
      engine.paused = paused;
      syncSound();
    },
  };

  // ── a WebView2 host may also send changes as messages ──

  window.chrome?.webview?.addEventListener?.("message", (e) => {
    const data = e.data as { type?: unknown; settings?: unknown } | null;
    if (data?.type === "asciizoo:apply" && data.settings && typeof data.settings === "object") apply(data.settings as Partial<AsciiZooSettings>);
    else if (data?.type === "asciizoo:next") next();
  });

  syncSound();
  window.dispatchEvent(new Event("asciizoo:ready"));
  post({ type: "asciizoo:ready", settings: { ...settings } });
}

if (typeof document !== "undefined") start();
