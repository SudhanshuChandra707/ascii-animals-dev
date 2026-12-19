/**
 * The phone app: the animals full screen as a living wallpaper (add it to the home screen and it
 * opens with no browser around it, works offline and keeps the screen awake). Touch and hold the
 * top-left corner for 2 seconds and a side menu opens with every option; they're remembered.
 */
import monoFont from "../public/fonts/geist-mono-latin.woff2?url";
import { AnimalEngine, ANIMAL_KEYS, ANIMALS, SCENE_KEYS, SCENES, Soundscape, type AnimalKey, type SceneKey, type Theme } from "../src";
import { themeAt, weatherFor } from "../ui";
import { Hold } from "./hold";
import {
  CYCLE_CHOICES,
  DEFAULT_SETTINGS,
  FPS_CHOICES,
  LIMITS,
  loadSettings,
  saveSettings,
  showsFor,
  tuningOf,
  type Settings,
  type Show,
} from "./settings";

const STORE = "ascii-zoo-phone:";
const read = (key: string) => {
  try {
    return localStorage.getItem(STORE + key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(STORE + key, value);
  } catch {
    // Not remembered, that's all.
  }
};

const settings: Settings = loadSettings(read("settings"));
const save = () => write("settings", saveSettings(settings));

// ── the picture ──

const canvas = document.querySelector("canvas")!;
document.fonts.add(new FontFace("Geist Mono", `url(${monoFont}) format("woff2")`, { weight: "600" }));

const systemLight = matchMedia("(prefers-color-scheme: light)");
const themeNow = (): Theme =>
  settings.theme === "clock" ? themeAt() : settings.theme === "auto" ? (systemLight.matches ? "light" : "dark") : settings.theme;
let theme = themeNow();

type Pick = AnimalKey | `scene:${SceneKey}`;
let shows = showsFor(settings.show);
let at = Math.floor(Math.random() * shows.length);
const membersOf = (pick: Pick): AnimalKey[] => (pick.startsWith("scene:") ? SCENES[pick.slice(6) as SceneKey].animals.map((a) => a.animal) : [pick as AnimalKey]);
const sceneOf = (pick: Pick) => (pick.startsWith("scene:") ? SCENES[pick.slice(6) as SceneKey] : null);
/** The current show's animals with their knobs (each with its share in a scene). */
const lineup = (pick: Pick) => {
  const scene = sceneOf(pick);
  return membersOf(pick).map((key, i) => ({ animal: key, share: scene?.animals[i].share, tuning: tuningOf(key, settings) }));
};

const engine = new AnimalEngine(canvas, {
  animals: lineup(shows[at]),
  theme,
  weather: weatherFor(settings.weather),
  cursor: settings.touch,
  maxFps: settings.fps,
  glyphs: settings.glyphs,
  renderer: settings.renderer,
});
(window as unknown as { engine: AnimalEngine }).engine = engine;

const sound = new Soundscape({ volume: settings.volume });
sound.setAnimals(membersOf(shows[at]));

function applyTheme() {
  theme = themeNow();
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", theme === "light" ? "#f6f3ec" : "#06070c");
  engine.setTheme(theme);
}
applyTheme();
setInterval(applyTheme, 60_000);
systemLight.addEventListener("change", applyTheme);

/** Show the current pick: fade out, swap, fade in (no fade with reduced motion). */
const still = matchMedia("(prefers-reduced-motion: reduce)");
function showCurrent(fade = true) {
  const swap = () => {
    engine.setAnimals(lineup(shows[at]));
    engine.setWeather(weatherFor(settings.weather));
    sound.setAnimals(membersOf(shows[at]));
    canvas.classList.remove("fading");
  };
  if (!fade || still.matches) return swap();
  canvas.classList.add("fading");
  setTimeout(swap, 1200);
}

let cycleTimer = 0;
function restartCycle() {
  clearInterval(cycleTimer);
  if (shows.length > 1) {
    cycleTimer = window.setInterval(() => {
      at = (at + 1) % shows.length;
      showCurrent();
    }, settings.cycle * 60_000);
  }
}
restartCycle();

/** Re-apply the knob settings to the animals on screen, without changing what's shown. */
function retune() {
  for (const a of engine.animals) {
    const t = tuningOf(a.key as AnimalKey, settings);
    for (const [k, v] of Object.entries(t)) if (v !== undefined) engine.set(k, v, a.key);
  }
}

// ── keeping the screen on ──

type WakeLock = { release(): Promise<void>; addEventListener(t: string, f: () => void): void };
let lock: WakeLock | null = null;
async function keepAwake() {
  const wl = (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<WakeLock> } }).wakeLock;
  if (!settings.awake || !wl || document.hidden) return;
  try {
    lock ??= await wl.request("screen");
    lock.addEventListener("release", () => (lock = null));
  } catch {
    // Not allowed right now (battery saver, not visible): try again when visible.
  }
}
function letSleep() {
  lock?.release().catch(() => {});
  lock = null;
}
document.addEventListener("visibilitychange", () => !document.hidden && keepAwake());
keepAwake();

// ── touching the scene ──

canvas.addEventListener("pointerdown", (e) => {
  // Audio may only start from a touch: if sound was left on, this is when it comes back.
  if (settings.sound && !sound.enabled) sound.setEnabled(true);
  if (sound.enabled) sound.poke(1, (e.clientX / innerWidth) * 2 - 1);
  keepAwake();
});

// ── the corner: touch and hold for 2 s to open the menu ──

const corner = document.querySelector<HTMLElement>(".corner")!;
const hold = new Hold(2000, 24);
let holdFrame = 0;
const showRing = () => {
  const p = hold.progress(performance.now());
  corner.style.setProperty("--p", p.toFixed(3));
  if (hold.tick(performance.now())) {
    navigator.vibrate?.(12);
    corner.classList.remove("holding");
    hold.reset();
    openMenu();
    return;
  }
  if (hold.state === "holding") holdFrame = requestAnimationFrame(showRing);
  else corner.classList.remove("holding");
};
corner.addEventListener("pointerdown", (e) => {
  corner.setPointerCapture(e.pointerId);
  hold.down(e.clientX, e.clientY, performance.now());
  corner.classList.add("holding");
  cancelAnimationFrame(holdFrame);
  holdFrame = requestAnimationFrame(showRing);
});
corner.addEventListener("pointermove", (e) => hold.move(e.clientX, e.clientY));
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) corner.addEventListener(type, () => hold.up());
// No long-press menu, callout or text selection from the browser.
addEventListener("contextmenu", (e) => e.preventDefault());

// Without touch (testing on a computer), M opens it too; Escape closes it.
addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !menu.hidden) closeMenu();
  else if ((e.key === "m" || e.key === "M") && menu.hidden) openMenu();
});

// First launch: say where the menu is, once.
if (!read("hinted")) {
  const hint = document.querySelector<HTMLElement>(".hint")!;
  hint.hidden = false;
  setTimeout(() => hint.classList.add("gone"), 5000);
  setTimeout(() => (hint.hidden = true), 5700);
  write("hinted", "1");
}

// ── the menu ──

const menu = document.querySelector<HTMLElement>(".menu")!;
const scrim = document.querySelector<HTMLElement>(".scrim")!;
const body = menu.querySelector<HTMLElement>(".menu-body")!;
menu.querySelector(".menu-close")!.addEventListener("click", () => closeMenu());
scrim.addEventListener("pointerdown", () => closeMenu());

function openMenu() {
  build();
  menu.hidden = false;
  scrim.hidden = false;
  menu.querySelector<HTMLElement>(".menu-close")!.focus({ preventScroll: true });
}
function closeMenu() {
  menu.hidden = true;
  scrim.hidden = true;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** A labelled row of choices; the current one is pressed. */
function chips<T extends string | number>(label: string, options: [T, string][], get: () => T, set: (v: T) => void) {
  const row = el("div", "row");
  const name = el("div", "label");
  name.append(el("span", "", label));
  const box = el("div", "chips");
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", label);
  const buttons = options.map(([value, text]) => {
    const b = el("button", "", text);
    b.type = "button";
    b.addEventListener("click", () => {
      set(value);
      save();
      for (const [i, [v]] of options.entries()) buttons[i].setAttribute("aria-pressed", String(v === get()));
    });
    b.setAttribute("aria-pressed", String(value === get()));
    box.append(b);
    return b;
  });
  row.append(name, box);
  return row;
}

/** A labelled slider showing its value. */
function slider(label: string, [min, max]: readonly [number, number], step: number, get: () => number, set: (v: number) => void, format = (v: number) => `×${v.toFixed(2)}`) {
  const row = el("div", "row");
  const name = el("label", "label");
  const out = el("output", "", format(get()));
  name.append(el("span", "", label), out);
  const input = el("input");
  input.type = "range";
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(get());
  input.setAttribute("aria-label", label);
  input.addEventListener("input", () => {
    set(Number(input.value));
    out.textContent = format(get());
  });
  input.addEventListener("change", save);
  row.append(name, input);
  return row;
}

function toggle(label: string, get: () => boolean, set: (v: boolean) => void) {
  const row = el("label", "switch");
  const box = el("input");
  box.type = "checkbox";
  box.checked = get();
  box.addEventListener("change", () => {
    set(box.checked);
    save();
  });
  row.append(el("span", "", label), box);
  return row;
}

function group(title: string, ...rows: HTMLElement[]) {
  const g = el("section", "group");
  g.append(el("h2", "", title), ...rows);
  return g;
}

/** The show changed: start the list over at the chosen one. */
function setShow(show: Show) {
  settings.show = show;
  shows = showsFor(show);
  at = show.startsWith("cycle:") ? Math.floor(Math.random() * shows.length) : 0;
  showCurrent(false);
  restartCycle();
}

function build() {
  const label = (pick: Pick) => (pick.startsWith("scene:") ? SCENES[pick.slice(6) as SceneKey].label : ANIMALS[pick as AnimalKey].label);
  body.replaceChildren(
    group(
      "Show",
      chips<Show>("Cycle", [["cycle:scenes", "Scenes"], ["cycle:animals", "Animals"], ["cycle:all", "Everything"]], () => settings.show, setShow),
      chips<Show>("Or one scene", SCENE_KEYS.map((k) => [`scene:${k}`, label(`scene:${k}`)] as [Show, string]), () => settings.show, setShow),
      chips<Show>("Or one animal", ANIMAL_KEYS.map((k) => [k, label(k)] as [Show, string]), () => settings.show, setShow),
      chips("Change every", CYCLE_CHOICES.map((m) => [m, m < 60 ? `${m} min` : "1 hour"] as [number, string]), () => settings.cycle, (m) => {
        settings.cycle = m;
        restartCycle();
      }),
    ),
    group(
      "Look",
      chips("Theme", [["clock", "Day & night"], ["auto", "System"], ["light", "Light"], ["dark", "Dark"]], () => settings.theme, (t) => {
        settings.theme = t;
        applyTheme();
      }),
      chips("Weather", [["clear", "Clear"], ["rain", "Rain"], ["snow", "Snow"], ["mix", "Now and then"]], () => settings.weather, (w) => {
        settings.weather = w;
        engine.setWeather(weatherFor(w));
      }),
      chips("Mood", [["normal", "Normal"], ["calm", "Calm"], ["swarm", "Swarm"], ["slowmo", "Slow-mo"], ["dice", "Surprise me"]], () => settings.mood, (m) => {
        settings.mood = m;
        retune();
      }),
      slider("How many", LIMITS.density, 0.05, () => settings.density, (v) => {
        settings.density = v;
        retune();
      }),
      slider("Speed", LIMITS.speed, 0.05, () => settings.speed, (v) => {
        settings.speed = v;
        retune();
      }),
      slider("Size", LIMITS.size, 0.05, () => settings.size, (v) => {
        settings.size = v;
        retune();
      }),
      slider("Detail", LIMITS.detail, 0.05, () => settings.detail, (v) => {
        settings.detail = v;
        retune();
      }, (v) => v.toFixed(2)),
    ),
    group(
      "Touch & sound",
      chips("Touching the screen", [["off", "Startles them"], ["follow", "They follow"], ["avoid", "They shy away"]], () => settings.touch, (t) => {
        settings.touch = t;
        engine.setCursor(t);
      }),
      toggle("Sound", () => settings.sound, (on) => {
        settings.sound = on;
        sound.setEnabled(on); // a tap in the menu counts as the gesture audio needs
      }),
      slider("Volume", LIMITS.volume, 0.01, () => settings.volume, (v) => {
        settings.volume = v;
        sound.setVolume(v);
      }, (v) => `${Math.round(v * 100)}%`),
    ),
    group(
      "Battery & screen",
      chips("Frames a second", FPS_CHOICES.map((f) => [f, f ? String(f) : "Max"] as [number, string]), () => settings.fps, (f) => {
        settings.fps = f;
        engine.maxFps = f;
      }),
      chips("Drawing", [["canvas", "Canvas"], ["webgl", "WebGL (GPU)"]], () => settings.renderer, (r) => {
        settings.renderer = r;
        save();
        // A canvas keeps the kind of drawing it started with: switching takes a fresh page.
        if (r !== engine.rendererKind) location.reload();
      }),
      chips("Glyphs", [["auto", "Auto"], ["text", "Text"], ["atlas", "Atlas"]], () => settings.glyphs, (g) => {
        settings.glyphs = g;
        engine.glyphs = g;
      }),
      toggle("Keep the screen on", () => settings.awake, (on) => {
        settings.awake = on;
        if (on) keepAwake();
        else letSleep();
      }),
    ),
    actions(),
    el("p", "note", "Touch and hold the top-left corner for 2 seconds to open this menu again. Add this page to your home screen to use it as a full-screen app."),
  );
}

function actions() {
  const row = el("div", "actions");
  const button = (text: string, run: () => void) => {
    const b = el("button", "", text);
    b.type = "button";
    b.addEventListener("click", run);
    row.append(b);
  };
  button("Next", () => {
    at = (at + 1) % shows.length;
    showCurrent();
    restartCycle();
  });
  if (document.fullscreenEnabled) {
    button("Full screen", () => {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else document.documentElement.requestFullscreen().catch(() => {});
    });
  }
  button("Reset all", () => {
    Object.assign(settings, DEFAULT_SETTINGS);
    save();
    applyTheme();
    engine.setCursor(settings.touch);
    engine.maxFps = settings.fps;
    engine.glyphs = settings.glyphs;
    sound.setEnabled(false);
    sound.setVolume(settings.volume);
    keepAwake();
    setShow(settings.show);
    build();
  });
  return row;
}

// ── offline: a service worker keeps the app's files, once it's served over https (or localhost) ──

if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("./sw.js").catch(() => {
    // No offline copy; it works online all the same.
  });
}
