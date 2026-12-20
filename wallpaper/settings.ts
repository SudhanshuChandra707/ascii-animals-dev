/**
 * The desktop wallpaper's settings: one model for the URL query, the runtime API
 * (window.asciiZoo, which the native app drives) and Wallpaper Engine's properties. Pure, so it's
 * tested in node; wallpaper.ts applies the settings to the engine.
 *
 * The options are the phone menu's (phone/settings.ts), with the pointer in place of touch and
 * nothing for keeping a phone's screen on.
 */
import { ANIMAL_KEYS, ANIMALS, SCENE_KEYS, SCENES, type AnimalKey, type CursorMode, type GlyphSetting, type SceneKey } from "../src";
import { CYCLE_CHOICES, FPS_CHOICES, LIMITS, showsFor, tuningFor, type Mood, type Settings as PhoneSettings, type Show, type ThemeSetting, type WeatherSetting } from "../phone/settings";

export type { Mood, Show, ThemeSetting, WeatherSetting };
export type Renderer = "canvas" | "webgl";

export interface AsciiZooSettings {
  /** A cycle through the scenes, the animals or both, or one scene or animal. */
  show: Show;
  /** Minutes on each before the cycle moves on; 0 = never. */
  cycle: number;
  theme: ThemeSetting;
  weather: WeatherSetting;
  /** normal, or one of the presets (dice: a random variation per animal). */
  mood: Mood;
  /** Multipliers on each animal's own density, speed and size. */
  density: number;
  speed: number;
  size: number;
  /** ASCII detail (cell size), for the whole picture. */
  detail: number;
  /** Frame cap; 0 = uncapped. */
  fps: number;
  /** What the mouse does to the animals nearby, if the wallpaper tool passes it through. */
  pointer: CursorMode;
  glyphs: GlyphSetting;
  /** What paints the picture; changing it reloads the page, keeping the other settings. */
  renderer: Renderer;
  sound: boolean;
  /** 0–1. */
  volume: number;
}

export type SettingKey = keyof AsciiZooSettings;

/** Today's wallpaper: the scenes every 10 minutes, day and night, clear, 30 fps, silent. */
export const DEFAULTS: AsciiZooSettings = {
  show: "cycle:scenes",
  cycle: 10,
  theme: "clock",
  weather: "clear",
  mood: "normal",
  density: 1,
  speed: 1,
  size: 1,
  detail: 1.3,
  fps: 30,
  pointer: "off",
  glyphs: "auto",
  renderer: "canvas",
  sound: false,
  volume: 0.5,
};

export const SETTING_KEYS = Object.keys(DEFAULTS) as SettingKey[];

/** The sliders' ranges (the phone menu's). */
export const RANGES: Record<"density" | "speed" | "size" | "detail" | "volume", [number, number]> = {
  density: [...LIMITS.density],
  speed: [...LIMITS.speed],
  size: [...LIMITS.size],
  detail: [...LIMITS.detail],
  volume: [...LIMITS.volume],
};
/** Cycle and fps take any value in these (the URL has always allowed that); the choices are the usual ones. */
export const MAX_CYCLE = 24 * 60;
export const MAX_FPS = 240;
export const CYCLES = [0, ...CYCLE_CHOICES];
export const FPSES = [...FPS_CHOICES];

export interface Choice {
  value: string;
  label: string;
}
export interface ShowChoice extends Choice {
  group: "cycle" | "scene" | "animal";
}

export const THEMES: Choice[] = [
  { value: "clock", label: "Day & night" },
  { value: "auto", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];
export const WEATHERS: Choice[] = [
  { value: "clear", label: "Clear" },
  { value: "rain", label: "Rain" },
  { value: "snow", label: "Snow" },
  { value: "mix", label: "Now and then" },
];
export const MOODS: Choice[] = [
  { value: "normal", label: "Normal" },
  { value: "calm", label: "Calm" },
  { value: "swarm", label: "Swarm" },
  { value: "slowmo", label: "Slow-mo" },
  { value: "dice", label: "Surprise me" },
];
export const POINTERS: Choice[] = [
  { value: "off", label: "Ignore it" },
  { value: "follow", label: "They follow" },
  { value: "avoid", label: "They shy away" },
];
export const GLYPHS: Choice[] = [
  { value: "auto", label: "Auto" },
  { value: "text", label: "Text" },
  { value: "atlas", label: "Atlas" },
];
export const RENDERERS: Choice[] = [
  { value: "canvas", label: "Canvas" },
  { value: "webgl", label: "WebGL (GPU)" },
];

/** Every show: the three cycles, then each scene, then each animal (from SCENES and ANIMALS). */
export function showChoices(): ShowChoice[] {
  return [
    { value: "cycle:scenes", label: "Cycle the scenes", group: "cycle" },
    { value: "cycle:animals", label: "Cycle the animals", group: "cycle" },
    { value: "cycle:all", label: "Cycle everything", group: "cycle" },
    ...SCENE_KEYS.map((k) => ({ value: `scene:${k}`, label: `Scene: ${SCENES[k].label}`, group: "scene" as const })),
    ...ANIMAL_KEYS.map((k) => ({ value: k, label: ANIMALS[k].label, group: "animal" as const })),
  ];
}

export interface AsciiZooChoices {
  shows: ShowChoice[];
  themes: Choice[];
  weathers: Choice[];
  moods: Choice[];
  pointers: Choice[];
  glyphs: Choice[];
  renderers: Choice[];
  cycleChoices: number[];
  fpsChoices: number[];
  limits: { density: [number, number]; speed: [number, number]; size: [number, number]; detail: [number, number]; volume: [number, number] };
  defaults: AsciiZooSettings;
}

/** What the menu of a host app offers (fresh copies, so a caller can't change ours). */
export function choices(): AsciiZooChoices {
  const copy = (list: Choice[]) => list.map((c) => ({ ...c }));
  return {
    shows: showChoices(),
    themes: copy(THEMES),
    weathers: copy(WEATHERS),
    moods: copy(MOODS),
    pointers: copy(POINTERS),
    glyphs: copy(GLYPHS),
    renderers: copy(RENDERERS),
    cycleChoices: [...CYCLES],
    fpsChoices: [...FPSES],
    limits: {
      density: [...RANGES.density],
      speed: [...RANGES.speed],
      size: [...RANGES.size],
      detail: [...RANGES.detail],
      volume: [...RANGES.volume],
    },
    defaults: { ...DEFAULTS },
  };
}

// ── validation ──

export const isShow = (v: unknown): v is Show =>
  v === "cycle:scenes" || v === "cycle:animals" || v === "cycle:all" ||
  (typeof v === "string" && ((ANIMAL_KEYS as string[]).includes(v) || (v.startsWith("scene:") && (SCENE_KEYS as string[]).includes(v.slice(6)))));

const among = (list: Choice[]) => (v: unknown) => (typeof v === "string" && list.some((c) => c.value === v) ? v : undefined);

/** A number from a number or a numeric string; undefined for anything else. */
function toNumber(v: unknown): number | undefined {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
}
const clampTo = (lo: number, hi: number, round = false) => (v: unknown) => {
  const n = toNumber(v);
  if (n === undefined) return undefined;
  const c = Math.min(hi, Math.max(lo, n));
  return round ? Math.round(c) : c;
};
/** true/false, also from "true"/"1"/"on"/"yes" (and their opposites) and 1/0. */
function toBool(v: unknown): boolean | undefined {
  if (typeof v === "boolean") return v;
  if (v === 1 || v === 0) return v === 1;
  if (typeof v !== "string") return undefined;
  const s = v.trim().toLowerCase();
  return ["1", "true", "on", "yes"].includes(s) ? true : ["0", "false", "off", "no"].includes(s) ? false : undefined;
}

/** Each setting's check: the value to use, or undefined if it can't be read (then it's left as it was). */
const CHECKS: { [K in SettingKey]: (v: unknown) => AsciiZooSettings[K] | undefined } = {
  show: (v) => (isShow(v) ? v : undefined),
  cycle: clampTo(0, MAX_CYCLE),
  theme: among(THEMES) as (v: unknown) => ThemeSetting | undefined,
  weather: among(WEATHERS) as (v: unknown) => WeatherSetting | undefined,
  mood: among(MOODS) as (v: unknown) => Mood | undefined,
  density: clampTo(...RANGES.density),
  speed: clampTo(...RANGES.speed),
  size: clampTo(...RANGES.size),
  detail: clampTo(...RANGES.detail),
  fps: clampTo(0, MAX_FPS, true),
  pointer: among(POINTERS) as (v: unknown) => CursorMode | undefined,
  glyphs: among(GLYPHS) as (v: unknown) => GlyphSetting | undefined,
  renderer: among(RENDERERS) as (v: unknown) => Renderer | undefined,
  sound: toBool,
  volume: clampTo(...RANGES.volume),
};

/**
 * Settings with a change applied: every value in `partial` checked (numbers clamped to their
 * range, numeric strings read as numbers); unknown keys and unreadable values are ignored, so the
 * base keeps them.
 */
export function resolveSettings(partial: unknown, base: AsciiZooSettings = DEFAULTS): AsciiZooSettings {
  const out = { ...base };
  if (!partial || typeof partial !== "object" || Array.isArray(partial)) return out;
  const given = partial as Record<string, unknown>;
  for (const key of SETTING_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(given, key)) continue;
    const v = CHECKS[key](given[key]);
    if (v !== undefined) (out as Record<SettingKey, unknown>)[key] = v;
  }
  return out;
}

/** The keys whose values differ between two settings. */
export function changedKeys(a: AsciiZooSettings, b: AsciiZooSettings): SettingKey[] {
  return SETTING_KEYS.filter((k) => a[k] !== b[k]);
}

// ── the URL ──

/**
 * Settings from a URL query. The old names still work: scene= and animal= (one), play= (what the
 * cycle goes through); show= wins over them. The rest are the settings' own names.
 */
export function settingsFromQuery(query: string): AsciiZooSettings {
  const p = new URLSearchParams(query);
  const given: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const v = p.get(key);
    if (v !== null) given[key] = v;
  }
  if (!isShow(given.show)) {
    delete given.show;
    const scene = p.get("scene");
    const animal = p.get("animal");
    const play = p.get("play");
    if (scene !== null && isShow(`scene:${scene}`)) given.show = `scene:${scene}`;
    else if (animal !== null && !animal.includes(":") && isShow(animal)) given.show = animal;
    else if (play === "scenes" || play === "animals" || play === "all") given.show = `cycle:${play}`;
  }
  return resolveSettings(given);
}

/** The query that gives these settings back (only what differs from the defaults). */
export function settingsToQuery(s: AsciiZooSettings): string {
  const p = new URLSearchParams();
  for (const key of changedKeys(DEFAULTS, s)) p.set(key, String(s[key]));
  return p.toString();
}

// ── what's on screen ──

export type Pick = AnimalKey | `scene:${SceneKey}`;

/** The shows a setting goes through, in order: one, or the cycle's list. */
export const showsOf = (show: Show): Pick[] => showsFor(show);

/** An animal's knobs under the settings: its defaults, the mood, the multipliers and the detail. */
export function tuningOf(key: AnimalKey, s: AsciiZooSettings, random?: () => number) {
  const phone: PhoneSettings = { ...s, touch: s.pointer, awake: false };
  return tuningFor(ANIMALS[key], phone, random);
}

/** The frame cap to use: the lower of the user's and the wallpaper tool's (0 or none: no cap). */
export function effectiveFps(user: number, host?: number | null): number {
  const caps = [user, host ?? 0].filter((f) => Number.isFinite(f) && f > 0);
  return caps.length ? Math.min(...caps) : 0;
}

// ── Wallpaper Engine ──

/** Wallpaper Engine's user properties: `{ key: { value } }`, only the changed ones after the first call. */
export type WallpaperEngineProperties = Record<string, { value?: unknown } | undefined>;

/**
 * Wallpaper Engine's user properties as a settings change. The keys are the settings' names;
 * combos arrive as strings (also the numeric ones: cycle, fps), sliders as numbers, bools as booleans.
 */
export function fromWallpaperEngine(props: WallpaperEngineProperties | null | undefined): Partial<AsciiZooSettings> {
  if (!props || typeof props !== "object") return {};
  const given: Record<string, unknown> = {};
  for (const key of SETTING_KEYS) {
    const prop = props[key];
    if (prop && typeof prop === "object" && "value" in prop) given[key] = prop.value;
  }
  // Only what it could read, so a partial update leaves the rest alone.
  const resolved = resolveSettings(given);
  const out: Partial<AsciiZooSettings> = {};
  for (const key of Object.keys(given) as SettingKey[]) {
    if (CHECKS[key](given[key]) !== undefined) (out as Record<SettingKey, unknown>)[key] = resolved[key];
  }
  return out;
}

/** Wallpaper Engine's general properties' frame limit (`fps`), or null when it didn't send one. */
export function wallpaperEngineFps(props: Record<string, unknown> | null | undefined): number | null {
  const fps = props?.fps;
  return typeof fps === "number" && Number.isFinite(fps) && fps > 0 ? fps : null;
}
