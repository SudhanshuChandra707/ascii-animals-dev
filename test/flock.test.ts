import { afterEach, describe, expect, it, vi } from "vitest";
import { Flock, SHARED_TUNING, type Animal, type Creature, type Tuning } from "../src/flock";

const W = 1000;
const H = 800;

/** The smallest Animal the Flock can run: drifts along the course and re-enters once it has passed. */
function stubAnimal(overrides: Partial<Animal> = {}): Animal {
  return {
    key: "stub",
    label: "Stub",
    swatch: [0, 0, 0],
    defaults: { ...SHARED_TUNING } as Tuning,
    controls: [],
    area: 20000,
    max: 1000,
    scale: 1,
    speed: 100,
    trail: { light: [0, 0, 0], dark: [255, 255, 255] },
    create: (c) => c,
    update(c, flock, dt) {
      flock.begin();
      flock.steer(c, flock.heading, flock.cruise(c), flock.tuning.grip);
      flock.separate(c);
      flock.move(c, dt, flock.cruise(c) * 1.5);
      flock.face(c, dt);
      if (flock.passed(c)) flock.reenter(c);
    },
    ...overrides,
  };
}

function makeFlock(opts: { tuning?: Partial<Tuning>; count?: number; animal?: Partial<Animal> } = {}) {
  const animal = stubAnimal(opts.animal);
  const tuning = { ...animal.defaults, ...opts.tuning } as Tuning;
  const flock = new Flock(animal, tuning, opts.count);
  flock.resize(W, H);
  return flock;
}

const isSortedByRoll = (cs: Creature[]) => cs.every((c, i) => i === 0 || cs[i - 1].roll <= c.roll);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("population", () => {
  it("fills the screen as soon as it is sized", () => {
    const flock = makeFlock();
    expect(flock.creatures.length).toBe(flock.target);
    expect(flock.target).toBeGreaterThan(0);
  });

  it("scales the target with density", () => {
    const flock = makeFlock({ tuning: { density: 1 } });
    const base = flock.target;
    flock.tuning.density = 2;
    expect(flock.target).toBeGreaterThanOrEqual(base * 2 - 1);
    expect(flock.target).toBeLessThanOrEqual(base * 2 + 1);
    flock.tuning.density = 0.5;
    expect(Math.abs(flock.target - base / 2)).toBeLessThanOrEqual(1);
  });

  it("scales the target with screen area", () => {
    const small = makeFlock();
    const big = new Flock(small.animal, { ...small.tuning }, undefined);
    big.resize(W * 2, H * 2);
    // Same short-side clamp range, so the base size is capped and the bigger screen holds more.
    expect(big.target).toBeGreaterThan(small.target);
  });

  it("never drops below one, even at a tiny density", () => {
    const flock = makeFlock({ tuning: { density: 0.0001 } });
    expect(flock.target).toBe(1);
  });

  it("caps the density-driven target at the animal's max", () => {
    const flock = makeFlock({ tuning: { density: 1000 }, animal: { max: 37 } });
    expect(flock.target).toBe(37);
  });

  it("grows and shrinks to follow density changes on step", () => {
    const flock = makeFlock({ tuning: { density: 1 } });
    const before = [...flock.creatures];
    flock.tuning.density = 0.25;
    flock.step(1 / 60);
    expect(flock.creatures.length).toBe(flock.target);
    const removed = before.filter((c) => !flock.creatures.includes(c));
    expect(removed.length).toBeGreaterThan(0);
    expect(removed.every((c) => c.gone)).toBe(true);
    expect(flock.creatures.every((c) => !c.gone)).toBe(true);

    flock.tuning.density = 2;
    flock.step(1 / 60);
    expect(flock.creatures.length).toBe(flock.target);
  });
});

describe("pinned count", () => {
  it("overrides density", () => {
    const flock = makeFlock({ count: 12, tuning: { density: 4 } });
    expect(flock.target).toBe(12);
    expect(flock.creatures.length).toBe(12);
  });

  it("is clamped to the animal's max", () => {
    expect(makeFlock({ count: 100000, animal: { max: 50 } }).target).toBe(50);
  });

  it("is clamped to 200 when the animal sets no max", () => {
    expect(makeFlock({ count: 100000, animal: { max: undefined } }).target).toBe(200);
  });

  it("is raised to at least one", () => {
    expect(makeFlock({ count: 0 }).target).toBe(1);
    expect(makeFlock({ count: -5 }).target).toBe(1);
  });

  it("is rounded to a whole number", () => {
    expect(makeFlock({ count: 7.6 }).target).toBe(8);
  });
});

describe("depthOf", () => {
  it("maps roll 0 to the farthest depth and roll 1 to fully near", () => {
    const flock = makeFlock({ tuning: { farthest: 0.3 } });
    expect(flock.depthOf(0)).toBeCloseTo(0.3);
    expect(flock.depthOf(1)).toBeCloseTo(1);
  });

  it("is monotonic and stays within [farthest, 1]", () => {
    for (const [farthest, farBias] of [[0.45, 1.6], [0.1, 0.3], [0.9, 3], [1, 1]]) {
      const flock = makeFlock({ tuning: { farthest, farBias } });
      let prev = -Infinity;
      for (let r = 0; r <= 1.0000001; r += 0.01) {
        const d = flock.depthOf(Math.min(r, 1));
        expect(d).toBeGreaterThanOrEqual(prev);
        expect(d).toBeGreaterThanOrEqual(farthest - 1e-12);
        expect(d).toBeLessThanOrEqual(1 + 1e-12);
        prev = d;
      }
    }
  });

  it("pushes more of the population far away as farBias grows", () => {
    const flock = makeFlock({ tuning: { farBias: 1 } });
    const even = flock.depthOf(0.5);
    flock.tuning.farBias = 3;
    expect(flock.depthOf(0.5)).toBeLessThan(even);
  });

  it("is what step assigns to each creature", () => {
    const flock = makeFlock();
    flock.step(1 / 60);
    for (const c of flock.creatures) {
      expect(c.depth).toBeCloseTo(flock.depthOf(c.roll));
      expect(c.span).toBeCloseTo(flock.base * c.depth * flock.tuning.size);
    }
  });
});

describe("reenter", () => {
  /** Re-enter a creature many times and collect where it lands. */
  function entries(tuning: Partial<Tuning>, n = 200) {
    const flock = makeFlock({ tuning, count: 1 });
    const c = flock.creatures[0];
    const spots: { x: number; y: number; vx: number; vy: number; heading: number; bias: number }[] = [];
    for (let i = 0; i < n; i++) {
      flock.reenter(c);
      spots.push({ x: c.x, y: c.y, vx: c.vx, vy: c.vy, heading: c.heading, bias: c.bias });
    }
    return { flock, c, spots };
  }

  it("enters from the left edge when heading right", () => {
    const { spots } = entries({ corner: false, direction: 0 });
    for (const s of spots) {
      expect(s.x).toBeLessThan(0);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeLessThanOrEqual(H);
      expect(s.vx).toBeGreaterThan(0);
      expect(Math.abs(s.vy)).toBeLessThan(1e-6);
    }
  });

  it("enters from the right edge when heading left", () => {
    const { spots } = entries({ corner: false, direction: 180 });
    for (const s of spots) {
      expect(s.x).toBeGreaterThan(W);
      expect(s.vx).toBeLessThan(0);
    }
  });

  it("enters from the bottom edge when heading up", () => {
    const { spots } = entries({ corner: false, direction: 90 });
    for (const s of spots) {
      expect(s.y).toBeGreaterThan(H);
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.x).toBeLessThanOrEqual(W);
      expect(s.vy).toBeLessThan(0); // screen y points down
    }
  });

  it("enters from the top edge when heading down", () => {
    const { spots } = entries({ corner: false, direction: 270 });
    for (const s of spots) {
      expect(s.y).toBeLessThan(0);
      expect(s.vy).toBeGreaterThan(0);
    }
  });

  it("splits a diagonal course between the two upstream edges", () => {
    const { spots } = entries({ corner: true }, 400);
    let left = 0;
    let bottom = 0;
    for (const s of spots) {
      const onLeft = s.x < 0 && s.y >= 0 && s.y <= H;
      const onBottom = s.y > H && s.x >= 0 && s.x <= W;
      expect(onLeft || onBottom).toBe(true);
      if (onLeft) left++;
      else bottom++;
      expect(s.vx).toBeGreaterThan(0);
      expect(s.vy).toBeLessThan(0);
    }
    expect(left).toBeGreaterThan(0);
    expect(bottom).toBeGreaterThan(0);
  });

  it("points the creature along the course at cruising speed with a fresh bias", () => {
    const { flock, c, spots } = entries({ corner: false, direction: 30 }, 50);
    for (const s of spots) {
      expect(s.heading).toBeCloseTo(flock.course);
      expect(Math.hypot(s.vx, s.vy)).toBeCloseTo(flock.cruise(c));
      expect(s.bias).toBeGreaterThanOrEqual(-1);
      expect(s.bias).toBeLessThanOrEqual(1);
    }
  });

  it("lets the animal react through enter()", () => {
    const enter = vi.fn();
    const flock = makeFlock({ count: 1, animal: { enter } });
    enter.mockClear();
    flock.reenter(flock.creatures[0]);
    expect(enter).toHaveBeenCalledTimes(1);
    expect(enter).toHaveBeenCalledWith(flock.creatures[0], flock);
  });
});

describe("passed", () => {
  const at = (x: number, y: number, span = 20) => ({ x, y, span }) as Creature;

  it("detects a creature past the downstream edge", () => {
    const flock = makeFlock({ tuning: { corner: false, direction: 0 } });
    expect(flock.passed(at(W + 21, H / 2))).toBe(true);
    expect(flock.passed(at(W + 19, H / 2))).toBe(false);
    expect(flock.passed(at(W / 2, H / 2))).toBe(false);
  });

  it("does not count a creature still waiting upstream", () => {
    const flock = makeFlock({ tuning: { corner: false, direction: 0 } });
    expect(flock.passed(at(-30, H / 2))).toBe(false);
  });

  it("counts a creature lost far off any edge", () => {
    const flock = makeFlock({ tuning: { corner: false, direction: 0 } });
    expect(flock.passed(at(-61, H / 2))).toBe(true);
    expect(flock.passed(at(W / 2, H + 61))).toBe(true);
    expect(flock.passed(at(W / 2, -61))).toBe(true);
  });

  it("follows the course: heading up, the top edge is downstream", () => {
    const flock = makeFlock({ tuning: { corner: false, direction: 90 } });
    expect(flock.passed(at(W / 2, -21))).toBe(true);
    expect(flock.passed(at(W / 2, H + 21))).toBe(false);
  });

  it("honours a custom margin", () => {
    const flock = makeFlock({ tuning: { corner: false, direction: 180 } });
    expect(flock.passed(at(-5, H / 2), 0)).toBe(true);
    expect(flock.passed(at(-5, H / 2), 10)).toBe(false);
  });
});

describe("ordering", () => {
  it("keeps creatures sorted far to near by roll", () => {
    const flock = makeFlock({ tuning: { density: 1.5 } });
    expect(isSortedByRoll(flock.creatures)).toBe(true);
    for (let i = 0; i < 120; i++) {
      flock.tuning.density = 0.5 + (i % 7) * 0.4;
      flock.step(1 / 60);
      expect(isSortedByRoll(flock.creatures)).toBe(true);
    }
  });

  it("insert places a creature by its roll", () => {
    const flock = makeFlock({ count: 20 });
    const extra = { ...flock.creatures[0], id: -1, roll: 0.5 };
    flock.insert(extra);
    expect(isSortedByRoll(flock.creatures)).toBe(true);
    expect(flock.creatures).toContain(extra);
  });
});

describe("startle", () => {
  function twoCreatures(animal: Partial<Animal> = {}) {
    const flock = makeFlock({ count: 2, animal });
    const [near, far] = flock.creatures;
    Object.assign(near, { x: 510, y: 400, vx: 0, vy: 0, startledUntil: 0 });
    Object.assign(far, { x: 900, y: 400, vx: 0, vy: 0, startledUntil: 0 });
    // A zero-length step moves nothing but lets the flock re-index the new positions, if it keeps an index.
    flock.step(0);
    return { flock, near, far };
  }

  it("pushes nearby creatures away from the click", () => {
    const { flock, near } = twoCreatures();
    flock.startle(500, 400);
    expect(near.vx).toBeGreaterThan(0);
    expect(Math.abs(near.vy)).toBeLessThan(1e-9);
    expect(near.startledUntil).toBeGreaterThan(flock.time);
  });

  it("pushes harder the closer the click", () => {
    const { flock, near } = twoCreatures();
    flock.startle(500, 400); // 10px away
    const close = near.vx;
    near.vx = 0;
    flock.startle(400, 400); // 110px away
    expect(close).toBeGreaterThan(near.vx);
    expect(near.vx).toBeGreaterThan(0);
  });

  it("leaves creatures out of range alone", () => {
    const { flock, far } = twoCreatures();
    flock.startle(500, 400);
    expect(far.vx).toBe(0);
    expect(far.vy).toBe(0);
    expect(far.startledUntil).toBe(0);
  });

  it("records a world event at the click", () => {
    const { flock } = twoCreatures();
    flock.startle(123, 456);
    expect(flock.events.some((e) => e.x === 123 && e.y === 456)).toBe(true);
  });

  it("hands each nearby creature to the animal's own startle", () => {
    const startle = vi.fn();
    const { flock, near } = twoCreatures({ startle });
    flock.startle(500, 400);
    expect(startle).toHaveBeenCalledTimes(1);
    const [c, dx, dy, strength] = startle.mock.calls[0];
    expect(c).toBe(near);
    expect(dx).toBeCloseTo(1);
    expect(dy).toBeCloseTo(0);
    expect(strength).toBeGreaterThan(0.9);
    expect(strength).toBeLessThanOrEqual(1);
    expect(near.vx).toBe(0); // the default push was skipped
  });

  it("lets the animal take the tap instead", () => {
    const tap = vi.fn();
    const { flock, near } = twoCreatures({ tap });
    flock.startle(500, 400);
    expect(tap).toHaveBeenCalledWith(500, 400, flock);
    expect(near.vx).toBe(0);
    expect(flock.events.length).toBe(0);
  });
});

describe("step", () => {
  it("moves the flock along its course over time", () => {
    const flock = makeFlock({ count: 30, tuning: { corner: false, direction: 0, sway: 0, separation: 0 } });
    const startX = flock.creatures.map((c) => c.x);
    flock.step(1 / 60);
    const moved = flock.creatures.filter((c, i) => c.x > startX[i]);
    expect(moved.length).toBeGreaterThan(20);
    expect(flock.time).toBeCloseTo(1 / 60);
  });

  it("keeps creatures on screen or re-entering over a long run", () => {
    const flock = makeFlock({ tuning: { corner: true } });
    for (let i = 0; i < 600; i++) flock.step(1 / 60);
    for (const c of flock.creatures) {
      expect(Number.isFinite(c.x) && Number.isFinite(c.y)).toBe(true);
      expect(c.x).toBeGreaterThan(-4 * c.span);
      expect(c.x).toBeLessThan(W + 4 * c.span);
      expect(c.y).toBeGreaterThan(-4 * c.span);
      expect(c.y).toBeLessThan(H + 4 * c.span);
    }
  });

  it("calls prepare once per step before the updates", () => {
    const order: string[] = [];
    const flock = makeFlock({
      count: 3,
      animal: { prepare: () => order.push("prepare"), update: () => order.push("update") },
    });
    flock.step(1 / 60);
    expect(order).toEqual(["prepare", "update", "update", "update"]);
  });
});
