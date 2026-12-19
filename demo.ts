import { mountTweakPanel, type Control, type ControlKit } from "./panel";
import { decodeView, encodeView, type SharedView } from "./share";
import {
  ANIMAL_KEYS,
  ANIMALS,
  AnimalEngine,
  SCENE_KEYS,
  SCENES,
  SHARED_CONTROLS,
  fitToSlider,
  knobsOf,
  PRESET_KEYS,
  PRESETS,
  presetTuning,
  randomTuning,
  Soundscape,
  type AnimalKey,
  type CursorMode,
  type GlyphSetting,
  type RendererKind,
  type PresetKey,
  type KnobSpec,
  type SceneKey,
  type Theme,
  type Tuning,
  type WeatherKind,
} from "./src";
import { mountChoices, mountComposer, mountGreeting, themeAt } from "./ui";

/**
 * Prefix for everything this app keeps in localStorage. It shares a domain with the older
 * butterflies app (Pocket Studio, /butterflies-app), which uses bare "tweaks" and "animal".
 */
const STORE = "ascii-animals:";

function read(key: string) {
  try {
    return localStorage.getItem(STORE + key);
  } catch {
    return null; // Storage unavailable: nothing is remembered.
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(STORE + key);
    else localStorage.setItem(STORE + key, value);
  } catch {
    // Not remembered across visits, that's all.
  }
}

const params = new URLSearchParams(location.search);

// ── what's on screen: one animal, or a scene of several ──

/** An animal key, or "scene:" and a scene key. */
type Pick = AnimalKey | `scene:${SceneKey}`;

const isAnimal = (key: string | null): key is AnimalKey => key !== null && key in ANIMALS;
const sceneOf = (pick: string | null): SceneKey | null => {
  const key = pick?.startsWith("scene:") ? pick.slice(6) : null;
  return key && key in SCENES ? (key as SceneKey) : null;
};
const isPick = (value: string | null): value is Pick => isAnimal(value) || sceneOf(value) !== null;
/** The animals a pick puts on screen, the first one leading. */
const animalsOf = (pick: Pick): AnimalKey[] => {
  const scene = sceneOf(pick);
  return scene ? SCENES[scene].animals.map((a) => a.animal) : [pick as AnimalKey];
};

// ?scene=pond or ?animal=koi picks what's on screen (otherwise the last pick); ?count=60 pins how many.
const sceneParam = params.get("scene");
const animalParam = params.get("animal");
const saved = read("animal");
let pick: Pick =
  sceneParam && sceneOf(`scene:${sceneParam}`) ? (`scene:${sceneParam}` as Pick)
  : isAnimal(animalParam) ? animalParam
  : isPick(saved) ? saved
  : "butterflies";
const count = Number(params.get("count")) || undefined;

// A shared link (see share.ts) carries the view's tweaks, weather and pointer as well. They're
// shown for this visit; nothing is saved over your own until you change something.
const defaultsOf = (key: string) => (isAnimal(key) ? ANIMALS[key].defaults : undefined);
const shared = decodeView(location.search, defaultsOf);

// ── settings that aren't an animal's knobs ──

interface Prefs {
  cursor: CursorMode;
  cursorStrength: number;
  weather: WeatherKind;
  autoQuality: boolean;
  /** Cap the frame rate at 30: always, only on a low battery that isn't charging, or never. */
  batterySaver: BatterySaver;
  volume: number;
  /** Glyphs drawn as text, from an atlas, or whichever suits the device. */
  glyphs: GlyphSetting;
  /** What paints the cells: the 2D canvas or WebGL (takes a reload to change). */
  renderer: RendererKind;
}
const GLYPH_SETTINGS: GlyphSetting[] = ["auto", "text", "atlas"];

type BatterySaver = "off" | "low" | "on";
const SAVERS: BatterySaver[] = ["off", "low", "on"];
/** The frame rate the battery saver caps it at. */
const SAVER_FPS = 30;

const PREF_DEFAULTS: Prefs = { cursor: "off", cursorStrength: 1, weather: "clear", autoQuality: false, batterySaver: "off", volume: 0.6, glyphs: "auto", renderer: "canvas" };
const CURSOR_MODES: CursorMode[] = ["off", "follow", "avoid"];
const WEATHERS: WeatherKind[] = ["clear", "rain", "snow"];

function loadPrefs(): Prefs {
  let raw: Partial<Prefs> = {};
  try {
    raw = JSON.parse(read("prefs") ?? "{}");
  } catch {
    // Unreadable: start from the defaults.
  }
  const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === "number" && v >= lo && v <= hi ? v : d);
  return {
    cursor: CURSOR_MODES.includes(raw.cursor as CursorMode) ? (raw.cursor as CursorMode) : PREF_DEFAULTS.cursor,
    cursorStrength: num(raw.cursorStrength, 0, 2, PREF_DEFAULTS.cursorStrength),
    weather: WEATHERS.includes(raw.weather as WeatherKind) ? (raw.weather as WeatherKind) : PREF_DEFAULTS.weather,
    autoQuality: typeof raw.autoQuality === "boolean" ? raw.autoQuality : PREF_DEFAULTS.autoQuality,
    batterySaver: SAVERS.includes(raw.batterySaver as BatterySaver) ? (raw.batterySaver as BatterySaver) : PREF_DEFAULTS.batterySaver,
    volume: num(raw.volume, 0, 1, PREF_DEFAULTS.volume),
    glyphs: GLYPH_SETTINGS.includes(raw.glyphs as GlyphSetting) ? (raw.glyphs as GlyphSetting) : PREF_DEFAULTS.glyphs,
    renderer: raw.renderer === "webgl" ? "webgl" : "canvas",
  };
}

const prefs = loadPrefs();
if (shared?.cursor) prefs.cursor = shared.cursor;
if (shared?.cursorStrength !== undefined) prefs.cursorStrength = shared.cursorStrength;
const savePrefs = () => {
  const out: Partial<Prefs> = {};
  for (const key of Object.keys(PREF_DEFAULTS) as (keyof Prefs)[]) {
    if (prefs[key] !== PREF_DEFAULTS[key]) (out as Record<string, unknown>)[key] = prefs[key];
  }
  write("prefs", Object.keys(out).length ? JSON.stringify(out) : null);
};

// ?weather=rain previews weather for this visit only.
const weatherParam = params.get("weather");
const weather = WEATHERS.includes(weatherParam as WeatherKind) ? (weatherParam as WeatherKind) : prefs.weather;

// ── theme: follows the system until the switch is used; ?theme= previews one without saving ──

/** A theme, or "clock": paper by day and ink at night. */
type ThemeChoice = Theme | "clock";

const systemLight = matchMedia("(prefers-color-scheme: light)");
const asTheme = (v: string | null): Theme | null => (v === "light" || v === "dark" ? v : null);
const asChoice = (v: string | null): ThemeChoice | null => (v === "clock" ? v : asTheme(v));
const themeParam = asTheme(params.get("theme"));
/** The theme picked with the switch or in Tweaks; null follows the system. */
let themeChoice: ThemeChoice | null = themeParam ?? asChoice(read("theme"));
const currentTheme = (): Theme =>
  themeChoice === "clock" ? themeAt() : themeChoice ?? (systemLight.matches ? "light" : "dark");

/** theme-color for the browser's own chrome: the canvas's paper or ink. */
const THEME_COLORS: Record<Theme, string> = { light: "#f6f3ec", dark: "#06070c" };

// ── the engine ──

const canvas = document.querySelector("canvas")!;
let engineTheme = currentTheme();
const scene = sceneOf(pick);
const engine = new AnimalEngine(canvas, {
  animal: scene ? undefined : (pick as AnimalKey),
  animals: scene ? SCENES[scene].animals : undefined,
  count,
  theme: engineTheme,
  cursor: prefs.cursor,
  cursorStrength: prefs.cursorStrength,
  weather,
  autoQuality: prefs.autoQuality,
  // ?renderer=webgl (or canvas) tries one for this visit.
  renderer: params.get("renderer") === "webgl" || params.get("renderer") === "canvas" ? (params.get("renderer") as RendererKind) : prefs.renderer,
  // ?glyphs=atlas (or text) tries one for this visit.
  glyphs: GLYPH_SETTINGS.includes(params.get("glyphs") as GlyphSetting) ? (params.get("glyphs") as GlyphSetting) : prefs.glyphs,
});
// For poking at it from the console.
(window as unknown as { engine: AnimalEngine }).engine = engine;

const sound = new Soundscape({ volume: prefs.volume });
sound.setAnimals(animalsOf(pick));

// ── tweak panel: the scene's settings, then one animal's knobs (Movement, its own, Look) ──

/** Each animal's tweaks are saved under their own key, alone or in a scene. */
const storageKey = (key: AnimalKey) => `${STORE}tweaks:${key}`;
/** Detail and grid belong to the whole picture: in a scene only the leading animal has them. */
const PICTURE_KNOBS = new Set(["detail", "grid"]);

/** Which of the scene's animals the panel is tweaking. */
let tweaking: AnimalKey = animalsOf(pick)[0];

/** The panel's view of one animal on screen. */
function tunable(key: AnimalKey) {
  return {
    get tuning() {
      return engine.tuningOf(key)!;
    },
    set: (k: string, v: number | boolean) => void engine.set(k, v, key),
  };
}

/** Put an animal's saved tweaks on it (the panel does this for the one it shows). */
function applySaved(key: AnimalKey, lead: boolean) {
  let saved: { tuning?: Partial<Tuning> } = {};
  try {
    saved = JSON.parse(localStorage.getItem(storageKey(key)) ?? "{}");
  } catch {
    return;
  }
  const defaults = ANIMALS[key].defaults;
  for (const [k, v] of Object.entries(saved.tuning ?? {})) {
    if (k in defaults && (lead || !PICTURE_KNOBS.has(k)) && v !== undefined) engine.set(k, v, key);
  }
}

/** Save an animal's knobs as the panel would (keeping its saved glass settings). */
function persist(key: AnimalKey) {
  if (key === tweaking) return tweaks.sync();
  const defaults = ANIMALS[key].defaults;
  const tuning = engine.tuningOf(key)!;
  let saved: Record<string, unknown> = {};
  try {
    saved = JSON.parse(localStorage.getItem(storageKey(key)) ?? "{}");
  } catch {
    // Unreadable: start afresh.
  }
  const changed: Record<string, number | boolean> = {};
  for (const k of Object.keys(defaults)) if (tuning[k] !== defaults[k]) changed[k] = tuning[k];
  try {
    localStorage.setItem(storageKey(key), JSON.stringify({ ...saved, tuning: changed }));
  } catch {
    // Storage unavailable: it lasts for this visit.
  }
}

/** Put every animal on screen back to its defaults (but the picture's detail and grid). */
function resetKnobs(key: AnimalKey) {
  const defaults = ANIMALS[key].defaults;
  const tuning = engine.tuningOf(key)!;
  for (const k of Object.keys(defaults)) {
    if (!PICTURE_KNOBS.has(k) && tuning[k] !== defaults[k]) engine.set(k, defaults[k], key);
  }
}

/** A preset (or a random variation) for every animal on screen, from its defaults; saved. */
function applyPreset(preset: PresetKey | "random") {
  for (const key of animalsOf(pick)) {
    const animal = ANIMALS[key];
    resetKnobs(key);
    const values = preset === "random" ? randomTuning(animal) : presetTuning(animal, preset);
    for (const [k, v] of Object.entries(values)) if (v !== undefined) engine.set(k, v, key);
  }
  for (const key of animalsOf(pick)) if (key !== tweaking) persist(key);
  persist(tweaking);
}

/** Show a shared link's tweaks: each animal from its defaults, then the link's values (in range). */
function applyShared(view: SharedView) {
  animalsOf(pick).forEach((key, i) => {
    const own = view.tweaks[key];
    if (!own) return;
    resetKnobs(key);
    const knobs = knobsOf(ANIMALS[key]);
    for (const [k, v] of Object.entries(own)) {
      if (i > 0 && PICTURE_KNOBS.has(k)) continue;
      const spec = knobs.get(k);
      if (!spec) continue;
      if (typeof v === "number" && !("toggle" in spec)) engine.set(k, fitToSlider(v, spec), key);
      else if (typeof v === "boolean" && "toggle" in spec) engine.set(k, v, key);
    }
  });
  tweaks.refresh();
}

/** This view as a link: what's on screen, its tweaks, weather and pointer. */
function shareLink() {
  const animals = animalsOf(pick);
  const view: SharedView = {
    pick,
    tweaks: {},
    weather: engine.weatherKind,
    cursor: engine.cursor.mode,
    cursorStrength: engine.cursor.strength,
  };
  animals.forEach((key, i) => {
    const tuning = { ...engine.tuningOf(key)! };
    if (i > 0) for (const k of PICTURE_KNOBS) delete tuning[k];
    view.tweaks[key] = tuning;
  });
  return `${location.origin}${location.pathname}?${encodeView(view, defaultsOf)}`;
}

/** Show `text` on a button for a moment. */
function flash(button: HTMLButtonElement, text: string) {
  const label = button.dataset.label ?? (button.dataset.label = button.textContent ?? "");
  button.textContent = text;
  setTimeout(() => (button.textContent = label), 1400);
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Things the panel subscribed to, dropped when it's remounted. */
let unsubscribe: (() => void)[] = [];

function sceneControls(): [string, Control[]][] {
  const animals = animalsOf(pick);
  const fileName = () => `ascii-${sceneOf(pick) ?? pick}`;
  const scene: Control[] = [
    {
      kind: "actions",
      label: "Presets",
      hint: "Start every animal on screen from a preset: Calm (fewer, slower, gentler), Swarm (many more, packed closer), Slow-mo (a third of the speed, wings and all), or a random variation (Dice). Detail and grid stay as they are.",
      actions: [
        ...PRESET_KEYS.map((key) => ({ label: PRESETS[key].label, run: () => applyPreset(key) })),
        { label: "Dice", run: () => applyPreset("random") },
      ],
    },
  ];
  if (animals.length > 1) {
    scene.push({
      kind: "select",
      label: "Tweaking",
      hint: "Which of the scene's animals the knobs below change.",
      options: animals.map((key) => ({ value: key, label: ANIMALS[key].label })),
      get: () => tweaking,
      set: (v) => {
        tweaking = v as AnimalKey;
        // Remount after this click has finished with the old panel.
        queueMicrotask(remount);
      },
    });
  }
  scene.push(
    {
      kind: "select",
      label: "Pointer",
      hint: "Animals near the pointer drift toward it (Follow), shy away from it (Avoid) or ignore it.",
      options: [{ value: "off", label: "Off" }, { value: "follow", label: "Follow" }, { value: "avoid", label: "Avoid" }],
      get: () => prefs.cursor,
      set: (v) => {
        prefs.cursor = v as CursorMode;
        engine.setCursor(prefs.cursor, prefs.cursorStrength);
        savePrefs();
      },
    },
    {
      kind: "range",
      label: "Pointer strength",
      hint: "How hard the pointer pulls or pushes.",
      min: 0.1, max: 2, step: 0.05, def: PREF_DEFAULTS.cursorStrength,
      get: () => prefs.cursorStrength,
      set: (v) => {
        prefs.cursorStrength = v;
        engine.setCursor(prefs.cursor, v);
        savePrefs();
      },
      disabled: () => prefs.cursor === "off",
    },
    {
      kind: "select",
      label: "Weather",
      hint: "Rain or snow falling under the animals; rain splashes where it lands.",
      options: [{ value: "clear", label: "Clear" }, { value: "rain", label: "Rain" }, { value: "snow", label: "Snow" }],
      get: () => engine.weatherKind,
      set: (v) => {
        prefs.weather = v as WeatherKind;
        engine.setWeather(prefs.weather);
        savePrefs();
      },
    },
    {
      kind: "select",
      label: "Theme",
      hint: "Paper or ink. Auto follows your system's light or dark setting; Clock is paper by day and ink at night (7pm to 7am).",
      options: [
        { value: "auto", label: "Auto" },
        { value: "clock", label: "Clock" },
        { value: "light", label: "Light" },
        { value: "dark", label: "Dark" },
      ],
      get: () => themeChoice ?? "auto",
      set: (v) => setTheme(asChoice(v)),
    },
    {
      kind: "actions",
      label: "Share",
      hint: "Copy a link to this view: the animal or scene, its tweaks, weather and pointer. Whoever opens it sees it as you do, without it replacing their own saved tweaks.",
      actions: [
        {
          label: "Copy link",
          run: (button) => {
            const url = shareLink();
            navigator.clipboard.writeText(url).then(
              () => flash(button, "Copied"),
              () => {
                console.log(url);
                flash(button, "In console");
              },
            );
          },
        },
      ],
    },
    {
      kind: "range",
      label: "Volume",
      hint: "How loud the sound is, once it's on (the speaker button, top left).",
      min: 0, max: 1, step: 0.01, def: PREF_DEFAULTS.volume,
      get: () => prefs.volume,
      set: (v) => {
        prefs.volume = v;
        sound.setVolume(v);
        savePrefs();
      },
    },
  );
  const performance: Control[] = [
    {
      kind: "select",
      label: "Battery saver",
      hint: `Draw at most ${SAVER_FPS} frames a second: the animals move just as fast, a little less smoothly, for less power. Low battery turns it on only while the battery is low and not charging (where the browser says so).`,
      options: [{ value: "off", label: "Off" }, { value: "low", label: "Low batt." }, { value: "on", label: "On" }],
      get: () => prefs.batterySaver,
      set: (v) => {
        prefs.batterySaver = v as BatterySaver;
        applySaver();
        savePrefs();
      },
    },
    {
      kind: "select",
      label: "Renderer",
      hint: "What paints the picture: the 2D canvas, or WebGL (the GPU, in one go: far less work for the page itself; how fast it is overall depends on the graphics chip). Changing it reloads the page.",
      options: [{ value: "canvas", label: "Canvas" }, { value: "webgl", label: "WebGL" }],
      get: () => engine.rendererKind,
      set: (v) => {
        prefs.renderer = v as RendererKind;
        savePrefs();
        if (v !== engine.rendererKind) location.reload();
      },
    },
    {
      kind: "select",
      label: "Glyphs",
      hint: "How the characters are drawn. Text draws each one (sharpest). Atlas stamps pre-drawn ones, much faster on phones and tablets, with slightly softer edges. Auto uses the atlas on phones and tablets and text on computers.",
      options: [{ value: "auto", label: "Auto" }, { value: "text", label: "Text" }, { value: "atlas", label: "Atlas" }],
      get: () => engine.glyphs,
      set: (v) => {
        engine.glyphs = v as GlyphSetting;
        prefs.glyphs = engine.glyphs;
        savePrefs();
      },
    },
    {
      kind: "toggle",
      label: "Auto quality",
      hint: "When the frame rate stays low, use bigger cells and then fewer animals; give them back when there's room. Changing Density or ASCII detail yourself takes that knob back.",
      def: PREF_DEFAULTS.autoQuality,
      get: () => engine.autoQuality,
      set: (v) => {
        engine.autoQuality = v;
        prefs.autoQuality = v;
        savePrefs();
      },
    },
    {
      kind: "readout",
      label: "Frame rate",
      hint: "Frames per second, time spent per frame, and the ASCII detail in effect.",
      mount: (out) => {
        // Reduced motion draws stills, so there's no frame rate to show.
        out.textContent = matchMedia("(prefers-reduced-motion: reduce)").matches ? "stills (reduced motion)" : "–";
        unsubscribe.push(
          engine.on("stats", (s) => {
            const cut = s.density < 1 ? ` · ×${s.density.toFixed(1)}` : "";
            const atlas = engine.rendererKind === "webgl" ? " · webgl" : engine.glyphMode === "atlas" ? " · atlas" : "";
            out.textContent = `${Math.round(s.fps)} fps · ${s.frameMs.toFixed(1)} ms · ${s.detail.toFixed(2)}${cut}${atlas}`;
          }),
        );
      },
    },
    {
      kind: "actions",
      label: "Export",
      hint: "Save the current frame as a picture or as text, or record three seconds as a looping GIF or five seconds of video (WebM).",
      actions: [
        { label: "PNG", run: () => void engine.toPNG().then((b) => download(b, `${fileName()}.png`)) },
        { label: "Text", run: () => download(new Blob([engine.toText() + "\n"], { type: "text/plain" }), `${fileName()}.txt`) },
        {
          label: "GIF",
          run: (button) => {
            button.disabled = true;
            button.textContent = "Recording…";
            engine
              .recordGif(3)
              .then((b) => download(b, `${fileName()}.gif`))
              .catch((e) => console.warn(e))
              .finally(() => {
                button.disabled = false;
                button.textContent = "GIF";
              });
          },
        },
        {
          label: "Video",
          disabled: !AnimalEngine.canRecord,
          run: (button) => {
            button.disabled = true;
            button.textContent = "Recording…";
            engine
              .record(5)
              .then((b) => download(b, `${fileName()}.webm`))
              .catch((e) => console.warn(e))
              .finally(() => {
                button.disabled = false;
                button.textContent = "Video";
              });
          },
        },
      ],
    },
  ];
  return [
    [animals.length > 1 ? SCENES[sceneOf(pick)!].label : "Scene", scene],
    ["Performance", performance],
  ];
}

function controlsFor(key: AnimalKey, lead: boolean) {
  const a = ANIMALS[key];
  const hidden = new Set<string>(a.hide ?? []);
  if (!lead) for (const k of PICTURE_KNOBS) hidden.add(k);
  return (kit: ControlKit<Tuning>): [string, Control[]][] => {
    const build = (spec: KnobSpec): Control => {
      if ("toggle" in spec) return kit.toggle(spec.key, spec.label, spec.hint);
      const knob = kit.knob(spec.key, spec.label, spec.min, spec.max, spec.step, spec.hint);
      const when = spec.disabledWhen;
      return when ? { ...knob, disabled: () => Boolean(engine.tuningOf(key)?.[when]) } : knob;
    };
    const keep = (specs: KnobSpec[]) => specs.filter((s) => !hidden.has(s.key)).map(build);
    const groups = sceneControls();
    return [
      groups[0],
      ["Movement", keep(SHARED_CONTROLS.movement)],
      ...a.controls.map(([title, specs]): [string, Control[]] => [title, specs.map(build)]),
      ["Look", keep(SHARED_CONTROLS.look)],
      groups[1],
    ];
  };
}

const mountTweaks = () => {
  const lead = animalsOf(pick)[0] === tweaking;
  return mountTweakPanel(tunable(tweaking), ANIMALS[tweaking].defaults, controlsFor(tweaking, lead), {
    storageKey: storageKey(tweaking),
  });
};

for (const [i, key] of animalsOf(pick).entries()) if (key !== tweaking) applySaved(key, i === 0);
let tweaks = mountTweaks();
if (shared && Object.keys(shared.tweaks).length) applyShared(shared);

function remount() {
  for (const stop of unsubscribe) stop();
  unsubscribe = [];
  tweaks.destroy();
  tweaks = mountTweaks();
}

// Open in two tabs? When the other one saves (or resets) tweaks for the animal being tweaked, take
// them on here, so this tab never writes its stale settings back over the newer ones. The panel
// applies whatever is saved when it mounts, so start from the defaults and mount it again.
window.addEventListener("storage", (e) => {
  if (e.key === STORE + "theme") {
    if (!themeParam) setTheme(asChoice(e.newValue), false);
    return;
  }
  if (e.key !== storageKey(tweaking)) return;
  const defaults = ANIMALS[tweaking].defaults;
  const tuning = engine.tuningOf(tweaking)!;
  for (const key of Object.keys(defaults)) {
    if (tuning[key] !== defaults[key]) engine.set(key, defaults[key], tweaking);
  }
  remount();
});

// ── animal choices: every animal in the top bar, each with a dot of its own colour, then the scenes ──

const swatch = (key: AnimalKey) => `rgb(${ANIMALS[key].swatch.join(",")})`;

mountChoices(
  document.querySelector<HTMLElement>(".choices")!,
  [
    ...ANIMAL_KEYS.map((key) => ({ value: key, label: ANIMALS[key].label, swatch: swatch(key) })),
    ...SCENE_KEYS.map((key, i) => ({
      value: `scene:${key}`,
      label: SCENES[key].label,
      swatches: SCENES[key].animals.map((a) => swatch(a.animal)),
      group: i === 0 ? "Scenes" : undefined,
    })),
  ],
  pick,
  (value) => {
    if (!isPick(value)) return;
    pick = value;
    const scene = sceneOf(pick);
    if (scene) engine.setAnimals(SCENES[scene].animals);
    else engine.setAnimal(pick as AnimalKey);
    const animals = animalsOf(pick);
    tweaking = animals[0];
    for (const [i, key] of animals.entries()) if (i > 0) applySaved(key, false);
    remount();
    sound.setAnimals(animals);
    write("animal", pick);
  },
);

// ── quick switches, top left: theme and sound ──

const themeButton = document.querySelector<HTMLButtonElement>(".quick .theme")!;
const soundButton = document.querySelector<HTMLButtonElement>(".quick .sound")!;

/** Pick a theme (null: follow the system); remembered unless it came from ?theme=. */
function setTheme(choice: ThemeChoice | null, remember = true) {
  themeChoice = choice;
  if (remember && !themeParam) write("theme", choice);
  applyTheme();
  tweaks.sync();
}

function applyTheme() {
  const theme = currentTheme();
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
  // (Only on a change: each call redraws the still under reduced motion.)
  if (theme !== engineTheme) engine.setTheme((engineTheme = theme));
  const other = theme === "light" ? "dark" : "light";
  themeButton.setAttribute("aria-label", `Switch to the ${other} theme`);
  themeButton.title = `Switch to the ${other} theme`;
}

systemLight.addEventListener("change", () => themeChoice === null && applyTheme());
// The Clock theme turns at 7am and 7pm; checking each minute is plenty.
setInterval(() => themeChoice === "clock" && applyTheme(), 60_000);
themeButton.addEventListener("click", () => setTheme(currentTheme() === "light" ? "dark" : "light"));
applyTheme();

// ── battery saver: a frame cap, always or only on a low battery ──

/** Low and not charging, as far as the browser tells (Chromium has navigator.getBattery). */
let batteryLow = false;

function applySaver() {
  const on = prefs.batterySaver === "on" || (prefs.batterySaver === "low" && batteryLow);
  engine.maxFps = on ? SAVER_FPS : 0;
}

interface BatteryManager extends EventTarget {
  charging: boolean;
  level: number;
}
const getBattery = (navigator as Navigator & { getBattery?: () => Promise<BatteryManager> }).getBattery;
getBattery?.call(navigator).then(
  (battery) => {
    const check = () => {
      batteryLow = !battery.charging && battery.level <= 0.2;
      applySaver();
    };
    battery.addEventListener("chargingchange", check);
    battery.addEventListener("levelchange", check);
    check();
  },
  () => {
    // No battery to ask about: Low battery never turns it on.
  },
);
applySaver();

// No Web Audio: no sound button.
if (!sound.supported) soundButton.hidden = true;
function showSound() {
  soundButton.setAttribute("aria-pressed", String(sound.enabled));
  soundButton.title = sound.enabled ? "Sound off" : "Sound on";
}
soundButton.addEventListener("click", () => {
  // Starting audio needs a click like this one.
  sound.setEnabled(!sound.enabled);
  showSound();
});
showSound();

// A click on the scene startles the animals; with sound on, it makes a soft sound there too.
canvas.addEventListener("pointerdown", (e) => {
  if (sound.enabled) sound.poke(1, (e.clientX / window.innerWidth) * 2 - 1);
});

mountComposer();
mountGreeting();
