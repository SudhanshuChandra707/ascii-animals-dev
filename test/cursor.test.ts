import { describe, expect, it } from "vitest";
import { CURSOR_RADIUS, Flock, SHARED_TUNING, type Animal, type Cursor, type Tuning } from "../src/flock";

const W = 1000;
const H = 800;

/** Sits still unless something moves it: no steering of its own, so the pointer's pull shows plainly. */
function still(overrides: Partial<Animal> = {}): Animal {
  return {
    key: "still",
    label: "Still",
    swatch: [0, 0, 0],
    defaults: { ...SHARED_TUNING, farthest: 1 } as Tuning,
    controls: [],
    area: 20000,
    max: 1000,
    scale: 1,
    speed: 100,
    trail: { light: [0, 0, 0], dark: [255, 255, 255] },
    create: (c) => c,
    update(c, _flock, dt) {
      c.x += c.vx * dt;
      c.y += c.vy * dt;
    },
    ...overrides,
  };
}

function setup(mode: Cursor["mode"], animal = still()) {
  const flock = new Flock(animal, { ...animal.defaults } as Tuning, 1);
  flock.resize(W, H);
  const c = flock.creatures[0];
  c.x = 500;
  c.y = 400;
  c.vx = 0;
  c.vy = 0;
  flock.cursor = { x: 600, y: 400, active: true, mode, strength: 1 };
  return { flock, c };
}

describe("cursor", () => {
  it("follow pulls toward the pointer, avoid pushes away", () => {
    const f = setup("follow");
    for (let i = 0; i < 30; i++) f.flock.step(1 / 60);
    expect(f.c.x).toBeGreaterThan(500);
    const a = setup("avoid");
    for (let i = 0; i < 30; i++) a.flock.step(1 / 60);
    expect(a.c.x).toBeLessThan(500);
    expect(Math.abs(a.c.y - 400)).toBeLessThan(1);
  });

  it("does nothing when off, inactive, out of reach, or while startled", () => {
    for (const tweak of [
      (s: ReturnType<typeof setup>) => (s.flock.cursor!.mode = "off"),
      (s: ReturnType<typeof setup>) => (s.flock.cursor!.active = false),
      (s: ReturnType<typeof setup>) => (s.flock.cursor!.x = 500 + CURSOR_RADIUS + s.c.span / 2 + 1),
      (s: ReturnType<typeof setup>) => (s.c.startledUntil = 99),
    ]) {
      const s = setup("follow");
      tweak(s);
      for (let i = 0; i < 30; i++) s.flock.step(1 / 60);
      expect(s.c.x).toBe(500);
    }
  });

  it("pulls harder up close", () => {
    const near = setup("avoid");
    near.flock.cursor!.x = 560;
    near.flock.step(1 / 60);
    const far = setup("avoid");
    far.flock.cursor!.x = 760;
    far.flock.step(1 / 60);
    expect(Math.abs(near.c.vx)).toBeGreaterThan(Math.abs(far.c.vx) * 2);
  });

  it("hands the pull to an animal's own nudge when it has one", () => {
    const calls: number[][] = [];
    const s = setup("avoid", still({ nudge: (_c, ux, uy, w) => void calls.push([ux, uy, w]) }));
    s.flock.step(1 / 60);
    expect(calls).toHaveLength(1);
    const [ux, uy, w] = calls[0];
    expect(ux).toBeCloseTo(-1);
    expect(uy).toBeCloseTo(0);
    expect(w).toBeGreaterThan(0);
    expect(w).toBeLessThanOrEqual(1);
    expect(s.c.vx).toBe(0);
  });
});

describe("density scale", () => {
  it("multiplies the population on top of density", () => {
    const a = still();
    const flock = new Flock(a, { ...a.defaults } as Tuning);
    flock.resize(W, H);
    const full = flock.target;
    flock.densityScale = 0.5;
    expect(flock.target).toBe(Math.round(full / 2));
    flock.step(1 / 60);
    expect(flock.creatures.length).toBe(flock.target);
  });
});
