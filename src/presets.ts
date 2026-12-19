/**
 * Tweak presets and Randomise: quick ways to try an animal out without touching every slider.
 *
 * Animals start from very different defaults (frogs come at density 1.3, koi swim at speed 1.6),
 * so a preset isn't a set of fixed values: it says how to change each knob RELATIVE to the
 * animal's own default (scale it, then add to it). presetTuning() turns that into absolute values
 * for one animal, held to each knob's slider range and step, so whatever it returns can go
 * straight into `engine.set()` or the tweak panel.
 *
 * Detail, grid and hue are never touched by a preset: they are about the screen and your taste,
 * not the animal's mood.
 */
import type { Animal, KnobSpec, Tuning } from "./flock";
import { SHARED_CONTROLS } from "./flock";

/** A slider's spec (a KnobSpec without the toggle variant). */
export type SliderSpec = Extract<KnobSpec, { min: number }>;

export interface Preset {
  /** Name on its button. */
  label: string;
  /** What it does, for a tooltip. */
  hint: string;
  /**
   * Multiplies the animal's default: knob key → factor. A key may be qualified with the animal
   * ("minnows.dart") to apply to that animal only; a qualified entry wins over a bare one. Knobs the
   * animal doesn't have (or hides) are skipped, so one table covers every animal.
   */
  scale: Record<string, number>;
  /** Added after scaling (for knobs whose default is often 0, like spread), same keys as scale. */
  add?: Record<string, number>;
}

/**
 * Knobs that are clearly a rate (how fast or how often something repeats) and are NOT already
 * tied to the speed knob in the animal's code. Slow-mo slows these too, or wings would still beat
 * at full speed while the animal crawls. Left out on purpose: frogs' hop and crabs' legSpeed
 * (already × speed in their update), dragonflies' dart (a speed on top of their cruise, which the
 * speed knob already slows).
 */
const SLOWMO_RATES: Record<string, number> = {
  flapRate: 0.35, // butterflies, bats
  wingbeat: 0.35, // cranes, dragonflies
  pulseRate: 0.35, // jellyfish
  blinkRate: 0.4, // fireflies
  stepRate: 0.4, // penguins (their step only follows speed within limits)
  waveSpeed: 0.35, // starlings' panic wave
  tailBeat: 0.5, // koi, minnows: also sets how wide the tail swings, so not as far down
  pace: 0.55, // snails: their stride already follows √speed, so 0.55 × √0.3 ≈ 0.3
  "minnows.dart": 0.4, // how often a minnow darts off
  // Durations in seconds of real time stretch out instead.
  hover: 2.5, // dragonflies hang in place for longer
  burst: 2.5, // crabs' scuttles…
  rest: 2.5, // …and the pauses between them
};

/** Fidgety knobs that calm turns down along with sway and spread. */
const CALM_FIDGETS: Record<string, number> = {
  flutter: 0.6,
  jinking: 0.6,
  swoop: 0.6,
  wander: 0.65,
  meander: 0.7,
  "minnows.dart": 0.5,
};

export const PRESETS = {
  calm: {
    label: "Calm",
    hint: "Fewer and slower, swaying gently, with trails that linger.",
    scale: { density: 0.6, speed: 0.7, sway: 0.6, spread: 0.6, sparkle: 0.7, trailFade: 0.6, ...CALM_FIDGETS },
  },
  swarm: {
    label: "Swarm",
    hint: "Many more of them, a little faster, packed closer and spread wider.",
    scale: { density: 2.2, speed: 1.15, separation: 0.6, spread: 1.4 },
    // Many animals cross at spread 0; a swarm still fans out.
    add: { spread: 0.06 },
  },
  slowmo: {
    label: "Slow-mo",
    hint: "Everything at about a third of the speed: travel, wings, tails, pulses and blinks.",
    // Trails fade slower too, so a slower animal still leaves as long a trail.
    scale: { speed: 0.3, trailFade: 0.4, ...SLOWMO_RATES },
  },
} satisfies Record<string, Preset>;

export type PresetKey = keyof typeof PRESETS;

export const PRESET_KEYS = Object.keys(PRESETS) as PresetKey[];

/** Never changed by a preset or by Randomise: they're about the screen and taste, not the animal. */
const UNTOUCHED = new Set(["detail", "grid"]);

/**
 * Every knob the animal shows in the tweak panel (shared Movement, its own groups, shared Look),
 * minus the shared ones it hides, by key. Toggles included.
 */
export function knobsOf(animal: Animal<any>): Map<string, KnobSpec> {
  const hidden = new Set<string>(animal.hide ?? []);
  const out = new Map<string, KnobSpec>();
  const groups = [SHARED_CONTROLS.movement, ...animal.controls.map(([, knobs]) => knobs), SHARED_CONTROLS.look];
  for (const knobs of groups) {
    for (const spec of knobs) {
      if (!hidden.has(spec.key) && Object.prototype.hasOwnProperty.call(animal.defaults, spec.key)) out.set(spec.key, spec);
    }
  }
  return out;
}

const isSlider = (spec: KnobSpec): spec is SliderSpec => !("toggle" in spec);

/** Digits after the point in a step (0.05 → 2), to strip float noise after rounding. */
const decimalsOf = (step: number) => {
  const s = String(step);
  const dot = s.indexOf(".");
  return dot < 0 ? 0 : s.length - dot - 1;
};

/** Clamp to the slider's range and round to its step (counted from min), without float noise. */
export function fitToSlider(value: number, spec: SliderSpec): number {
  const { min, max, step } = spec;
  const v = Math.min(max, Math.max(min, value));
  const stepped = step > 0 ? min + Math.round((v - min) / step) * step : v;
  const fixed = Number(stepped.toFixed(Math.max(decimalsOf(step), decimalsOf(min))));
  return Math.min(max, Math.max(min, fixed));
}

/**
 * The knob values one preset sets for one animal, as absolute values. Only knobs the preset
 * mentions, the animal has and doesn't hide; always within the slider's range and on its step.
 */
export function presetTuning(animal: Animal<any>, preset: PresetKey): Partial<Tuning> {
  const p: Preset = PRESETS[preset];
  const out: Record<string, number> = {};
  for (const [key, spec] of knobsOf(animal)) {
    if (UNTOUCHED.has(key) || key === "hueShift" || !isSlider(spec)) continue;
    const own = `${animal.key}.${key}`;
    const factor = p.scale[own] ?? p.scale[key];
    const offset = p.add?.[own] ?? p.add?.[key];
    if (factor === undefined && offset === undefined) continue;
    const base = animal.defaults[key];
    if (typeof base !== "number") continue;
    out[key] = fitToSlider(base * (factor ?? 1) + (offset ?? 0), spec);
  }
  return out as Partial<Tuning>;
}

/**
 * How far Randomise may move a knob from its default:
 * - range: up to this fraction of the slider's range either way (the default rule, 0.3);
 * - ratio: multiplied or divided by up to this factor (for knobs where "twice" matters more than
 *   "plus one": density 1 → 2.4 is a crowd, but 0.1 → 1.5 is a different animal);
 * - by: up to this much either way, in the knob's own units.
 */
type Reach = { range: number } | { ratio: number } | { by: number; wrap?: boolean };

const RANDOM_REACH: Record<string, Reach> = {
  density: { ratio: 1.6 },
  speed: { ratio: 1.5 },
  size: { ratio: 1.3 },
  trailFade: { ratio: 2 },
  // A different course, not a different animal: within 25° of its own, wrapping round 0/360.
  direction: { by: 25, wrap: true },
  // A fun one to include, but kept near the animal's own colours.
  hueShift: { by: 40 },
};
const DEFAULT_REACH: Reach = { range: 0.3 };

/** Randomise leaves these alone too: fog sets the feel of distance for the whole page. */
const RANDOM_UNTOUCHED = new Set([...UNTOUCHED, "fog"]);

/**
 * A tasteful random variation of the animal: every slider it shows (but detail, grid and fog) gets
 * a value drawn evenly around its default, within its reach (see RANDOM_REACH; most move up to 30%
 * of their slider's range). A draw past the end of a slider bounces back off it, so knobs whose
 * default sits at an end (koi's trail is already 4, the maximum) still vary instead of sticking.
 * Toggles are returned at their defaults, never flipped: they change what kind of motion it is
 * (corner to corner, cranes' folded flaps), which reads as broken rather than varied. A slider
 * disabled by a toggle that is on at its default is left out. Deterministic for a given `random`
 * (one call per slider, in panel order).
 */
export function randomTuning(animal: Animal<any>, random: () => number = Math.random): Partial<Tuning> {
  const knobs = knobsOf(animal);
  const out: Record<string, number | boolean> = {};
  for (const [key, spec] of knobs) {
    if (RANDOM_UNTOUCHED.has(key)) continue;
    const base = animal.defaults[key];
    if (!isSlider(spec)) {
      if (typeof base === "boolean") out[key] = base;
      continue;
    }
    if (typeof base !== "number") continue;
    if (spec.disabledWhen && animal.defaults[spec.disabledWhen] === true) continue;
    const r = random() * 2 - 1; // -1 → 1
    const reach = RANDOM_REACH[key] ?? DEFAULT_REACH;
    const { min, max } = spec;
    let v: number;
    if ("ratio" in reach) {
      v = base * reach.ratio ** r;
    } else if ("by" in reach) {
      v = base + reach.by * r;
      if (reach.wrap) {
        const span = max - min;
        v = ((((v - min) % span) + span) % span) + min;
      }
    } else {
      v = base + reach.range * (max - min) * r;
    }
    // Bounce off the ends (reach is under the range, so once is enough), then clamp and step.
    if (v > max) v = 2 * max - v;
    if (v < min) v = 2 * min - v;
    out[key] = fitToSlider(v, spec);
  }
  return out as Partial<Tuning>;
}
