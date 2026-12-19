import { describe, expect, it } from "vitest";
import { pickGlyphMode, QualityGovernor } from "../src/quality";

/** Feed `seconds` of frames at `fps` (sampled at 60 Hz) starting at `t`; returns the end time. */
function run(q: QualityGovernor, t: number, seconds: number, fps: number, detail = 1.3, frameMs = 5) {
  const end = t + seconds;
  for (; t < end; t += 1 / 60) q.update(t, fps, frameMs, detail);
  return end;
}

describe("auto quality", () => {
  it("does nothing while off", () => {
    const q = new QualityGovernor();
    run(q, 0, 20, 20);
    expect(q.detailCap).toBe(Infinity);
    expect(q.density).toBe(1);
  });

  it("waits about two seconds of slow frames before cutting detail", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    const t = run(q, 0, 2.5, 30); // 1 s to settle, then 1.5 s slow: not yet
    expect(q.detailCap).toBe(Infinity);
    run(q, t, 1, 30);
    expect(q.detailCap).toBeCloseTo(1.2);
  });

  it("ignores short dips", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    let t = 1.5;
    for (let i = 0; i < 10; i++) {
      t = run(q, t, 1.5, 30);
      t = run(q, t, 0.3, 60);
    }
    expect(q.detailCap).toBe(Infinity);
  });

  it("cuts detail down to the floor, then density, and no further", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    run(q, 0, 200, 20);
    expect(q.detailCap).toBeCloseTo(0.7);
    expect(q.density).toBeCloseTo(0.5);
  });

  it("goes straight to density when detail is already below the floor", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    run(q, 0, 4, 30, 0.6);
    expect(q.detailCap).toBe(Infinity);
    expect(q.density).toBeCloseTo(0.9);
  });

  it("gives density back first, then detail, when there's headroom", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    let t = run(q, 0, 200, 20);
    t = run(q, t, 4.5, 60);
    expect(q.density).toBeCloseTo(0.6);
    expect(q.detailCap).toBeCloseTo(0.7);
    run(q, t, 300, 60);
    expect(q.density).toBe(1);
    expect(q.detailCap).toBe(Infinity);
  });

  it("doesn't restore while frames are expensive, even at full frame rate", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    let t = run(q, 0, 4, 30);
    expect(q.detailCap).toBeCloseTo(1.2);
    t = run(q, t, 30, 60, 1.3, 14);
    expect(q.detailCap).toBeCloseTo(1.2);
    run(q, t, 5, 60, 1.3, 4);
    expect(q.detailCap).toBe(Infinity);
  });

  it("waits longer to restore after a restore was undone", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    let t = run(q, 0, 4, 30); // cut
    t = run(q, t, 5, 60); // restore after ~3 s
    expect(q.detailCap).toBe(Infinity);
    t = run(q, t, 4, 30); // cut again: the restore was premature
    expect(q.detailCap).toBeCloseTo(1.2);
    t = run(q, t, 5, 60); // 3 s is no longer enough
    expect(q.detailCap).toBeCloseTo(1.2);
    run(q, t, 4, 60);
    expect(q.detailCap).toBe(Infinity);
  });

  it("never fights a manual change", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    let t = run(q, 0, 10, 30);
    expect(q.detailCap).toBeLessThan(1.3);
    q.manual("detail");
    expect(q.detailCap).toBe(Infinity);
    t = run(q, t, 100, 20);
    expect(q.detailCap).toBe(Infinity); // detail is the user's now
    expect(q.density).toBeCloseTo(0.5); // density is still fair game
    q.manual("density");
    expect(q.density).toBe(1);
    run(q, t, 100, 20);
    expect(q.density).toBe(1);
    expect(q.detailCap).toBe(Infinity);
  });

  it("switching off gives everything back and switching on forgets the pins", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    run(q, 0, 200, 20);
    q.manual("detail");
    q.setEnabled(false);
    expect(q.detailCap).toBe(Infinity);
    expect(q.density).toBe(1);
    q.setEnabled(true);
    run(q, 0, 4, 30);
    expect(q.detailCap).toBeCloseTo(1.2);
  });

  it("takes a capped frame rate for what it is, not for a slow machine", () => {
    const q = new QualityGovernor();
    q.setEnabled(true);
    q.setTarget(30);
    run(q, 0, 20, 29.5);
    expect(q.detailCap).toBe(Infinity);
    run(q, 20, 4, 20); // under 75% of the cap: that is slow
    expect(q.detailCap).toBeCloseTo(1.2);
    q.setTarget(0); // uncapped again: back to the usual 45 fps
    expect(q.options.low).toBe(45);
    expect(q.options.high).toBe(56);
  });
});

describe("glyph drawing pick", () => {
  const ms = (v: number, n = 40) => Array.from({ length: n }, (_, i) => v + (i % 5) * 0.1);
  it("keeps text unless the atlas is clearly faster", () => {
    expect(pickGlyphMode(ms(8), ms(5))).toBe("atlas");
    expect(pickGlyphMode(ms(8), ms(7.5))).toBe("text"); // only ~6% faster: not worth the softer look
    expect(pickGlyphMode(ms(5), ms(8))).toBe("text");
  });
  it("needs enough samples of both, and shrugs off a few slow frames", () => {
    expect(pickGlyphMode(ms(8, 5), ms(4))).toBe("text");
    const spiky = ms(4);
    spiky[3] = 60;
    spiky[9] = 45;
    expect(pickGlyphMode(ms(8), spiky)).toBe("atlas");
  });
});
