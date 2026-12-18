import { describe, expect, it } from "vitest";
import { angleDiff, clamp, frac, hash3, lerp, rand, smoothstep, TAU } from "../src/math";

describe("clamp", () => {
  it("passes values inside the range through", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(0, 0, 10)).toBe(0);
    expect(clamp(10, 0, 10)).toBe(10);
  });

  it("pins values outside the range to the nearest bound", () => {
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(42, 0, 10)).toBe(10);
    expect(clamp(-Infinity, -1, 1)).toBe(-1);
    expect(clamp(Infinity, -1, 1)).toBe(1);
  });
});

describe("angleDiff", () => {
  it("returns the shortest signed turn", () => {
    expect(angleDiff(0, Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(angleDiff(Math.PI / 2, 0)).toBeCloseTo(-Math.PI / 2);
    expect(angleDiff(0, (3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2);
  });

  it("wraps across the ±PI seam", () => {
    expect(angleDiff(Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(0.2);
    expect(angleDiff(-Math.PI + 0.1, Math.PI - 0.1)).toBeCloseTo(-0.2);
  });

  it("ignores whole turns", () => {
    expect(angleDiff(0, TAU * 3 + 0.25)).toBeCloseTo(0.25);
    expect(angleDiff(TAU * 5, -0.25)).toBeCloseTo(-0.25);
    expect(angleDiff(1, 1)).toBe(0);
  });

  it("always lands in (-PI, PI]", () => {
    for (let i = 0; i < 2000; i++) {
      const d = angleDiff(rand(-50, 50), rand(-50, 50));
      expect(d).toBeGreaterThan(-Math.PI - 1e-12);
      expect(d).toBeLessThanOrEqual(Math.PI + 1e-12);
    }
  });
});

describe("hash3", () => {
  it("is deterministic", () => {
    expect(hash3(1, 2, 3)).toBe(hash3(1, 2, 3));
    expect(hash3(-7, 99, 123456)).toBe(hash3(-7, 99, 123456));
  });

  it("stays in [0, 1)", () => {
    for (let x = -20; x < 20; x++) {
      for (let y = -20; y < 20; y++) {
        const h = hash3(x, y, x * y);
        expect(h).toBeGreaterThanOrEqual(0);
        expect(h).toBeLessThan(1);
      }
    }
  });

  it("varies with every coordinate", () => {
    const h = hash3(3, 4, 5);
    expect(hash3(4, 4, 5)).not.toBe(h);
    expect(hash3(3, 5, 5)).not.toBe(h);
    expect(hash3(3, 4, 6)).not.toBe(h);
  });

  it("spreads values roughly evenly", () => {
    const buckets = new Array(10).fill(0);
    const n = 20000;
    for (let i = 0; i < n; i++) buckets[Math.floor(hash3(i, i * 7, 13) * 10)]++;
    for (const b of buckets) expect(b / n).toBeGreaterThan(0.07);
  });

  it("truncates fractional coordinates to integers", () => {
    expect(hash3(2.9, 3.1, 4.5)).toBe(hash3(2, 3, 4));
  });
});

describe("smoothstep", () => {
  it("is 0 before the first edge and 1 past the second", () => {
    expect(smoothstep(0, 1, -5)).toBe(0);
    expect(smoothstep(0, 1, 0)).toBe(0);
    expect(smoothstep(0, 1, 1)).toBe(1);
    expect(smoothstep(0, 1, 7)).toBe(1);
  });

  it("is 0.5 halfway and symmetric about it", () => {
    expect(smoothstep(2, 4, 3)).toBeCloseTo(0.5);
    expect(smoothstep(0, 1, 0.25) + smoothstep(0, 1, 0.75)).toBeCloseTo(1);
  });

  it("rises monotonically between the edges", () => {
    let prev = -1;
    for (let x = 0; x <= 1; x += 0.01) {
      const v = smoothstep(0, 1, x);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});

describe("small helpers", () => {
  it("lerp interpolates", () => {
    expect(lerp(10, 20, 0)).toBe(10);
    expect(lerp(10, 20, 1)).toBe(20);
    expect(lerp(10, 20, 0.25)).toBe(12.5);
  });

  it("frac keeps the fractional part, also below zero", () => {
    expect(frac(3.25)).toBeCloseTo(0.25);
    expect(frac(-0.25)).toBeCloseTo(0.75);
  });

  it("rand stays in [lo, hi)", () => {
    for (let i = 0; i < 1000; i++) {
      const v = rand(-2, 3);
      expect(v).toBeGreaterThanOrEqual(-2);
      expect(v).toBeLessThan(3);
    }
  });
});
