import { describe, expect, it } from "vitest";
import { ANIMALS } from "../src/animals";
import { Flock, type Animal, type Tuning } from "../src/flock";
import { CellRenderer } from "../src/renderer";

/** A flock of `key` on a 1200 × 800 px world, stepped a second so everyone has settled. */
function flockOf(key: keyof typeof ANIMALS) {
  const animal: Animal<any> = ANIMALS[key];
  const tuning = { ...animal.defaults } as Tuning;
  const flock = new Flock(animal, tuning);
  flock.resize(1200, 800);
  for (let i = 0; i < 60; i++) flock.step(1 / 60);
  return { animal, tuning, flock };
}

describe("CellRenderer (no DOM)", () => {
  it("draws an animal into cells in plain node", () => {
    const { animal, tuning, flock } = flockOf("koi");
    const r = new CellRenderer(tuning);
    r.setAnimal(animal, tuning);
    r.resizeCells(120, 40, 10, 20);
    expect(r.draw(flock, 1 / 60)).toBe(1);
    const lines = r.toText().split("\n");
    expect(lines).toHaveLength(40);
    expect(lines.every((l) => l.length <= 120)).toBe(true);
    expect(lines.join("").replace(/\s/g, "").length).toBeGreaterThan(20);
  });

  it("draws nothing before it has a size", () => {
    const { animal, tuning, flock } = flockOf("crabs");
    const r = new CellRenderer(tuning);
    r.setAnimal(animal, tuning);
    expect(r.draw(flock, 1 / 60)).toBe(0);
  });

  it("draws several flocks into the one grid, and overlays under them", () => {
    const a = flockOf("koi");
    const b = flockOf("frogs");
    const r = new CellRenderer(a.tuning);
    r.setAnimals([a, b]);
    r.resizeCells(120, 40, 10, 20);
    const order: string[] = [];
    r.addOverlay({ under: () => void order.push("overlay") });
    const draw = b.animal.draw!;
    b.animal.draw = (c, pen, f) => {
      order.push("frog");
      draw(c, pen, f);
    };
    try {
      expect(r.draw([a.flock, b.flock], 1 / 60)).toBe(2);
    } finally {
      b.animal.draw = draw;
    }
    expect(order[0]).toBe("overlay");
    expect(order.filter((o) => o === "frog")).toHaveLength(b.flock.creatures.length);
  });

  it("keeps a resize that doesn't change the grid's shape from clearing it", () => {
    const { tuning } = flockOf("koi");
    const r = new CellRenderer(tuning);
    expect(r.resizeCells(80, 30, 10, 20)).toBe(true);
    expect(r.resizeCells(80, 30, 12, 24)).toBe(false);
    expect(r.cw).toBe(12);
  });
});
