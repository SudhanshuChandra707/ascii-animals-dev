import { describe, expect, it } from "vitest";
import type { Pen } from "../src/renderer";
import { Weather } from "../src/weather";

/** Just enough of a Pen to count what the weather draws. */
function fakePen(cols = 120, rows = 50) {
  const dots: { x: number; y: number; glyph: string }[] = [];
  const sheds: { x: number; y: number; amount: number }[] = [];
  const pen = {
    cols,
    rows,
    cw: 10,
    ch: 15,
    theme: "dark",
    dot: (x: number, y: number, glyph: string) => dots.push({ x, y, glyph }),
    shed: (x: number, y: number, amount: number) => sheds.push({ x, y, amount }),
  };
  return { pen: pen as unknown as Pen, dots, sheds, clear: () => ((dots.length = 0), (sheds.length = 0)) };
}

describe("weather", () => {
  it("draws nothing when clear", () => {
    const w = new Weather();
    const { pen, dots } = fakePen();
    w.under(pen, 1 / 60);
    expect(dots).toHaveLength(0);
  });

  it("rains streaks of | and ', and splashes , into the trail", () => {
    const w = new Weather("rain");
    const f = fakePen();
    const glyphs = new Set<string>();
    let splashes = 0;
    for (let i = 0; i < 120; i++) {
      f.clear();
      w.under(f.pen, 1 / 60);
      for (const d of f.dots) glyphs.add(d.glyph);
      splashes += f.sheds.length;
    }
    expect([...glyphs].sort()).toEqual(["'", ",", "|"]);
    expect(splashes).toBeGreaterThan(0);
    expect(f.sheds.every((s) => s.amount > 0 && s.amount <= 1)).toBe(true);
  });

  it("snows slow * and . flakes that stay on screen", () => {
    const w = new Weather("snow");
    const f = fakePen();
    let firstY = 0;
    for (let i = 0; i < 60; i++) {
      f.clear();
      w.under(f.pen, 1 / 60);
      if (i === 0) firstY = f.dots[0].y;
    }
    expect(new Set(f.dots.map((d) => d.glyph))).toEqual(new Set(["*", "."]));
    // Slow: under ~70 px/s.
    expect(Math.abs(f.dots[0].y - firstY)).toBeLessThan(70);
    const W = 120 * 10;
    expect(f.dots.every((d) => d.x >= 0 && d.x <= W)).toBe(true);
  });

  it("sizes itself to the screen, within a cap", () => {
    const w = new Weather("rain");
    const small = fakePen(40, 20);
    w.under(small.pen, 0);
    const big = fakePen(400, 200);
    w.under(big.pen, 0);
    expect(big.dots.length).toBeGreaterThan(small.dots.length * 4);
    expect(big.dots.length).toBeLessThanOrEqual(1400 * 3);
  });

  it("switching weather reseeds it", () => {
    const w = new Weather("rain");
    const f = fakePen();
    w.under(f.pen, 1 / 60);
    w.set("snow");
    f.clear();
    w.under(f.pen, 1 / 60);
    expect(f.dots.every((d) => d.glyph === "*" || d.glyph === ".")).toBe(true);
    w.set("clear");
    f.clear();
    w.under(f.pen, 1 / 60);
    expect(f.dots).toHaveLength(0);
  });
});
