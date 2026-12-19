import { describe, expect, it } from "vitest";
import { ANIMALS } from "../src/animals";
import type { Animal, KnobSpec } from "../src/flock";
import { PRESET_KEYS, PRESETS, knobsOf, presetTuning, randomTuning } from "../src/presets";

const animals = Object.values(ANIMALS) as Animal<any>[];

/** A small seeded generator (mulberry32), so random tunings are reproducible. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every value is a knob the animal shows, in range and on step (sliders) or a boolean (toggles). */
function expectValid(animal: Animal<any>, values: Record<string, unknown>) {
  const knobs = knobsOf(animal);
  const hidden = new Set<string>(animal.hide ?? []);
  for (const [key, value] of Object.entries(values)) {
    const spec = knobs.get(key) as KnobSpec | undefined;
    expect(spec, `${animal.key}.${key} is a knob it shows`).toBeDefined();
    expect(hidden.has(key)).toBe(false);
    expect(key in animal.defaults).toBe(true);
    expect(["detail", "grid"]).not.toContain(key);
    if (!spec || "toggle" in spec) {
      expect(typeof value).toBe("boolean");
      continue;
    }
    expect(typeof value, `${animal.key}.${key}`).toBe("number");
    const v = value as number;
    expect(v, `${animal.key}.${key} ≥ min`).toBeGreaterThanOrEqual(spec.min);
    expect(v, `${animal.key}.${key} ≤ max`).toBeLessThanOrEqual(spec.max);
    const steps = (v - spec.min) / spec.step;
    expect(Math.abs(steps - Math.round(steps)), `${animal.key}.${key}=${v} on step ${spec.step}`).toBeLessThan(1e-9);
    // No float noise: the value reads back as written.
    expect(String(v).length, `${animal.key}.${key}=${v}`).toBeLessThan(10);
  }
}

describe("presets", () => {
  it("has calm, swarm and slow-mo, each labelled and explained", () => {
    expect(PRESET_KEYS).toEqual(expect.arrayContaining(["calm", "swarm", "slowmo"]));
    expect(PRESETS.slowmo.label).toBe("Slow-mo");
    for (const key of PRESET_KEYS) {
      expect(PRESETS[key].label.length).toBeGreaterThan(0);
      expect(PRESETS[key].hint.length).toBeGreaterThan(0);
    }
  });

  for (const animal of animals) {
    describe(animal.key, () => {
      for (const preset of PRESET_KEYS) {
        it(`${preset}: only known, shown knobs, in range and on step, never detail/grid/hue`, () => {
          const t = presetTuning(animal, preset);
          expect(Object.keys(t).length).toBeGreaterThan(0);
          expectValid(animal, t);
          expect(t).not.toHaveProperty("hueShift");
        });
      }

      it("calm: fewer and slower", () => {
        const t = presetTuning(animal, "calm");
        expect(t.density!).toBeLessThan(animal.defaults.density);
        expect(t.speed!).toBeLessThan(animal.defaults.speed);
      });

      it("swarm: more of them", () => {
        const t = presetTuning(animal, "swarm");
        expect(t.density!).toBeGreaterThan(animal.defaults.density);
      });

      it("slow-mo: speed at most 0.4× its default, and its rates slowed", () => {
        const t = presetTuning(animal, "slowmo");
        expect(t.speed!).toBeLessThanOrEqual(animal.defaults.speed * 0.4);
        expect(t.trailFade!).toBeLessThanOrEqual(animal.defaults.trailFade);
        for (const rate of ["flapRate", "wingbeat", "pulseRate", "blinkRate", "stepRate", "tailBeat", "pace", "waveSpeed"]) {
          if (knobsOf(animal).has(rate)) expect(t[rate] as number, rate).toBeLessThan(animal.defaults[rate] as number);
        }
      });

      it("randomise: in range, on step, never detail/grid/fog", () => {
        for (let seed = 1; seed <= 20; seed++) {
          const t = randomTuning(animal, seeded(seed));
          expectValid(animal, t);
          expect(t).not.toHaveProperty("fog");
          if (typeof t.hueShift === "number") expect(Math.abs(t.hueShift)).toBeLessThanOrEqual(40);
        }
      });

      it("randomise: covers every slider it shows, toggles at their defaults", () => {
        const t = randomTuning(animal, seeded(7));
        for (const [key, spec] of knobsOf(animal)) {
          if (["detail", "grid", "fog"].includes(key)) continue;
          if ("toggle" in spec) expect(t[key], key).toBe(animal.defaults[key]);
          else if (!(spec.disabledWhen && animal.defaults[spec.disabledWhen] === true)) expect(t, key).toHaveProperty(key);
        }
      });

      it("randomise: deterministic for a seed, different between seeds", () => {
        expect(randomTuning(animal, seeded(42))).toEqual(randomTuning(animal, seeded(42)));
        expect(randomTuning(animal, seeded(1))).not.toEqual(randomTuning(animal, seeded(2)));
      });
    });
  }

  it("randomise keeps the course within 25° of its own", () => {
    for (const animal of animals) {
      for (let seed = 1; seed <= 20; seed++) {
        const d = randomTuning(animal, seeded(seed)).direction;
        if (typeof d !== "number") continue;
        const diff = Math.abs(((d - animal.defaults.direction + 540) % 360) - 180);
        expect(diff).toBeLessThanOrEqual(25);
      }
    }
  });

  it("randomise stays near the default for most draws (not pinned to the ends)", () => {
    // koi's trail default is the slider's max: draws past it bounce back rather than stick.
    const values = Array.from({ length: 50 }, (_, i) => randomTuning(ANIMALS.koi, seeded(i + 1)).trail as number);
    expect(values.filter((v) => v === 4).length).toBeLessThan(5);
  });

  it("doesn't change the animals' own defaults", () => {
    const before = JSON.stringify(ANIMALS.koi.defaults);
    presetTuning(ANIMALS.koi, "swarm");
    randomTuning(ANIMALS.koi, seeded(3));
    expect(JSON.stringify(ANIMALS.koi.defaults)).toBe(before);
  });
});
