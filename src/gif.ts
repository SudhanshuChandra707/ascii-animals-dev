/**
 * Animated GIF (GIF89a) encoding with no dependencies and no DOM: it works on raw RGBA pixels, as
 * `getImageData` gives them, so it runs anywhere (a page, a worker, node).
 *
 *   const gif = new GifEncoder(640, 400, { delayMs: 80 });
 *   gif.addFrame(ctx.getImageData(0, 0, 640, 400).data);   // …once per frame
 *   const bytes = gif.finish();                            // the whole .gif file
 *
 * One palette serves the whole animation (a palette per frame makes colours flicker), so it has
 * to reflect every frame. addFrame doesn't keep the RGBA: it counts the frame's colours and keeps
 * a compact copy, and finish() builds the palette and encodes:
 *
 *   - While the animation has at most maxColors distinct colours (a flat background and a few
 *     dozen ink colours, say), each frame is kept as palette indices, 1 byte a pixel, and the
 *     palette is those colours exactly: the GIF is lossless.
 *   - Past that (anti-aliased glyph edges blend ink into the background), the frames already kept
 *     are rewritten as 15-bit colour keys (5 bits a channel, 2 bytes a pixel), and from then on
 *     every pixel feeds a 32768-bin histogram (run-length counted, so a flat background costs
 *     little). finish() reduces the histogram to a palette (see buildPalette) and maps each key
 *     to its nearest entry through a 32768-entry table.
 *
 * Frames are written with disposal "do not dispose", each cropped to the rectangle that changed
 * since the previous one, which keeps files of a mostly still background small. No transparency
 * and no dithering: dithering scatters noise round ASCII glyphs and makes the file bigger.
 */

/** RGBA pixels, 4 bytes each, rows top to bottom (as from `getImageData`). */
export type Pixels = Uint8ClampedArray | Uint8Array;

export interface GifOptions {
  /** Delay after each frame, ms (default 100). Rounded to centiseconds; at least 20 ms, as
   * browsers slow anything shorter down to 100 ms. */
  delayMs?: number;
  /** Loop forever (default true, through a NETSCAPE2.0 extension); false plays it once. */
  loop?: boolean;
  /** Most colours in the palette, 2–256 (default 256). */
  maxColors?: number;
}

/** A palette for a set of frames, and the way to map colours onto it. */
export interface Quantized {
  /** r, g, b for each entry. */
  readonly palette: Uint8Array;
  /** Entries in the palette (palette.length / 3). */
  readonly size: number;
  /** True when the input had at most maxColors colours, each with an entry of its own. */
  readonly exact: boolean;
  /** Index of the entry for a colour (its own entry when exact, else the nearest). */
  indexOf(r: number, g: number, b: number): number;
}

/** Bins in the colour histogram: 5 bits a channel. */
const BINS = 1 << 15;
/** LZW codes are at most 12 bits, so its table holds 4096. */
const MAX_CODES = 4096;
/** Rounds of k-means that polish the median-cut palette. */
const REFINE_ROUNDS = 2;
/** A palette entry takes a bin's exact colour when that bin carries at least this share of the
 * entry's pixels (the background, a strong ink colour), rather than the blend of its bins. */
const SNAP_SHARE = 0.5;

/** The 15-bit histogram key of a colour. */
function keyOf(r: number, g: number, b: number) {
  return ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
}

/** Bits to index n entries (at least 1, as a GIF colour table has at least 2). */
function bitsFor(n: number) {
  let bits = 1;
  while (1 << bits < n) bits++;
  return bits;
}

function nearest(palette: Uint8Array, size: number, r: number, g: number, b: number) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0, j = 0; i < size; i++, j += 3) {
    const dr = palette[j] - r;
    const dg = palette[j + 1] - g;
    const db = palette[j + 2] - b;
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) {
      bestD = d;
      best = i;
      if (d === 0) break;
    }
  }
  return best;
}

/**
 * Counts the colours of a stream of frames (see the top of the file) and, when asked, keeps each
 * frame compactly: as palette indices while the colours are exact, else as 15-bit keys.
 */
class Collector {
  /** Exact colours (0xRRGGBB) in order of first sight, with pixel counts; null once there are
   * more than maxColors. */
  private colors: number[] | null = [];
  private counts: number[] = [];
  /** Open-addressed hash of the exact colours: colour + 1 (0: empty) → its index. */
  private slotColor = new Int32Array(1024);
  private slotIndex = new Uint16Array(1024);

  /** The histogram: pixels per bin, their channel sums, and a weighted majority vote for the
   * bin's most common exact colour. Only filled once the colours stop being exact. */
  private weight: Float64Array | null = null;
  private sumR!: Float64Array;
  private sumG!: Float64Array;
  private sumB!: Float64Array;
  private cand!: Int32Array;
  private votes!: Float64Array;

  /** Kept frames: indices (Uint8Array) while exact, keys (Uint16Array) after. */
  readonly frames: (Uint8Array | Uint16Array)[] = [];

  constructor(
    private readonly maxColors: number,
    private readonly keep: boolean,
  ) {}

  add(rgba: Pixels) {
    if (this.colors && this.addExact(rgba)) return;
    if (this.colors) this.spill();
    this.addKeys(rgba);
  }

  /** Index a frame against the exact colours; false (and nothing kept) if it brings too many. */
  private addExact(rgba: Pixels) {
    const colors = this.colors!;
    const { slotColor, slotIndex, maxColors } = this;
    const n = rgba.length >> 2;
    const out = this.keep ? new Uint8Array(n) : null;
    const frameCounts = new Float64Array(maxColors);
    let prev = -1;
    let index = 0;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const c = (rgba[j] << 16) | (rgba[j + 1] << 8) | rgba[j + 2];
      if (c !== prev) {
        prev = c;
        let slot = Math.imul(c, 0x9e3779b1) >>> 22;
        for (;;) {
          const held = slotColor[slot];
          if (held === c + 1) {
            index = slotIndex[slot];
            break;
          }
          if (held === 0) {
            if (colors.length === maxColors) return false;
            index = colors.length;
            colors.push(c);
            this.counts.push(0);
            slotColor[slot] = c + 1;
            slotIndex[slot] = index;
            break;
          }
          slot = (slot + 1) & 1023;
        }
      }
      frameCounts[index]++;
      if (out) out[i] = index;
    }
    for (let k = 0; k < colors.length; k++) this.counts[k] += frameCounts[k];
    if (out) this.frames.push(out);
    return true;
  }

  /** Too many colours for exact: move the counts into the histogram and the kept frames to keys. */
  private spill() {
    const colors = this.colors!;
    this.weight = new Float64Array(BINS);
    this.sumR = new Float64Array(BINS);
    this.sumG = new Float64Array(BINS);
    this.sumB = new Float64Array(BINS);
    this.cand = new Int32Array(BINS).fill(-1);
    this.votes = new Float64Array(BINS);
    const keys = new Uint16Array(colors.length);
    for (let k = 0; k < colors.length; k++) {
      const c = colors[k];
      keys[k] = keyOf(c >> 16, (c >> 8) & 255, c & 255);
      if (this.counts[k] > 0) this.count(c, this.counts[k]);
    }
    for (let f = 0; f < this.frames.length; f++) {
      const indices = this.frames[f];
      const out = new Uint16Array(indices.length);
      for (let i = 0; i < indices.length; i++) out[i] = keys[indices[i]];
      this.frames[f] = out;
    }
    this.colors = null;
  }

  private addKeys(rgba: Pixels) {
    const n = rgba.length >> 2;
    const out = this.keep ? new Uint16Array(n) : null;
    let prev = -1;
    let key = 0;
    let run = 0;
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const r = rgba[j];
      const g = rgba[j + 1];
      const b = rgba[j + 2];
      const c = (r << 16) | (g << 8) | b;
      if (c !== prev) {
        if (run > 0) this.count(prev, run);
        prev = c;
        run = 0;
        key = keyOf(r, g, b);
      }
      run++;
      if (out) out[i] = key;
    }
    if (run > 0) this.count(prev, run);
    if (out) this.frames.push(out);
  }

  /** Add a run of one colour to the histogram. */
  private count(c: number, run: number) {
    const r = c >> 16;
    const g = (c >> 8) & 255;
    const b = c & 255;
    const k = keyOf(r, g, b);
    this.weight![k] += run;
    this.sumR[k] += r * run;
    this.sumG[k] += g * run;
    this.sumB[k] += b * run;
    // Weighted Boyer–Moore vote: ends on the bin's majority colour whenever it has one.
    if (this.cand[k] === c) this.votes[k] += run;
    else if (this.votes[k] >= run) this.votes[k] -= run;
    else {
      this.cand[k] = c;
      this.votes[k] = run - this.votes[k];
    }
  }

  /** The palette, plus `map`: kept frame → palette indices. */
  result(): Quantized & { map(frame: Uint8Array | Uint16Array, out: Uint8Array): Uint8Array } {
    if (this.colors) {
      const colors = this.colors;
      const size = Math.max(1, colors.length);
      const palette = new Uint8Array(size * 3);
      colors.forEach((c, k) => palette.set([c >> 16, (c >> 8) & 255, c & 255], k * 3));
      const { slotColor, slotIndex } = this;
      return {
        palette,
        size,
        exact: true,
        indexOf(r, g, b) {
          const c = (r << 16) | (g << 8) | b;
          for (let slot = Math.imul(c, 0x9e3779b1) >>> 22; slotColor[slot] !== 0; slot = (slot + 1) & 1023) {
            if (slotColor[slot] === c + 1) return slotIndex[slot];
          }
          return nearest(palette, size, r, g, b);
        },
        map: (frame) => frame as Uint8Array,
      };
    }
    const { palette, size, keyMap } = buildPalette(this.histogram(), this.maxColors);
    const lookup = (key: number) => {
      let index = keyMap[key];
      if (index < 0) {
        // A bin no frame used: map its centre.
        index = keyMap[key] = nearest(palette, size, ((key >> 10) << 3) | 4, (((key >> 5) & 31) << 3) | 4, ((key & 31) << 3) | 4);
      }
      return index;
    };
    return {
      palette,
      size,
      exact: false,
      indexOf: (r, g, b) => lookup(keyOf(r, g, b)),
      map(frame, out) {
        for (let i = 0; i < frame.length; i++) {
          const index = keyMap[frame[i]];
          out[i] = index >= 0 ? index : lookup(frame[i]);
        }
        return out;
      },
    };
  }

  /** The bins in use, as parallel arrays. */
  private histogram(): Histogram {
    const weight = this.weight!;
    let m = 0;
    for (let k = 0; k < BINS; k++) if (weight[k] > 0) m++;
    const h: Histogram = {
      m,
      key: new Uint16Array(m),
      w: new Float64Array(m),
      r: new Float64Array(m),
      g: new Float64Array(m),
      b: new Float64Array(m),
      exact: new Int32Array(m),
    };
    for (let k = 0, i = 0; k < BINS; k++) {
      const w = weight[k];
      if (w === 0) continue;
      h.key[i] = k;
      h.w[i] = w;
      h.r[i] = this.sumR[k] / w;
      h.g[i] = this.sumG[k] / w;
      h.b[i] = this.sumB[k] / w;
      h.exact[i] = this.cand[k];
      i++;
    }
    return h;
  }
}

/** The bins in use: key, pixel count, mean colour and most common exact colour of each. */
interface Histogram {
  m: number;
  key: Uint16Array;
  w: Float64Array;
  r: Float64Array;
  g: Float64Array;
  b: Float64Array;
  exact: Int32Array;
}

/**
 * Reduce a histogram to at most maxColors entries.
 *
 * If there are no more bins than that, each bin is an entry. Otherwise a median cut: start with
 * one box of all the bins and keep splitting the box with the largest squared error, across its
 * widest channel at the cut that leaves the least error, until there are maxColors boxes. Error
 * rather than pixel count picks the box, so a small but distinct ink colour gets an entry of its
 * own while the background, however big, gets one. A couple of k-means rounds then polish the
 * entries, and an entry dominated by one bin snaps to that bin's exact colour, so the background
 * and the strong colours come out exact.
 *
 * Returns the palette and keyMap: histogram key → entry (-1 for bins not in the histogram).
 */
function buildPalette(h: Histogram, maxColors: number) {
  const { m, w, r, g, b } = h;
  const keyMap = new Int16Array(BINS).fill(-1);
  const toRgb = (c: number, out: Uint8Array, at: number) => {
    out[at] = c >> 16;
    out[at + 1] = (c >> 8) & 255;
    out[at + 2] = c & 255;
  };

  if (m <= maxColors) {
    const palette = new Uint8Array(m * 3);
    for (let i = 0; i < m; i++) {
      toRgb(h.exact[i], palette, i * 3);
      keyMap[h.key[i]] = i;
    }
    return { palette, size: m, keyMap };
  }

  // Median cut over a permutation of the bins; each box is a range of it.
  const order = new Int32Array(m);
  for (let i = 0; i < m; i++) order[i] = i;
  const chans = [r, g, b];
  interface Box {
    start: number;
    end: number;
    sse: number;
  }
  const sseOf = (start: number, end: number) => {
    let sw = 0;
    let err = 0;
    const s = [0, 0, 0];
    const q = [0, 0, 0];
    for (let p = start; p < end; p++) {
      const i = order[p];
      sw += w[i];
      for (let c = 0; c < 3; c++) {
        const v = chans[c][i];
        s[c] += w[i] * v;
        q[c] += w[i] * v * v;
      }
    }
    for (let c = 0; c < 3; c++) err += q[c] - (s[c] * s[c]) / sw;
    return { sse: Math.max(0, err), s, q, sw };
  };
  const boxes: Box[] = [{ start: 0, end: m, sse: sseOf(0, m).sse }];
  const prefW = new Float64Array(m + 1);
  const prefS = [new Float64Array(m + 1), new Float64Array(m + 1), new Float64Array(m + 1)];
  const prefQ = [new Float64Array(m + 1), new Float64Array(m + 1), new Float64Array(m + 1)];
  while (boxes.length < maxColors) {
    let pick = -1;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i];
      if (box.end - box.start > 1 && box.sse > 0 && (pick < 0 || box.sse > boxes[pick].sse)) pick = i;
    }
    if (pick < 0) break;
    const box = boxes[pick];
    const { s, q, sw } = sseOf(box.start, box.end);
    // Split across the channel with the most spread.
    let axis = 0;
    let spread = -1;
    for (let c = 0; c < 3; c++) {
      const v = q[c] - (s[c] * s[c]) / sw;
      if (v > spread) {
        spread = v;
        axis = c;
      }
    }
    const along = chans[axis];
    order.subarray(box.start, box.end).sort((x, y) => along[x] - along[y]);
    // Prefix sums over the sorted box, then the cut with the least error either side.
    const n = box.end - box.start;
    for (let p = 0; p < n; p++) {
      const i = order[box.start + p];
      prefW[p + 1] = prefW[p] + w[i];
      for (let c = 0; c < 3; c++) {
        const v = chans[c][i];
        prefS[c][p + 1] = prefS[c][p] + w[i] * v;
        prefQ[c][p + 1] = prefQ[c][p] + w[i] * v * v;
      }
    }
    let cut = 1;
    let least = Infinity;
    for (let p = 1; p < n; p++) {
      const wl = prefW[p];
      const wr = prefW[n] - wl;
      let err = 0;
      for (let c = 0; c < 3; c++) {
        const sl = prefS[c][p];
        const sr = prefS[c][n] - sl;
        err += prefQ[c][n] - (sl * sl) / wl - (sr * sr) / wr;
      }
      if (err < least) {
        least = err;
        cut = p;
      }
    }
    const mid = box.start + cut;
    boxes[pick] = { start: box.start, end: mid, sse: sseOf(box.start, mid).sse };
    boxes.push({ start: mid, end: box.end, sse: sseOf(mid, box.end).sse });
  }

  // Entries start at each box's mean.
  const k = boxes.length;
  const cr = new Float64Array(k);
  const cg = new Float64Array(k);
  const cb = new Float64Array(k);
  const assign = new Int32Array(m);
  boxes.forEach((box, e) => {
    let sw = 0;
    for (let p = box.start; p < box.end; p++) {
      const i = order[p];
      assign[i] = e;
      sw += w[i];
      cr[e] += w[i] * r[i];
      cg[e] += w[i] * g[i];
      cb[e] += w[i] * b[i];
    }
    cr[e] /= sw;
    cg[e] /= sw;
    cb[e] /= sw;
  });

  const nearestEntry = (i: number) => {
    let best = 0;
    let bestD = Infinity;
    for (let e = 0; e < k; e++) {
      const dr = cr[e] - r[i];
      const dg = cg[e] - g[i];
      const db = cb[e] - b[i];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    return best;
  };
  const sw = new Float64Array(k);
  const sr = new Float64Array(k);
  const sg = new Float64Array(k);
  const sb = new Float64Array(k);
  for (let round = 0; round < REFINE_ROUNDS; round++) {
    sw.fill(0);
    sr.fill(0);
    sg.fill(0);
    sb.fill(0);
    for (let i = 0; i < m; i++) {
      const e = (assign[i] = nearestEntry(i));
      sw[e] += w[i];
      sr[e] += w[i] * r[i];
      sg[e] += w[i] * g[i];
      sb[e] += w[i] * b[i];
    }
    for (let e = 0; e < k; e++) {
      if (sw[e] === 0) continue; // an empty entry keeps its colour
      cr[e] = sr[e] / sw[e];
      cg[e] = sg[e] / sw[e];
      cb[e] = sb[e] / sw[e];
    }
  }

  // Snap entries dominated by one bin to its exact colour; round the rest.
  const heaviest = new Int32Array(k).fill(-1);
  for (let i = 0; i < m; i++) {
    const e = assign[i];
    if (heaviest[e] < 0 || w[i] > w[heaviest[e]]) heaviest[e] = i;
  }
  const palette = new Uint8Array(k * 3);
  for (let e = 0; e < k; e++) {
    const top = heaviest[e];
    if (top >= 0 && w[top] >= SNAP_SHARE * sw[e]) {
      toRgb(h.exact[top], palette, e * 3);
    } else {
      palette[e * 3] = Math.round(cr[e]);
      palette[e * 3 + 1] = Math.round(cg[e]);
      palette[e * 3 + 2] = Math.round(cb[e]);
    }
  }
  // Each bin goes to the entry nearest its mean colour (snapping may have moved some entries).
  for (let i = 0; i < m; i++) keyMap[h.key[i]] = nearest(palette, k, r[i], g[i], b[i]);
  return { palette, size: k, keyMap };
}

/**
 * A palette (at most maxColors entries) for one RGBA frame or several. Exact when they hold at
 * most maxColors colours; otherwise reduced as described at buildPalette.
 */
export function quantize(frames: Pixels | readonly Pixels[], maxColors = 256): Quantized {
  checkMaxColors(maxColors);
  const collector = new Collector(maxColors, false);
  for (const frame of isPixels(frames) ? [frames] : frames) collector.add(frame);
  const { palette, size, exact, indexOf } = collector.result();
  return { palette, size, exact, indexOf };
}

function isPixels(x: Pixels | readonly Pixels[]): x is Pixels {
  return x instanceof Uint8Array || x instanceof Uint8ClampedArray;
}

function checkMaxColors(maxColors: number) {
  if (!Number.isInteger(maxColors) || maxColors < 2 || maxColors > 256) {
    throw new RangeError(`maxColors must be a whole number from 2 to 256, not ${maxColors}`);
  }
}

/** LZW table, shared between calls: entry (prefix << 8 | next index) → stamp << 12 | code. The
 * stamp (below 2^19, so it stays a positive int32) changes at each reset, which empties the table without clearing 4 MB. */
let lzwTable: Uint32Array | null = null;
let lzwStamp = 0;

/**
 * GIF's LZW: compress palette indices (each below 2^minCodeSize) into the variable-width code
 * stream, packed least significant bit first. Codes start minCodeSize + 1 bits wide and grow to
 * 12; the stream opens with a clear code, emits another and starts over when the table fills
 * (4096 codes), and closes with end-of-information. Returns the raw stream, not yet cut into
 * sub-blocks.
 */
export function encodeLzw(indices: Uint8Array, minCodeSize: number): Uint8Array {
  if (!Number.isInteger(minCodeSize) || minCodeSize < 2 || minCodeSize > 8) {
    throw new RangeError(`minCodeSize must be 2–8, not ${minCodeSize}`);
  }
  const n = indices.length;
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  // Worst case: a 12-bit code per index, plus the clears.
  const out = new Uint8Array(Math.ceil(((n + n / (MAX_CODES - eoi - 1) + 4) * 12) / 8) + 4);
  let pos = 0;
  let acc = 0; // bits waiting to be written, lowest first
  let bits = 0;
  let width = minCodeSize + 1;
  let next = eoi + 1;

  const table = (lzwTable ??= new Uint32Array(MAX_CODES << 8));
  if (++lzwStamp >= 1 << 19) {
    table.fill(0);
    lzwStamp = 1;
  }
  let stamp = lzwStamp << 12;

  const emit = (code: number) => {
    acc |= code << bits;
    bits += width;
    while (bits >= 8) {
      out[pos++] = acc & 255;
      acc >>>= 8;
      bits -= 8;
    }
  };

  emit(clear);
  if (n > 0) {
    const mask = clear - 1;
    let prefix = indices[0] & mask;
    for (let i = 1; i < n; i++) {
      const k = indices[i] & mask;
      const entry = (prefix << 8) | k;
      const held = table[entry];
      if ((held & ~4095) === stamp) {
        prefix = held & 4095;
        continue;
      }
      emit(prefix);
      if (next === MAX_CODES) {
        // Table full: start over.
        emit(clear);
        width = minCodeSize + 1;
        next = eoi + 1;
        if (++lzwStamp >= 1 << 19) {
          table.fill(0);
          lzwStamp = 1;
        }
        stamp = lzwStamp << 12;
      } else {
        if (next >= 1 << width) width++;
        table[entry] = stamp | next++;
      }
      prefix = k;
    }
    emit(prefix);
  }
  emit(eoi);
  if (bits > 0) out[pos++] = acc & 255;
  return out.slice(0, pos);
}

/** A growing byte buffer. */
class Bytes {
  buf = new Uint8Array(1 << 16);
  length = 0;

  private room(n: number) {
    if (this.length + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.length + n) size *= 2;
    const buf = new Uint8Array(size);
    buf.set(this.buf.subarray(0, this.length));
    this.buf = buf;
  }

  byte(...values: number[]) {
    this.room(values.length);
    for (const v of values) this.buf[this.length++] = v;
  }

  /** Little-endian 16-bit. */
  word(v: number) {
    this.byte(v & 255, (v >> 8) & 255);
  }

  ascii(s: string) {
    for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i));
  }

  bytes(data: Uint8Array) {
    this.room(data.length);
    this.buf.set(data, this.length);
    this.length += data.length;
  }

  /** Data as sub-blocks (a length byte, then up to 255 bytes), then the 0 terminator. */
  subBlocks(data: Uint8Array) {
    this.room(data.length + Math.ceil(data.length / 255) + 1);
    for (let at = 0; at < data.length; at += 255) {
      const end = Math.min(at + 255, data.length);
      this.buf[this.length++] = end - at;
      this.buf.set(data.subarray(at, end), this.length);
      this.length += end - at;
    }
    this.buf[this.length++] = 0;
  }

  done() {
    return this.buf.slice(0, this.length);
  }
}

/** The rectangle of a frame that differs from the one before it, or null when none does. */
function changed(prev: Uint8Array, cur: Uint8Array, width: number, height: number) {
  let top = 0;
  let bottom = height - 1;
  const rowDiffers = (y: number) => {
    for (let i = y * width, end = i + width; i < end; i++) if (prev[i] !== cur[i]) return true;
    return false;
  };
  while (top < height && !rowDiffers(top)) top++;
  if (top === height) return null;
  while (!rowDiffers(bottom)) bottom--;
  let left = width - 1;
  let right = 0;
  for (let y = top; y <= bottom; y++) {
    const row = y * width;
    for (let x = 0; x < left; x++) {
      if (prev[row + x] !== cur[row + x]) {
        left = x;
        break;
      }
    }
    for (let x = width - 1; x > right; x--) {
      if (prev[row + x] !== cur[row + x]) {
        right = x;
        break;
      }
    }
  }
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/**
 * Builds an animated GIF from RGBA frames: addFrame each, then finish() for the file. Frames
 * are kept compactly (1–2 bytes a pixel, see the top of the file) until finish().
 */
export class GifEncoder {
  readonly width: number;
  readonly height: number;
  readonly delayMs: number;
  readonly loop: boolean;
  readonly maxColors: number;
  private readonly collector: Collector;
  private readonly delays: number[] = [];

  constructor(width: number, height: number, opts: GifOptions = {}) {
    for (const [name, v] of [
      ["width", width],
      ["height", height],
    ] as const) {
      if (!Number.isInteger(v) || v < 1 || v > 65535) throw new RangeError(`GIF ${name} must be 1–65535, not ${v}`);
    }
    this.width = width;
    this.height = height;
    this.delayMs = opts.delayMs ?? 100;
    this.loop = opts.loop ?? true;
    this.maxColors = opts.maxColors ?? 256;
    checkMaxColors(this.maxColors);
    this.collector = new Collector(this.maxColors, true);
  }

  /** Frames added so far. */
  get frames() {
    return this.delays.length;
  }

  /** Add a frame of width × height RGBA pixels (alpha is ignored), shown for delayMs. */
  addFrame(rgba: Pixels, delayMs = this.delayMs) {
    const expected = this.width * this.height * 4;
    if (rgba.length !== expected) {
      throw new RangeError(`GIF frame must be ${this.width}×${this.height}×4 = ${expected} bytes, not ${rgba.length}`);
    }
    this.collector.add(rgba);
    this.delays.push(delayMs);
  }

  /** Encode everything added so far into a GIF file. */
  finish(): Uint8Array {
    if (this.delays.length === 0) throw new Error("GIF has no frames");
    const { width, height } = this;
    const quant = this.collector.result();
    const tableBits = bitsFor(quant.size);
    const minCodeSize = Math.max(2, tableBits);
    const out = new Bytes();

    // Header and logical screen descriptor, with a global colour table of 2^tableBits entries
    // (padded with black). Colour resolution 8 bits; background is entry 0; square pixels.
    out.ascii("GIF89a");
    out.word(width);
    out.word(height);
    out.byte(0x80 | (7 << 4) | (tableBits - 1), 0, 0);
    const table = new Uint8Array(3 << tableBits);
    table.set(quant.palette);
    out.bytes(table);

    // NETSCAPE2.0 application extension: loop count 0, forever.
    if (this.loop) {
      out.byte(0x21, 0xff, 11);
      out.ascii("NETSCAPE2.0");
      out.byte(3, 1);
      out.word(0);
      out.byte(0);
    }

    const pixels = width * height;
    let prev: Uint8Array | null = null;
    let cur = new Uint8Array(pixels);
    let spare = new Uint8Array(pixels);
    const crop = new Uint8Array(pixels);
    this.collector.frames.forEach((frame, f) => {
      const indices = quant.map(frame, cur);
      // Only the rectangle that changed (1 pixel when nothing did); the rest stays from before.
      const rect = prev ? (changed(prev, indices, width, height) ?? { left: 0, top: 0, width: 1, height: 1 }) : { left: 0, top: 0, width, height };
      let data = indices;
      if (rect.width !== width || rect.height !== height) {
        data = crop.subarray(0, rect.width * rect.height);
        for (let y = 0; y < rect.height; y++) {
          const from = (rect.top + y) * width + rect.left;
          data.set(indices.subarray(from, from + rect.width), y * rect.width);
        }
      }

      // Graphic control extension: disposal 1 (do not dispose), no transparency, the delay.
      const delay = Math.max(2, Math.min(65535, Math.round(this.delays[f] / 10)));
      out.byte(0x21, 0xf9, 4, 1 << 2);
      out.word(delay);
      out.byte(0, 0);
      // Image descriptor (no local table, not interlaced), then the LZW data.
      out.byte(0x2c);
      out.word(rect.left);
      out.word(rect.top);
      out.word(rect.width);
      out.word(rect.height);
      out.byte(0, minCodeSize);
      out.subBlocks(encodeLzw(data, minCodeSize));

      // The mapped frame may be the kept frame itself (exact colours); only reuse our buffers.
      if (indices === cur) [cur, spare] = [spare, cur];
      prev = indices;
    });

    out.byte(0x3b);
    return out.done();
  }
}
