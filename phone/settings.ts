/**
 * The phone app's settings: what it shows, how, and how it behaves. Pure, so it's tested in node;
 * phone.ts keeps them in localStorage and applies them to the engine.
 */
import { ANIMAL_KEYS, ANIMALS, presetTuning, randomTuning, SCENE_KEYS, type Animal, type AnimalKey, type CursorMode, type GlyphSetting, type SceneKey, type Tuning } from "../src";

/** A cycle through the scenes, the animals or both, or one scene or animal. */
export type Show = "cycle:scenes" | "cycle:animals" | "cycle:all" | AnimalKey | `scene:${SceneKey}`;
export type Mood = "normal" | "calm" | "swarm" | "slowmo" | "dice";
export type ThemeSetting = "clock" | "auto" | "light" | "dark";
export type WeatherSetting = "clear" | "rain" | "snow" | "mix";

export interface Settings {
  show: Show;
  /** Minutes on each before the cycle moves on. */
  cycle: number;
  theme: ThemeSetting;
  weather: WeatherSetting;
  mood: Mood;
  /** Multipliers on each animal's own density, speed and size. */
  density: number;
  speed: number;
  size: number;
  /** ASCII detail (cell size), for the whole picture. */
  detail: number;
  /** Frame cap; 0 is uncapped. */
  fps: number;
  /** What a finger on the screen does to the animals nearby. */
  touch: CursorMode;
  glyphs: GlyphSetting;
  /** What paints the picture (takes a reload to change). */
  renderer: "canvas" | "webgl";
  sound: boolean;
  volume: number;
  /** Keep the screen from dimming and locking while it's showing. */
  awake: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  show: "cycle:scenes",
  cycle: 10,
  theme: "clock",
  weather: "clear",
  mood: "normal",
  density: 1,
  speed: 1,
  size: 1,
  detail: 1.1,
  fps: 30,
  touch: "off",
  glyphs: "auto",
  renderer: "canvas",
  sound: false,
  volume: 0.5,
  awake: true,
};

export const CYCLE_CHOICES = [1, 5, 10, 30, 60];
export const FPS_CHOICES = [15, 30, 60, 0];
export const LIMITS = { density: [0.3, 3], speed: [0.3, 2.5], size: [0.5, 2], detail: [0.7, 1.8], volume: [0, 1] } as const;

const isShow = (v: unknown): v is Show =>
  v === "cycle:scenes" || v === "cycle:animals" || v === "cycle:all" ||
  (typeof v === "string" && ((ANIMAL_KEYS as string[]).includes(v) || (v.startsWith("scene:") && (SCENE_KEYS as string[]).includes(v.slice(6)))));

/** Settings from storage (JSON), every value checked; anything missing or odd takes its default. */
export function loadSettings(raw: string | null): Settings {
  let saved: Record<string, unknown> = {};
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) saved = parsed;
  } catch {
    // Unreadable: defaults.
  }
  const d = DEFAULT_SETTINGS;
  const pick = <T>(key: keyof Settings, ok: (v: unknown) => boolean): T => (ok(saved[key]) ? (saved[key] as T) : (d[key] as T));
  const among = <T>(list: readonly T[]) => (v: unknown) => list.includes(v as T);
  const within = ([lo, hi]: readonly [number, number]) => (v: unknown) => typeof v === "number" && v >= lo && v <= hi;
  const bool = (v: unknown) => typeof v === "boolean";
  return {
    show: pick("show", isShow),
    cycle: pick("cycle", among(CYCLE_CHOICES)),
    theme: pick("theme", among(["clock", "auto", "light", "dark"])),
    weather: pick("weather", among(["clear", "rain", "snow", "mix"])),
    mood: pick("mood", among(["normal", "calm", "swarm", "slowmo", "dice"])),
    density: pick("density", within(LIMITS.density)),
    speed: pick("speed", within(LIMITS.speed)),
    size: pick("size", within(LIMITS.size)),
    detail: pick("detail", within(LIMITS.detail)),
    fps: pick("fps", among(FPS_CHOICES)),
    touch: pick("touch", among(["off", "follow", "avoid"])),
    glyphs: pick("glyphs", among(["auto", "text", "atlas"])),
    renderer: pick("renderer", among(["canvas", "webgl"])),
    sound: pick("sound", bool),
    volume: pick("volume", within(LIMITS.volume)),
    awake: pick("awake", bool),
  };
}

/** What to save: only what differs from the defaults. */
export function saveSettings(s: Settings) {
  const out: Partial<Settings> = {};
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (s[key] !== DEFAULT_SETTINGS[key]) (out as Record<string, unknown>)[key] = s[key];
  }
  return JSON.stringify(out);
}

/** The shows a setting goes through, in order: one, or the cycle's list. */
export function showsFor(show: Show): (AnimalKey | `scene:${SceneKey}`)[] {
  const scenes = SCENE_KEYS.map((k) => `scene:${k}` as const);
  if (show === "cycle:scenes") return scenes;
  if (show === "cycle:animals") return [...ANIMAL_KEYS];
  if (show === "cycle:all") return [...scenes, ...ANIMAL_KEYS];
  return [show];
}

/**
 * An animal's knobs under the settings: its defaults, the mood (a preset, or for Dice a random
 * variation), then the density, speed and size multipliers and the picture's detail.
 */
export function tuningFor(animal: Animal<any>, s: Settings, random: () => number = Math.random): Partial<Tuning> {
  const mood = s.mood === "normal" ? {} : s.mood === "dice" ? randomTuning(animal, random) : presetTuning(animal, s.mood);
  const base = { ...animal.defaults, ...mood } as Tuning;
  return {
    ...mood,
    density: base.density * s.density,
    speed: base.speed * s.speed,
    size: base.size * s.size,
    detail: s.detail,
  };
}

/** The tuning for an animal by key. */
export const tuningOf = (key: AnimalKey, s: Settings, random?: () => number) => tuningFor(ANIMALS[key], s, random);
