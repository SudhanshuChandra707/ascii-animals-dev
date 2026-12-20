/**
 * The Wallpaper Engine project (project.json) for the wallpaper: a web wallpaper whose user
 * properties are every setting, made from the settings model (and so from SCENES and ANIMALS),
 * never by hand. scripts/wallpaper-engine.mjs writes it next to index.html and the preview.
 */
import { CYCLES, DEFAULTS, FPSES, GLYPHS, MOODS, POINTERS, RANGES, RENDERERS, showChoices, THEMES, WEATHERS, type Choice, type SettingKey } from "./settings";

interface Base {
  order: number;
  text: string;
  condition?: string;
}
export type WallpaperEngineProperty =
  | (Base & { type: "combo"; value: string; options: { label: string; value: string }[] })
  | (Base & { type: "slider"; value: number; min: number; max: number; step: number; precision: number; fraction: boolean; editable: boolean })
  | (Base & { type: "bool"; value: boolean })
  | (Base & { type: "color"; value: string });

const combo = (order: number, text: string, value: string, options: Choice[]): WallpaperEngineProperty => ({
  order,
  text,
  type: "combo",
  value,
  options: options.map(({ label, value }) => ({ label, value })),
});

const slider = (order: number, text: string, value: number, [min, max]: [number, number], step: number, precision: number): WallpaperEngineProperty => ({
  order,
  text,
  type: "slider",
  value,
  min,
  max,
  step,
  precision,
  fraction: precision > 0,
  editable: true,
});

const minutes = (m: number) => (m === 0 ? "Never (stay)" : m === 60 ? "1 hour" : m === 1 ? "1 minute" : `${m} minutes`);
const frames = (f: number) => (f === 0 ? "Uncapped" : `${f} fps`);

/**
 * Every setting as a Wallpaper Engine user property, keyed by the setting's name, in groups by
 * order: what's shown (100s), the look (200s), the mouse and sound (300s), performance (400s).
 * (schemecolor is Wallpaper Engine's own: the colour its UI uses for the wallpaper.)
 */
export function wallpaperEngineProperties(): Record<SettingKey | "schemecolor", WallpaperEngineProperty> {
  const d = DEFAULTS;
  return {
    schemecolor: { order: 0, text: "ui_browse_properties_scheme_color", type: "color", value: "0.02353 0.02745 0.04706" },
    // What's shown
    show: combo(100, "Show", d.show, showChoices()),
    cycle: combo(101, "Change every", String(d.cycle), CYCLES.map((m) => ({ value: String(m), label: minutes(m) }))),
    // The look
    theme: combo(200, "Theme", d.theme, THEMES),
    weather: combo(201, "Weather", d.weather, WEATHERS),
    mood: combo(202, "Mood", d.mood, MOODS),
    density: slider(203, "How many", d.density, RANGES.density, 0.05, 2),
    speed: slider(204, "Speed", d.speed, RANGES.speed, 0.05, 2),
    size: slider(205, "Size", d.size, RANGES.size, 0.05, 2),
    detail: slider(206, "ASCII detail", d.detail, RANGES.detail, 0.05, 2),
    // The mouse and sound
    pointer: combo(300, "Mouse", d.pointer, POINTERS),
    sound: { order: 301, text: "Sound", type: "bool", value: d.sound },
    volume: { ...slider(302, "Volume", d.volume, RANGES.volume, 0.01, 2), condition: "sound.value == true" },
    // Performance
    fps: combo(400, "Frames a second", String(d.fps), FPSES.map((f) => ({ value: String(f), label: frames(f) }))),
    glyphs: combo(401, "Glyphs", d.glyphs, GLYPHS),
    renderer: combo(402, "Drawing", d.renderer, RENDERERS),
  };
}

export interface WallpaperEngineProject {
  file: string;
  preview: string;
  title: string;
  description: string;
  type: "web";
  tags: string[];
  contentrating: string;
  general: { supportsaudioprocessing: boolean; properties: Record<string, WallpaperEngineProperty> };
}

/** project.json for the Wallpaper Engine folder (index.html and the preview sit beside it). */
export function wallpaperEngineProject(preview = "preview.jpg"): WallpaperEngineProject {
  return {
    file: "index.html",
    preview,
    title: "ascii zoo",
    description:
      "Animals drawn as ASCII, living on your desktop: koi and frogs in a pond, fireflies and bats at night, " +
      "cranes and starlings, jellyfish and whales, crabs and penguins, butterflies and snails. Cycles through the " +
      "scenes, on paper by day and ink at night, with rain or snow now and then if you like. Every option is in " +
      "the properties: one scene or animal, mood, how many, speed, size, ASCII detail, the mouse, sound, frame rate.",
    type: "web",
    tags: ["Animal", "Nature", "Relaxing", "Retro"],
    contentrating: "Everyone",
    general: { supportsaudioprocessing: false, properties: wallpaperEngineProperties() },
  };
}
