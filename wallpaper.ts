/**
 * A live desktop wallpaper: the animals full screen with no UI, for wallpaper tools that show a
 * web page (Lively Wallpaper or Wallpaper Engine on Windows, Plash on macOS, KDE's web
 * wallpaper…). Built into one self-contained HTML file by `npm run build:wallpaper`.
 *
 * Everything is set in the URL (all optional):
 *   scene=pond | animal=koi   show just that (otherwise it cycles)
 *   play=scenes|animals|all   what the cycle goes through (default scenes)
 *   cycle=10                  minutes on each before moving on (0: never)
 *   theme=clock|auto|light|dark  clock (default): paper from 7am to 7pm, ink at night
 *   weather=clear|rain|snow|mix  mix: now and then rain or snow (default clear)
 *   fps=30                    frame cap, easy on battery and fans (0: uncapped)
 *   pointer=off|follow|avoid  if the wallpaper tool passes the mouse through (default off)
 *   density=1  detail=1.3  glyphs=auto|text|atlas
 */
import { ANIMAL_KEYS, AnimalEngine, SCENE_KEYS, SCENES, type AnimalKey, type CursorMode, type GlyphSetting, type SceneKey, type Theme, type WeatherKind } from "./src";
import { themeAt } from "./ui";

/** What the wallpaper shows: an animal, or "scene:" and a scene. */
type Show = AnimalKey | `scene:${SceneKey}`;

/** The options, from a URL's query (pure, for tests). */
export function wallpaperOptions(query: string) {
  const p = new URLSearchParams(query);
  const one = <T extends string>(key: string, allowed: readonly T[], fallback: T): T => {
    const v = p.get(key) as T | null;
    return v !== null && allowed.includes(v) ? v : fallback;
  };
  const num = (key: string, lo: number, hi: number, fallback: number) => {
    const raw = p.get(key);
    const v = raw === null || raw.trim() === "" ? NaN : Number(raw);
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  };
  const scene = p.get("scene");
  const animal = p.get("animal");
  const play = one("play", ["scenes", "animals", "all"] as const, "scenes");
  const shows: Show[] =
    scene && (SCENE_KEYS as string[]).includes(scene) ? [`scene:${scene as SceneKey}`]
    : animal && (ANIMAL_KEYS as string[]).includes(animal) ? [animal as AnimalKey]
    : [
        ...(play !== "animals" ? SCENE_KEYS.map((k) => `scene:${k}` as const) : []),
        ...(play !== "scenes" ? ANIMAL_KEYS : []),
      ];
  return {
    shows,
    cycleMinutes: num("cycle", 0, 24 * 60, 10),
    theme: one("theme", ["clock", "auto", "light", "dark"] as const, "clock"),
    weather: one("weather", ["clear", "rain", "snow", "mix"] as const, "clear"),
    fps: num("fps", 0, 240, 30),
    pointer: one<CursorMode>("pointer", ["off", "follow", "avoid"], "off"),
    density: num("density", 0.1, 4, NaN),
    detail: num("detail", 0.5, 2, NaN),
    glyphs: one<GlyphSetting>("glyphs", ["auto", "text", "atlas"], "auto"),
  };
}

export type WallpaperOptions = ReturnType<typeof wallpaperOptions>;

/** Weather for the next show: "mix" is clear most of the time, now and then rain or snow. */
export function weatherFor(setting: WallpaperOptions["weather"], random = Math.random): WeatherKind {
  if (setting !== "mix") return setting;
  const r = random();
  return r < 0.6 ? "clear" : r < 0.85 ? "rain" : "snow";
}

function start() {
  const o = wallpaperOptions(location.search);
  const canvas = document.querySelector("canvas")!;
  const system = matchMedia("(prefers-color-scheme: light)");
  const themeNow = (): Theme => (o.theme === "clock" ? themeAt() : o.theme === "auto" ? (system.matches ? "light" : "dark") : o.theme);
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
  let at = Math.floor(Math.random() * o.shows.length);
  const animalsOf = (show: Show) => (show.startsWith("scene:") ? SCENES[show.slice(6) as SceneKey].animals : [{ animal: show as AnimalKey }]);
  const knobs = () => ({ ...(Number.isFinite(o.density) ? { density: o.density } : {}), ...(Number.isFinite(o.detail) ? { detail: o.detail } : {}) });
  const engine = new AnimalEngine(canvas, {
    animals: animalsOf(o.shows[at]).map((a) => ({ ...a, tuning: knobs() })),
    theme,
    weather: weatherFor(o.weather),
    cursor: o.pointer,
    maxFps: o.fps,
    glyphs: o.glyphs,
  });
  (window as unknown as { engine: AnimalEngine }).engine = engine;

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  /** Fade out, switch to the next show (new weather too, with mix), fade back in. */
  const next = () => {
    if (o.shows.length < 2) return;
    at = (at + 1) % o.shows.length;
    const swap = () => {
      engine.setAnimals(animalsOf(o.shows[at]).map((a) => ({ ...a, tuning: knobs() })));
      engine.setWeather(weatherFor(o.weather));
      canvas.classList.remove("fading");
    };
    if (still.matches) return swap();
    canvas.classList.add("fading");
    setTimeout(swap, 1200);
  };
  if (o.cycleMinutes > 0 && o.shows.length > 1) setInterval(next, o.cycleMinutes * 60_000);

  // Day and night (and a system theme change), checked every minute.
  const retheme = () => {
    const t = themeNow();
    if (t === theme) return;
    theme = t;
    document.documentElement.dataset.theme = t;
    engine.setTheme(t);
  };
  setInterval(retheme, 60_000);
  system.addEventListener("change", retheme);
}

if (typeof document !== "undefined") start();
