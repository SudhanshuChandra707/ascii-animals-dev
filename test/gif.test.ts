import { describe, expect, it } from "vitest";
import { GifEncoder, encodeLzw, quantize } from "../src/gif";

// ── A small GIF decoder, enough to check the encoder against ──────────────────────────────────

/** Decode a GIF LZW code stream; also counts clear codes. */
function decodeLzw(data: Uint8Array, minCodeSize: number, count: number) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const out = new Uint8Array(count);
  let pos = 0;
  let clears = 0;
  let sawEoi = false;
  // Each code: its prefix code and its last index; first[] is its first index.
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const first = new Uint8Array(4096);
  const length = new Int32Array(4096);
  for (let c = 0; c < clear; c++) {
    suffix[c] = first[c] = c;
    length[c] = 1;
    prefix[c] = -1;
  }
  let width = minCodeSize + 1;
  let next = eoi + 1;
  let prev = -1;
  let bitPos = 0;
  const read = () => {
    let code = 0;
    for (let i = 0; i < width; i++, bitPos++) {
      if (bitPos >> 3 >= data.length) throw new Error("LZW ran out of data");
      code |= ((data[bitPos >> 3] >> (bitPos & 7)) & 1) << i;
    }
    return code;
  };
  const write = (code: number) => {
    const n = length[code];
    if (pos + n > count) throw new Error("LZW gave too many indices");
    for (let p = pos + n - 1, c = code; c >= 0; c = prefix[c], p--) out[p] = suffix[c];
    pos += n;
  };
  for (;;) {
    const code = read();
    if (code === clear) {
      clears++;
      width = minCodeSize + 1;
      next = eoi + 1;
      prev = -1;
      continue;
    }
    if (code === eoi) {
      sawEoi = true;
      break;
    }
    if (prev < 0) {
      if (code >= clear) throw new Error(`bad first code ${code}`);
      write(code);
      prev = code;
      continue;
    }
    if (code > next) throw new Error(`code ${code} beyond the table (${next})`);
    const k = code < next ? first[code] : first[prev];
    if (next < 4096) {
      prefix[next] = prev;
      suffix[next] = k;
      first[next] = first[prev];
      length[next] = length[prev] + 1;
      next++;
      if (next === 1 << width && width < 12) width++;
    }
    write(code);
    prev = code;
  }
  return { indices: out.subarray(0, pos), clears, sawEoi };
}

interface Frame {
  delayCs: number;
  disposal: number;
  left: number;
  top: number;
  width: number;
  height: number;
  indices: Uint8Array;
  clears: number;
  blockSizes: number[];
}

function parseGif(bytes: Uint8Array) {
  let p = 0;
  const u8 = () => bytes[p++];
  const u16 = () => bytes[p++] | (bytes[p++] << 8);
  const ascii = (n: number) => String.fromCharCode(...bytes.subarray(p, (p += n)));
  const blocks = () => {
    const sizes: number[] = [];
    const parts: number[] = [];
    for (let n = u8(); n !== 0; n = u8()) {
      sizes.push(n);
      for (let i = 0; i < n; i++) parts.push(u8());
    }
    return { data: Uint8Array.from(parts), sizes };
  };

  const signature = ascii(6);
  const width = u16();
  const height = u16();
  const packed = u8();
  const background = u8();
  const aspect = u8();
  const hasTable = (packed & 0x80) !== 0;
  const tableSize = 2 << (packed & 7);
  const table = hasTable ? bytes.slice(p, (p += tableSize * 3)) : new Uint8Array(0);
  let loop: number | null = null;
  const frames: Frame[] = [];
  let gce = { delayCs: 0, disposal: 0 };
  let trailer = false;
  while (p < bytes.length) {
    const kind = u8();
    if (kind === 0x3b) {
      trailer = p === bytes.length;
      break;
    }
    if (kind === 0x21) {
      const label = u8();
      if (label === 0xf9) {
        expect(u8()).toBe(4);
        const flags = u8();
        gce = { delayCs: u16(), disposal: (flags >> 2) & 7 };
        expect(flags & 1).toBe(0); // no transparency
        u8();
        expect(u8()).toBe(0);
      } else if (label === 0xff) {
        expect(u8()).toBe(11);
        const app = ascii(11);
        const { data } = blocks();
        if (app === "NETSCAPE2.0") loop = data[1] | (data[2] << 8);
      } else blocks();
    } else if (kind === 0x2c) {
      const left = u16();
      const top = u16();
      const w = u16();
      const h = u16();
      expect(u8() & 0x80).toBe(0); // no local table
      const minCodeSize = u8();
      const { data, sizes } = blocks();
      const { indices, clears, sawEoi } = decodeLzw(data, minCodeSize, w * h);
      expect(sawEoi).toBe(true);
      expect(indices.length).toBe(w * h);
      frames.push({ ...gce, left, top, width: w, height: h, indices, clears, blockSizes: sizes });
    } else throw new Error(`unknown block 0x${kind.toString(16)} at ${p - 1}`);
  }

  /** Every frame drawn over the ones before (disposal "do not dispose"), as RGB per pixel. */
  const composite = () => {
    const canvas = new Uint8Array(width * height);
    return frames.map((f) => {
      for (let y = 0; y < f.height; y++) {
        for (let x = 0; x < f.width; x++) canvas[(f.top + y) * width + f.left + x] = f.indices[y * f.width + x];
      }
      const rgb = new Uint8Array(width * height * 3);
      for (let i = 0; i < width * height; i++) rgb.set(table.subarray(canvas[i] * 3, canvas[i] * 3 + 3), i * 3);
      return rgb;
    });
  };
  return { signature, width, height, packed, background, aspect, tableSize, table, loop, frames, trailer, composite };
}

// ── Synthetic frames ──────────────────────────────────────────────────────────────────────────

type RGB = [number, number, number];

function solid(w: number, h: number, [r, g, b]: RGB) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([r, g, b, 255], i * 4);
  return px;
}

/** RGB of each pixel of an RGBA frame, to compare with a decoded frame. */
function rgbOf(rgba: Uint8ClampedArray) {
  const rgb = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0; i < rgba.length / 4; i++) rgb.set(rgba.subarray(i * 4, i * 4 + 3), i * 3);
  return rgb;
}

/** A seeded random number generator, so failures repeat. */
function rng(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

const BG: RGB = [11, 14, 22];
const INKS: RGB[] = [
  [240, 200, 90],
  [120, 200, 255],
  [255, 120, 160],
  [140, 230, 150],
];

/**
 * Something like the engine's output: a flat background with glyph-sized blocks of ink scattered
 * over it. With `blend`, glyph edges are anti-aliased (ink faded into the background), which
 * brings in hundreds of in-between colours.
 */
function asciiLike(w: number, h: number, seed: number, blend: boolean) {
  const px = solid(w, h, BG);
  const random = rng(seed);
  const cells = Math.floor((w * h) / 600);
  for (let n = 0; n < cells; n++) {
    const ink = INKS[Math.floor(random() * INKS.length)];
    const cx = Math.floor(random() * (w - 8));
    const cy = Math.floor(random() * (h - 14));
    for (let y = 0; y < 14; y++) {
      for (let x = 0; x < 8; x++) {
        // Strokes of a glyph: a few columns and rows of solid ink, softer at their edges.
        const core = (x === 3 || x === 4 || y === 6 || y === 7) && random() < 0.9;
        const edge = blend && !core && (x === 2 || x === 5 || y === 5 || y === 8);
        if (!core && !edge) continue;
        const a = core ? 1 : 0.15 + random() * 0.7;
        const i = ((cy + y) * w + cx + x) * 4;
        for (let c = 0; c < 3; c++) px[i + c] = Math.round(BG[c] + (ink[c] - BG[c]) * a);
      }
    }
  }
  return px;
}

describe("encodeLzw", () => {
  it("round-trips random indices at every code size", () => {
    const random = rng(7);
    for (let bits = 2; bits <= 8; bits++) {
      for (const n of [0, 1, 2, 3, 100, 5000]) {
        const indices = Uint8Array.from({ length: n }, () => Math.floor(random() * (1 << bits)));
        const { indices: back, sawEoi } = decodeLzw(encodeLzw(indices, bits), bits, n);
        expect(sawEoi).toBe(true);
        expect(back).toEqual(indices);
      }
    }
  });

  it("starts over with a clear code when the 4096-code table fills", () => {
    const random = rng(3);
    const indices = Uint8Array.from({ length: 300 * 300 }, () => Math.floor(random() * 256));
    const { indices: back, clears } = decodeLzw(encodeLzw(indices, 8), 8, indices.length);
    expect(back).toEqual(indices);
    expect(clears).toBeGreaterThan(5);
  });

  it("packs long runs into a few codes", () => {
    const run = new Uint8Array(100_000).fill(1);
    const data = encodeLzw(run, 2);
    expect(data.length).toBeLessThan(1200);
    expect(decodeLzw(data, 2, run.length).indices).toEqual(run);
  });

  it("rejects a bad code size", () => {
    expect(() => encodeLzw(new Uint8Array(4), 1)).toThrow(RangeError);
    expect(() => encodeLzw(new Uint8Array(4), 9)).toThrow(RangeError);
  });
});

describe("quantize", () => {
  it("is exact for a few colours", () => {
    const frames = [solid(4, 4, BG), solid(4, 4, INKS[0]), solid(4, 4, INKS[1])];
    const q = quantize(frames);
    expect(q.exact).toBe(true);
    expect(q.size).toBe(3);
    for (const c of [BG, INKS[0], INKS[1]]) {
      const i = q.indexOf(...c);
      expect([...q.palette.subarray(i * 3, i * 3 + 3)]).toEqual(c);
    }
  });

  it("keeps the background and strong inks exact when it has to reduce", () => {
    const frames = [asciiLike(320, 200, 1, true), asciiLike(320, 200, 2, true)];
    const q = quantize(frames, 32);
    expect(q.exact).toBe(false);
    expect(q.size).toBe(32);
    for (const c of [BG, ...INKS]) {
      const i = q.indexOf(...c);
      expect([...q.palette.subarray(i * 3, i * 3 + 3)]).toEqual(c);
    }
  });

  it("stays close on a smooth gradient", () => {
    const w = 128;
    const px = new Uint8ClampedArray(w * w * 4);
    for (let y = 0; y < w; y++) {
      for (let x = 0; x < w; x++) px.set([x * 2, y * 2, 255 - x - y, 255], (y * w + x) * 4);
    }
    const q = quantize(px);
    expect(q.exact).toBe(false);
    expect(q.size).toBeLessThanOrEqual(256);
    let worst = 0;
    for (let i = 0; i < w * w; i++) {
      const e = q.indexOf(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(q.palette[e * 3 + c] - px[i * 4 + c]));
    }
    expect(worst).toBeLessThanOrEqual(24);
  });

  it("rejects a bad colour count", () => {
    expect(() => quantize(solid(2, 2, BG), 1)).toThrow(RangeError);
    expect(() => quantize(solid(2, 2, BG), 257)).toThrow(RangeError);
  });
});

describe("GifEncoder", () => {
  it("writes a GIF89a with a looping extension, delays and a trailer", () => {
    const gif = new GifEncoder(5, 3, { delayMs: 50 });
    gif.addFrame(solid(5, 3, BG));
    gif.addFrame(solid(5, 3, INKS[0]), 120);
    gif.addFrame(solid(5, 3, INKS[1]), 1);
    const bytes = gif.finish();
    const g = parseGif(bytes);
    expect(g.signature).toBe("GIF89a");
    expect([g.width, g.height]).toEqual([5, 3]);
    expect(g.packed & 0x80).toBe(0x80); // global colour table
    expect(g.loop).toBe(0); // forever
    expect(g.trailer).toBe(true);
    expect(bytes[bytes.length - 1]).toBe(0x3b);
    expect(g.frames.map((f) => f.delayCs)).toEqual([5, 12, 2]); // 1 ms is raised to 20 ms
    expect(g.frames.every((f) => f.disposal === 1)).toBe(true);
    expect(gif.frames).toBe(3);
  });

  it("leaves out the loop extension when asked to play once", () => {
    const gif = new GifEncoder(2, 2, { loop: false });
    gif.addFrame(solid(2, 2, BG));
    expect(parseGif(gif.finish()).loop).toBe(null);
  });

  it("round-trips solid, gradient and text-like frames exactly when they fit the palette", () => {
    const w = 48;
    const h = 32;
    const gradient = new Uint8ClampedArray(w * h * 4);
    // 12 × 16 steps of distinct colours: with the background and inks, 200-odd colours in all.
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) gradient.set([(x >> 2) * 20, (y >> 1) * 16, 200, 255], (y * w + x) * 4);
    }
    const frames = [solid(w, h, BG), solid(w, h, INKS[2]), gradient, asciiLike(w, h, 5, false), asciiLike(w, h, 6, false)];
    const gif = new GifEncoder(w, h, { delayMs: 40 });
    for (const f of frames) gif.addFrame(f);
    const g = parseGif(gif.finish());
    expect(g.frames).toHaveLength(frames.length);
    g.composite().forEach((rgb, i) => expect(rgb).toEqual(rgbOf(frames[i])));
  });

  it("decodes close to the input past 256 colours, with the background and inks exact", () => {
    const w = 160;
    const h = 100;
    const frames = [asciiLike(w, h, 11, true), asciiLike(w, h, 12, true), asciiLike(w, h, 13, true)];
    // A gradient strip along the top brings in a few thousand colours.
    for (const f of frames) {
      for (let y = 0; y < 10; y++) for (let x = 0; x < w; x++) f.set([x, y * 25, (x * 3) & 255, 255], (y * w + x) * 4);
    }
    const gif = new GifEncoder(w, h);
    for (const f of frames) gif.addFrame(f);
    const g = parseGif(gif.finish());
    expect(g.tableSize).toBe(256);
    g.composite().forEach((rgb, i) => {
      const src = rgbOf(frames[i]);
      let worst = 0;
      for (let p = 0; p < src.length; p++) {
        const isPlain = [BG, ...INKS].some((c) => c[0] === src[p - (p % 3)] && c[1] === src[p - (p % 3) + 1] && c[2] === src[p - (p % 3) + 2]);
        if (isPlain) expect(rgb[p]).toBe(src[p]);
        worst = Math.max(worst, Math.abs(rgb[p] - src[p]));
      }
      expect(worst).toBeLessThanOrEqual(32);
    });
  });

  it("crops each frame to what changed, and splits big images into 255-byte sub-blocks", () => {
    const random = rng(9);
    const w = 200;
    const h = 120;
    const a = new Uint8ClampedArray(w * h * 4);
    // Noise over 256 colours: incompressible, so the first frame needs many sub-blocks and resets.
    const colors = Array.from({ length: 256 }, (_, i) => [i, (i * 37) & 255, (i * 91) & 255]);
    for (let i = 0; i < w * h; i++) a.set([...colors[Math.floor(random() * 256)], 255], i * 4);
    const b = a.slice();
    b.set([...colors[0], 255], (50 * w + 30) * 4);
    b.set([...colors[1], 255], (60 * w + 90) * 4);
    const gif = new GifEncoder(w, h);
    gif.addFrame(a);
    gif.addFrame(b);
    gif.addFrame(b);
    const g = parseGif(gif.finish());
    const [first, second, third] = g.frames;
    expect(first.clears).toBeGreaterThan(1);
    expect(first.blockSizes.length).toBeGreaterThan(10);
    expect(first.blockSizes.slice(0, -1).every((n) => n === 255)).toBe(true);
    expect(first.blockSizes.every((n) => n >= 1 && n <= 255)).toBe(true);
    expect([second.left, second.top, second.width, second.height]).toEqual([30, 50, 61, 11]);
    expect([third.width, third.height]).toEqual([1, 1]); // nothing changed
    const [ra, rb, rc] = g.composite();
    expect(ra).toEqual(rgbOf(a));
    expect(rb).toEqual(rgbOf(b));
    expect(rc).toEqual(rgbOf(b));
  });

  it("pads the colour table to a power of two", () => {
    const tableFor = (n: number) => {
      const gif = new GifEncoder(n, 1);
      const px = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) px.set([i * 10, 0, 0, 255], i * 4);
      gif.addFrame(px);
      const g = parseGif(gif.finish());
      expect(g.composite()[0]).toEqual(rgbOf(px));
      return g.tableSize;
    };
    expect([1, 2, 3, 4, 5, 9, 17].map(tableFor)).toEqual([2, 2, 4, 4, 8, 16, 32]);
  });

  it("encodes a 1-colour and a 2-colour image", () => {
    const one = new GifEncoder(7, 5);
    one.addFrame(solid(7, 5, INKS[3]));
    const g1 = parseGif(one.finish());
    expect(g1.tableSize).toBe(2);
    expect(g1.composite()[0]).toEqual(rgbOf(solid(7, 5, INKS[3])));

    const px = solid(7, 5, BG);
    for (let i = 0; i < 35; i += 3) px.set([...INKS[0], 255], i * 4);
    const two = new GifEncoder(7, 5);
    two.addFrame(px);
    const g2 = parseGif(two.finish());
    expect(g2.tableSize).toBe(2);
    expect(g2.composite()[0]).toEqual(rgbOf(px));
  });

  it("honours maxColors", () => {
    const gif = new GifEncoder(48, 32, { maxColors: 16 });
    gif.addFrame(asciiLike(48, 32, 4, true));
    const g = parseGif(gif.finish());
    expect(g.tableSize).toBe(16);
    expect(Math.max(...g.frames[0].indices)).toBeLessThan(16);
  });

  it("throws on a frame of the wrong size, no frames, or bad options", () => {
    const gif = new GifEncoder(4, 4);
    expect(() => gif.addFrame(new Uint8ClampedArray(4 * 4 * 3))).toThrow(RangeError);
    expect(() => gif.addFrame(new Uint8ClampedArray(5 * 4 * 4))).toThrow(RangeError);
    expect(() => gif.finish()).toThrow();
    expect(() => new GifEncoder(0, 4)).toThrow(RangeError);
    expect(() => new GifEncoder(4.5, 4)).toThrow(RangeError);
    expect(() => new GifEncoder(4, 4, { maxColors: 300 })).toThrow(RangeError);
  });

  it("encodes a few seconds of a big screen in reasonable time", () => {
    const w = 640;
    const h = 400;
    const frames = Array.from({ length: 12 }, (_, i) => asciiLike(w, h, 100 + i, true));
    const start = performance.now();
    const gif = new GifEncoder(w, h, { delayMs: 80 });
    for (const f of frames) gif.addFrame(f);
    const bytes = gif.finish();
    const ms = performance.now() - start;
    expect(parseGif(bytes).frames).toHaveLength(12);
    // Generous, so a slow machine doesn't fail it: about 0.2 s on a laptop.
    expect(ms).toBeLessThan(5000);
  });
});
