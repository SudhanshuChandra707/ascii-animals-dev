import { describe, expect, it } from "vitest";
import { ANIMALS } from "../src/animals";
import { Flock, type Animal, type Tuning } from "../src/flock";
import { hash3 } from "../src/math";
import { CellRenderer } from "../src/renderer";
import {
  ATLAS_COLS, PHASES, QuadBatch, SOLID, WebGLRenderer, atlasGeometry, atlasRows, cellOrigins, grainLevel, grainSize,
  grainWords, gridWord, opaqueWord, pushBlocks, pushGlyphs, pushGrains, pushGrid, rgbaWord, slotOrigin, twinklePhases,
  type Frame,
} from "../src/webgl";

const frameOf = (cols: number, rows: number, cw: number, ch: number, dpr: number): Frame => ({
  cols, cells: cols * rows, cw, ch, dpr, colX: cellOrigins(cols + 1, cw, dpr), rowY: cellOrigins(rows + 1, ch, dpr),
});

/** Every quad in the batch as plain numbers. */
const quads = (b: QuadBatch) => Array.from({ length: b.count }, (_, k) => b.read(k));

describe("colour words", () => {
  it("lay out r, g, b, a in memory in that order", () => {
    const b = new QuadBatch();
    b.reserve(2);
    b.push(0, 0, 1, 1, 0, 0, rgbaWord(10, 20, 30, 40));
    b.push(0, 0, 1, 1, 0, 0, opaqueWord(0x123456));
    expect(b.read(0).rgba).toEqual([10, 20, 30, 40]);
    expect(b.read(1).rgba).toEqual([0x12, 0x34, 0x56, 255]);
  });

  it("round the grid's alpha as the 2D style string does", () => {
    const b = new QuadBatch();
    b.reserve(1);
    b.push(0, 0, 1, 1, 0, 0, gridWord([255, 255, 255, 0.055], 1));
    expect(b.read(0).rgba).toEqual([255, 255, 255, 14]);
    b.count = 0;
    b.push(0, 0, 1, 1, 0, 0, gridWord([30, 34, 60, 0.07], 0.5));
    expect(b.read(0).rgba).toEqual([30, 34, 60, Math.round(0.035 * 255)]);
  });
});

describe("QuadBatch", () => {
  it("packs rect, atlas origin and colour per quad", () => {
    const b = new QuadBatch();
    b.reserve(3);
    b.push(1.5, 2, 3, 4, 16, 32, rgbaWord(1, 2, 3, 4));
    expect(b.count).toBe(1);
    expect(b.read(0)).toMatchObject({ x: 1.5, y: 2, w: 3, h: 4, u: 16, v: 32, rgba: [1, 2, 3, 4] });
  });

  it("keeps its arrays while there is room, and grows when there isn't", () => {
    const b = new QuadBatch();
    b.reserve(100);
    const bytes = b.bytes;
    expect(b.capacity).toBeGreaterThanOrEqual(100);
    b.reserve(50);
    expect(b.bytes).toBe(bytes);
    b.reserve(b.capacity + 1);
    expect(b.bytes).not.toBe(bytes);
    expect(b.u8.buffer).toBe(b.bytes);
    expect(b.f32.buffer).toBe(b.bytes);
  });
});

describe("trail grains", () => {
  it("level: energy × twinkle in six steps, as drawTrail has it", () => {
    expect(grainLevel(0.12, 0.75)).toBe(1); // floor(2.16) - 1
    expect(grainLevel(0.12, 0.5)).toBe(0);
    expect(grainLevel(0.2, 1)).toBe(3); // floor(4.8) - 1
    expect(grainLevel(1.6, 1)).toBe(5);
  });

  it("size: about a fifth of a cell, at least 2 px", () => {
    expect(grainSize(5)).toBe(2);
    expect(grainSize(12)).toBe(2);
    expect(grainSize(16)).toBe(3);
    expect(grainSize(24)).toBe(5);
  });

  it("twinkle phases are the per-cell hash, worked out once", () => {
    const p = twinklePhases(7, 3);
    expect(p).toHaveLength(21);
    expect(p[9]).toBe(hash3(2, 1, 3) * 40);
  });

  it("level colours: the trail colour at trailAlpha × (level + 1) / 6", () => {
    const words = grainWords([100.4, 200.6, 300], 0.7);
    const b = new QuadBatch();
    b.reserve(6);
    for (const w of words) b.push(0, 0, 1, 1, 0, 0, w);
    const alphas = quads(b).map((q) => q.rgba[3]);
    expect(alphas).toEqual([0.117, 0.233, 0.35, 0.467, 0.583, 0.7].map((a) => Math.round(a * 255)));
    expect(quads(b)[0].rgba.slice(0, 3)).toEqual([100, 201, 255]);
  });

  it("are placed as drawTrail places them, skipping solid cells and faint energy", () => {
    const cols = 4;
    const rows = 3;
    const f = frameOf(cols, rows, 10, 15, 2);
    const energy = new Float32Array(cols * rows);
    const flag = new Uint8Array(cols * rows);
    energy[1] = 0.3; // small grain
    energy[6] = 0.9; // large grain
    energy[7] = 0.9; // under a solid cell
    flag[7] = 1;
    energy[8] = 0.1; // too faint
    const words = grainWords([1, 2, 3], 0.85);
    const b = new QuadBatch();
    b.reserve(cols * rows);
    pushGrains(b, f, energy, flag, twinklePhases(cols, rows), 1.25, words);
    const qs = quads(b);
    expect(qs).toHaveLength(2);
    const small = grainSize(10);
    // Cell 1: column 1, row 0.
    expect(qs[0]).toMatchObject({
      x: Math.round(10 + 5 - small / 2) * 2, y: Math.round(15 * 0.6 - small / 2) * 2, w: small * 2, h: small * 2, u: SOLID,
    });
    // Cell 6: column 2, row 1, one px bigger.
    expect(qs[1]).toMatchObject({ x: Math.round(20 + 5 - (small + 1) / 2) * 2, y: Math.round(15 + 9 - (small + 1) / 2) * 2, w: (small + 1) * 2 });
    const twinkle = 0.75 + 0.25 * Math.sin(1.25 * 5 + hash3(2, 1, 3) * 40);
    expect(qs[1].word).toBe(words[grainLevel(0.9, twinkle)]);
  });
});

describe("blocks", () => {
  it("fill solid cells only, inset 1 CSS px", () => {
    const f = frameOf(3, 2, 8, 12, 1.5);
    const flag = Uint8Array.from([0, 1, 2, 0, 0, 1]);
    const fill = Uint32Array.from([0, 0xff0000, 0x00ff00, 0, 0, 0x0000ff]);
    const b = new QuadBatch();
    b.reserve(6);
    pushBlocks(b, f, flag, fill);
    const qs = quads(b);
    expect(qs).toHaveLength(2);
    expect(qs[0]).toMatchObject({ x: 9 * 1.5, y: 1.5, w: 7 * 1.5, h: 11 * 1.5, u: SOLID, rgba: [255, 0, 0, 255] });
    expect(qs[1]).toMatchObject({ x: 17 * 1.5, y: 13 * 1.5, rgba: [0, 0, 255, 255] });
  });
});

describe("grid", () => {
  it("one 1 device px line per cell edge, where paintGrid strokes it", () => {
    const f = frameOf(10, 4, 7, 10, 1.25);
    const b = new QuadBatch();
    b.reserve(100);
    pushGrid(b, f, 66, 38, rgbaWord(1, 2, 3, 4));
    const qs = quads(b);
    const vertical = qs.filter((q) => q.w === 1);
    const horizontal = qs.filter((q) => q.h === 1);
    const DW = Math.round(66 * 1.25);
    const DH = Math.round(38 * 1.25);
    // c = 0 … ceil(66 / 7) = 10, every one on the canvas.
    expect(vertical.map((q) => q.x)).toEqual(Array.from({ length: 11 }, (_, c) => Math.round(c * 7 * 1.25)).filter((x) => x < DW));
    expect(vertical.every((q) => q.y === 0 && q.h === DH)).toBe(true);
    expect(horizontal.map((q) => q.y)).toEqual([0, 13, 25, 38].filter((y) => y < DH));
    expect(horizontal.every((q) => q.x === 0 && q.w === DW)).toBe(true);
  });
});

describe("glyph atlas", () => {
  it("slots are a padded cell in device px, sixteen to a row", () => {
    const g = atlasGeometry(10, 15, 2);
    expect(g).toEqual({ pad: 4, slotW: 28, slotH: 38 });
    expect(slotOrigin(0, g)).toEqual({ u: 0, v: 0 });
    expect(slotOrigin(17, g)).toEqual({ u: 28, v: 38 });
    expect(atlasGeometry(7, 10, 1.25)).toEqual({ pad: 3, slotW: 9 + 6, slotH: 13 + 6 });
  });

  it("rows double as slots run out", () => {
    expect(atlasRows(1)).toBe(8);
    expect(atlasRows(8 * ATLAS_COLS)).toBe(8);
    expect(atlasRows(8 * ATLAS_COLS + 1)).toBe(16);
    expect(atlasRows(40 * ATLAS_COLS)).toBe(64);
  });

  it("cell origins: whole px plus quarter-px phases", () => {
    expect(cellOrigins(4, 10, 2)).toEqual({ px: Int32Array.from([0, 20, 40, 60]), phase: new Uint8Array(4) });
    const o = cellOrigins(4, 5, 1.5);
    expect(Array.from(o.px)).toEqual([0, 7, 15, 22]);
    expect(Array.from(o.phase)).toEqual([0, 2, 0, 2]);
    // 1.1 × 7 = 7.7 → 7¾.
    expect(Array.from(cellOrigins(2, 7, 1.1).phase)).toEqual([0, 3]);
  });

  it("glyph quads: the cell's slot at its whole pixel, its variant by phase, new glyphs added once", () => {
    const cols = 3;
    const f = frameOf(cols, 2, 5, 7, 1.5);
    const g = atlasGeometry(5, 7, 1.5);
    const flag = Uint8Array.from([2, 1, 0, 0, 2, 2]);
    const color = Uint32Array.from([0x010203, 0x040506, 0, 0, 0x070809, 0x0a0b0c]);
    const glyph = Uint16Array.from([65, 66, 0, 0, 65, 9679]);
    const slots: (Int16Array | null)[] = new Array(PHASES * PHASES).fill(null);
    const added: [number, number][] = [];
    let next = 1;
    const missing = (code: number, variant: number) => {
      added.push([code, variant]);
      const table = (slots[variant] ??= new Int16Array(65536).fill(-1));
      return (table[code] = next++);
    };
    const b = new QuadBatch();
    b.reserve(6);
    pushGlyphs(b, f, g, flag, color, glyph, slots, missing);
    const qs = quads(b);
    expect(qs).toHaveLength(4);
    // Column 1 starts 7.5 device px in (phase 2), column 2 at 15 (phase 0), row 1 at 10.5 (phase 2).
    expect(added).toEqual([[65, 0], [66, 2 * PHASES], [65, 2 * PHASES + 2], [9679, 2]]);
    expect(qs[0]).toMatchObject({ x: -g.pad, y: -g.pad, w: g.slotW, h: g.slotH, u: g.slotW, v: 0, rgba: [1, 2, 3, 255] });
    expect(qs[1]).toMatchObject({ x: 7 - g.pad, y: -g.pad, u: 2 * g.slotW });
    expect(qs[2]).toMatchObject({ x: 7 - g.pad, y: 10 - g.pad, u: 3 * g.slotW, rgba: [7, 8, 9, 255] });
    // The same glyph in the same variant takes the same slot without being added again.
    b.count = 0;
    pushGlyphs(b, f, g, flag, color, glyph, slots, missing);
    expect(added).toHaveLength(4);
  });
});

/** CellRenderer with its cell buffers in reach, for packing a real frame. */
class OpenCells extends CellRenderer {
  get cells() {
    return { flag: this.cellFlag, fill: this.cellFill, color: this.cellColor, glyph: this.cellGlyph, energy: this.layers[0].energy };
  }
}

describe("a whole frame", () => {
  it("packs one quad per grid line, grain, solid cell and glyph", () => {
    const animal: Animal<any> = ANIMALS.koi;
    const tuning = { ...animal.defaults } as Tuning;
    const flock = new Flock(animal, tuning);
    flock.resize(960, 600);
    const r = new OpenCells(tuning);
    r.setAnimal(animal, tuning);
    r.resizeCells(120, 50, 8, 12);
    for (let i = 0; i < 90; i++) {
      flock.step(1 / 60);
      r.draw(flock, 1 / 60);
    }
    const { flag, fill, color, glyph, energy } = r.cells;
    const f = frameOf(120, 50, 8, 12, 1);
    const b = new QuadBatch();
    b.reserve(f.cells * 3 + 200);
    pushGrid(b, f, 960, 600, gridWord([255, 255, 255, 0.055], 1));
    const gridQuads = b.count;
    expect(gridQuads).toBe(120 + 50);
    pushGrains(b, f, energy, flag, twinklePhases(120, 50), flock.time, grainWords([10, 20, 30], 0.85));
    const grains = b.count - gridQuads;
    pushBlocks(b, f, flag, fill);
    const blocks = b.count - gridQuads - grains;
    const slots: (Int16Array | null)[] = new Array(PHASES * PHASES).fill(null);
    let next = 1;
    pushGlyphs(b, f, atlasGeometry(8, 12, 1), flag, color, glyph, slots, (code, v) => ((slots[v] ??= new Int16Array(65536).fill(-1))[code] = next++));
    const glyphs = b.count - gridQuads - grains - blocks;

    let solid = 0;
    let drawn = 0;
    let lit = 0;
    for (let i = 0; i < f.cells; i++) {
      if (flag[i] === 1) solid++;
      if (flag[i]) drawn++;
      if (energy[i] >= 0.12 && flag[i] !== 1) lit++;
    }
    expect(solid).toBeGreaterThan(10);
    expect(blocks).toBe(solid);
    expect(glyphs).toBe(drawn);
    expect(grains).toBe(lit);
    // Every glyph's quad is tinted with its cell's colour.
    const last = b.read(b.count - 1);
    let i = f.cells - 1;
    while (!flag[i]) i--;
    expect(last.word).toBe(opaqueWord(color[i]));
  });
});

describe("WebGLRenderer", () => {
  it("is not supported without a DOM", () => {
    expect(WebGLRenderer.supported()).toBe(false);
  });
});
