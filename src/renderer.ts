/**
 * Draws a Flock as a grid of ASCII cells:
 *   1. a faint cell grid on paper (light) or ink (dark)
 *   2. a trail field that animals shed into, diffusing and fading as dots
 *   3. the animals, through a Pen: silhouettes rasterised cell-by-cell with
 *      supersampled edges (solid cells become a block of colour with a glyph,
 *      partial cells a light edge glyph), line glyphs that follow their angle
 *      for legs and feelers, and single-glyph dots. Far animals fade into the
 *      background, and every colour turns with the Hue shift knob.
 *
 * Several animals can share the screen: each gets a layer of its own (its
 * tuning, hue and trail field, in its own trail colour), and all of them draw
 * into the one cell buffer, interleaved far → near across species so a near
 * koi covers a far frog and the other way round. Overlays (weather) draw into
 * the cells first, under every animal, and can keep a trail field too.
 */
import { SHARED_TUNING, type Animal, type Flock, type Tuning } from "./flock";
import { INK_BODY, INK_DARK, INK_GLASS, INK_GLOW, INK_LIT, INK_SCALE, INK_SHIMMER, INK_SPOT, type Ink, type RGB } from "./ink";
import { clamp, hash3 } from "./math";

const ALPHA_LEVELS = 6;
export type Theme = "light" | "dark";

interface Palette {
  background: RGB;
  /** Grid line colour and opacity at tuning.grid = 1. */
  grid: [number, number, number, number];
  trailAlpha: number;
  /** A colour that reads against the background: dark on paper, pale on ink. */
  ink: RGB;
}

const PALETTES: Record<Theme, Palette> = {
  light: { background: [246, 243, 236], grid: [30, 34, 60, 0.07], trailAlpha: 0.7, ink: [42, 42, 59] },
  dark: { background: [6, 7, 12], grid: [255, 255, 255, 0.055], trailAlpha: 0.85, ink: [150, 160, 200] },
};

// Sparse glyphs on bright skin, dense glyphs in shadow.
const SCALE_RAMP = ".:;+=*%#";
const DARK_GLYPHS = "#%@";
const SPOT_GLYPHS = "o*";
const BODY_GLYPHS = "8#@";
const GLOW_RAMP = ".:+*";
const EDGE_HEAVY = ":;";
const EDGE_LIGHT = ".',`";
const SPARKLES: RGB[] = [[255, 255, 255], [228, 246, 255], [200, 244, 255]];

/** Cell is empty. */
const CELL_NONE = 0;
/** A block of colour with a glyph on top. */
const CELL_SOLID = 1;
/** A bare glyph: soft edges, glows, lines, dots. */
const CELL_SOFT = 2;

/** How glyphs are drawn (see AsciiRenderer.glyphMode). */
export type GlyphMode = "text" | "atlas";
/** Slots per row of the glyph atlas. */
const ATLAS_COLS = 16;
/** Glyphs beyond ASCII that animals draw, put in the atlas from the start. */
const ATLAS_EXTRA = "●•·§°∙○◦";

// Sub-cell sample offsets for anti-aliased silhouettes.
const SUBSAMPLES = [0.25, 0.3, 0.75, 0.3, 0.25, 0.72, 0.75, 0.72];

/**
 * Something drawn every frame besides the animals, such as weather. It gets a trail field of its
 * own (diffusing and fading like an animal's) that pen.shed() writes into while it draws.
 */
export interface Overlay {
  /** Trail colour per theme; without one the field takes the palette's ink. */
  trail?: { light: RGB; dark: RGB };
  /** How fast its trail fades, per second. */
  trailFade?: number;
  /** Draw into the cells before the animals, so every animal draws over it. dt is the frame's, in s. */
  under?(pen: Pen, dt: number): void;
}

/** One animal's (or overlay's) share of the renderer: its knobs, hue and trail. */
interface Layer {
  trail: { light: RGB; dark: RGB } | null;
  tuning: Tuning;
  energy: Float32Array;
  energyTmp: Float32Array;
  trailStyles: string[];
  /** The trail's colour, hue shift applied (what trailStyles are made of). */
  trailRGB: RGB;
  hue: number[];
  hueOn: boolean;
}

/** Where and how big something is drawn: a creature, or one part of it. */
export interface Pose {
  x: number;
  y: number;
  heading: number;
  /** px per unit of body coordinates. */
  span: number;
  depth: number;
  /** Seeds the glyph texture. */
  id: number;
}

/**
 * Classifies one point in body coordinates (fractions of span: u forward along
 * the heading, v across to the right) and its screen position (px, py).
 * On a hit, write pen.ink and return true.
 */
export type Sampler = (u: number, v: number, px: number, py: number) => boolean;

export interface ShapeOptions {
  /** Brightness multiplier (shade, tilt, underside). */
  light?: number;
  /** Extra phase for the shimmer roll, e.g. how open the wings are. */
  tilt?: number;
  /** Overrides how far this fades into the background (default: by depth). */
  fog?: number;
}

/** Hue rotation as a 3×3 colour matrix (the same one CSS hue-rotate() uses). */
function hueMatrix(degrees: number) {
  const a = Math.cos((degrees * Math.PI) / 180);
  const s = Math.sin((degrees * Math.PI) / 180);
  return [
    0.213 + a * 0.787 - s * 0.213, 0.715 - a * 0.715 - s * 0.715, 0.072 - a * 0.072 + s * 0.928,
    0.213 - a * 0.213 + s * 0.143, 0.715 + a * 0.285 + s * 0.14, 0.072 - a * 0.072 - s * 0.283,
    0.213 - a * 0.213 - s * 0.787, 0.715 - a * 0.715 + s * 0.715, 0.072 + a * 0.928 + s * 0.072,
  ];
}

/** Faint cell grid, snapped to device pixels. */
export function paintGrid(
  g: CanvasRenderingContext2D, W: number, H: number, cw: number, ch: number, dpr: number, stroke = "rgba(30,34,60,0.07)",
) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.strokeStyle = stroke;
  g.lineWidth = 1;
  g.beginPath();
  for (let c = 0; c <= Math.ceil(W / cw); c++) {
    const x = Math.round(c * cw * dpr) + 0.5;
    g.moveTo(x, 0);
    g.lineTo(x, H * dpr);
  }
  for (let r = 0; r <= Math.ceil(H / ch); r++) {
    const y = Math.round(r * ch * dpr) + 0.5;
    g.moveTo(0, y);
    g.lineTo(W * dpr, y);
  }
  g.stroke();
}

const rgb = (r: number, g: number, b: number) =>
  `rgb(${clamp(Math.round(r), 0, 255)},${clamp(Math.round(g), 0, 255)},${clamp(Math.round(b), 0, 255)})`;

const pack = (r: number, g: number, b: number) =>
  (clamp(Math.round(r), 0, 255) << 16) | (clamp(Math.round(g), 0, 255) << 8) | clamp(Math.round(b), 0, 255);

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

/** How many colour strings to keep before starting over (colours drift with light, fog and hue). */
const STYLE_CACHE_SIZE = 8192;

/** One-character strings by char code, so drawing a glyph doesn't build a new string every time. */
const GLYPH_STRINGS: string[] = [];
const glyphString = (code: number) => GLYPH_STRINGS[code] ?? (GLYPH_STRINGS[code] = String.fromCharCode(code));

/** The line glyph closest to a screen-space angle. */
export function lineGlyph(angle: number) {
  let a = angle % Math.PI;
  if (a < 0) a += Math.PI;
  return a < Math.PI / 8 || a >= (7 * Math.PI) / 8 ? "-" : a < (3 * Math.PI) / 8 ? "\\" : a < (5 * Math.PI) / 8 ? "|" : "/";
}

/** What animals draw with. One per renderer, reused every frame. */
export class Pen {
  /** The sampler's output; preset to defaults before every sample. */
  readonly ink: Ink = { r: 0, g: 0, b: 0, kind: 0, glyphs: null, au: 0, av: 0 };
  t = 0;
  theme: Theme = "light";

  constructor(private r: CellRenderer) {}

  get cw() {
    return this.r.cw;
  }

  get ch() {
    return this.r.ch;
  }

  get cols() {
    return this.r.cols;
  }

  get rows() {
    return this.r.rows;
  }

  /** A colour that reads against the background: dark on paper, pale on ink. */
  get contrast(): RGB {
    return this.r.palette.ink;
  }

  /** Body coordinates → screen px. */
  toWorld(p: Pose, u: number, v: number, out: { x: number; y: number }) {
    const c = Math.cos(p.heading);
    const s = Math.sin(p.heading);
    out.x = p.x + (u * c - v * s) * p.span;
    out.y = p.y + (u * s + v * c) * p.span;
    return out;
  }

  /** Default fade for something at this depth. */
  fogFor(depth: number) {
    return (1 - depth) * this.r.tuning.fog;
  }

  /** Rasterise a silhouette within `reach` (fraction of span) of the pose. */
  shape(p: Pose, reach: number, sample: Sampler, opts: ShapeOptions = {}) {
    this.r.shape(p, reach, sample, opts);
  }

  /** A line of glyphs from (x0, y0) to (x1, y1) in px, faded by depth (or by `fog`), optionally ending in `tip`. */
  line(x0: number, y0: number, x1: number, y1: number, color: RGB, depth: number, tip?: string, fog = this.fogFor(depth)) {
    this.r.line(x0, y0, x1, y1, color, fog, tip);
  }

  private a = { x: 0, y: 0 };
  private b = { x: 0, y: 0 };

  /** A line in body coordinates. */
  lineBody(p: Pose, u0: number, v0: number, u1: number, v1: number, color: RGB, tip?: string) {
    const a = this.toWorld(p, u0, v0, this.a);
    const b = this.toWorld(p, u1, v1, this.b);
    this.r.line(a.x, a.y, b.x, b.y, color, this.fogFor(p.depth), tip);
  }

  /** A single glyph at (x, y) px, faded by depth (or by `fog` if given). Soft dots never cover solid cells. */
  dot(x: number, y: number, glyph: string, color: RGB, depth: number, fog = this.fogFor(depth)) {
    this.r.dot(x, y, glyph, color, fog);
  }

  /**
   * Exactly one solid cell at (x, y) px: a block of `fill` with `glyph` in `color`, over whatever is
   * there. For small features that must look the same however the animal turns, like a pair of eyes.
   */
  spot(x: number, y: number, glyph: string, color: RGB, fill: RGB, depth: number) {
    this.r.spot(x, y, glyph, color, fill, this.fogFor(depth));
  }

  /** Leave something in the trail at (x, y), scaled by the trail knob. */
  shed(x: number, y: number, amount: number) {
    this.r.shed(x, y, amount);
  }

  /** Cell index under (x, y), or -1 off screen. */
  cellIndex(x: number, y: number) {
    return this.r.cellIndex(x, y);
  }
}

/**
 * The cells and everything drawn into them, with no DOM: the layers (one per animal, plus
 * overlays) with their knobs, hue and trail fields, the Pen's shapes, lines and dots, and a
 * frame's worth of work in draw(). AsciiRenderer paints it on a canvas; the terminal version
 * prints it.
 */
export class CellRenderer {
  cw = 12;
  ch = 18;
  cols = 0;
  rows = 0;
  palette = PALETTES.light;
  readonly pen = new Pen(this);
  protected theme: Theme = "light";

  /** One per animal, in the order of the flocks render() is given. */
  protected layers: Layer[];

  protected overlays: { overlay: Overlay; layer: Layer }[] = [];

  /** The layer being drawn; tuning, hue and hueOn are copied from it. */
  private layer: Layer;

  private hue = hueMatrix(0);
  private hueOn = false;

  /** Scratch for render() and drawInterleaved(). */
  private one: Flock<any>[] = [];

  private mergeAt: number[] = [];
  private mergeDepth: number[] = [];
  protected cellFlag = new Uint8Array(0);

  /** Block colour, packed 0xRRGGBB. */
  protected cellFill = new Uint32Array(0);

  /** Glyph colour, packed 0xRRGGBB. */
  protected cellColor = new Uint32Array(0);

  protected cellGlyph = new Uint16Array(0);

  /** tuning: the knobs being drawn with (the first animal's between frames). */
  constructor(public tuning: Tuning) {
    this.layer = this.newLayer(null, tuning);
    this.layers = [this.layer];
    this.setTheme("light");
  }

  protected newLayer(trail: Layer["trail"], tuning: Tuning): Layer {
    const n = this.cols * this.rows;
    return {
      trail,
      tuning,
      energy: new Float32Array(n),
      energyTmp: new Float32Array(n),
      trailStyles: [],
      trailRGB: [0, 0, 0],
      hue: hueMatrix(0),
      hueOn: false,
    };
  }

  /** Draw with this layer's knobs, hue and trail field. */
  protected use(layer: Layer) {
    this.layer = layer;
    this.tuning = layer.tuning;
    this.hue = layer.hue;
    this.hueOn = layer.hueOn;
  }

  setTheme(theme: Theme) {
    this.theme = theme;
    this.pen.theme = theme;
    this.palette = PALETTES[theme];
    this.restyle();
  }

  /** Switch to another animal and its tuning; the old trail washes away. */
  setAnimal(animal: Animal<any>, tuning: Tuning) {
    this.setAnimals([{ animal, tuning }]);
  }

  /**
   * Switch to a set of animals sharing the screen, each with its own tuning; render() then takes
   * their flocks in the same order. The first one's detail and grid knobs set the cell grid.
   * Old trails wash away.
   */
  setAnimals(list: readonly { animal: Animal<any>; tuning: Tuning }[]) {
    if (list.length === 0) throw new Error("setAnimals needs at least one animal");
    this.layers = list.map(({ animal, tuning }) => this.newLayer(animal.trail, tuning));
    this.use(this.layers[0]);
    this.restyle();
  }

  /** Draw `overlay` every frame from now on, under the animals. Returns a function that removes it. */
  addOverlay(overlay: Overlay) {
    const tuning = { ...SHARED_TUNING, trail: 1, trailFade: overlay.trailFade ?? 2, fog: 1 } as Tuning;
    const entry = { overlay, layer: this.newLayer(overlay.trail ?? null, tuning) };
    this.overlays.push(entry);
    this.restyle();
    return () => {
      const at = this.overlays.indexOf(entry);
      if (at >= 0) this.overlays.splice(at, 1);
    };
  }

  /** Rebuild cached colours (and the background) after a theme, animal, hue or grid change. */
  restyle() {
    for (const { layer } of this.overlays) this.restyleLayer(layer);
    for (const layer of this.layers) this.restyleLayer(layer);
    this.use(this.layers[0]);
    this.repaint();
  }

  private restyleLayer(layer: Layer) {
    const palette = this.palette;
    const base = layer.trail?.[this.theme] ?? palette.ink;
    this.use(layer);
    layer.hue = this.hue = hueMatrix(layer.tuning.hueShift);
    layer.hueOn = this.hueOn = layer.tuning.hueShift % 360 !== 0;
    const [r, g, b] = (layer.trailRGB = this.turn(base[0], base[1], base[2]));
    layer.trailStyles = [];
    for (let l = 0; l < ALPHA_LEVELS; l++) {
      layer.trailStyles.push(`rgba(${r},${g},${b},${((palette.trailAlpha * (l + 1)) / ALPHA_LEVELS).toFixed(3)})`);
    }
  }

  /** Scratch for turnInto(), so drawing a dot or a line makes no array. */
  private readonly turned: RGB = [0, 0, 0];

  /** this.turn() into a reused array (read it before the next call). */
  protected turnInto(c: RGB): RGB {
    const out = this.turned;
    if (!this.hueOn) {
      out[0] = c[0];
      out[1] = c[1];
      out[2] = c[2];
      return out;
    }
    const m = this.hue;
    out[0] = m[0] * c[0] + m[1] * c[1] + m[2] * c[2];
    out[1] = m[3] * c[0] + m[4] * c[1] + m[5] * c[2];
    out[2] = m[6] * c[0] + m[7] * c[1] + m[8] * c[2];
    return out;
  }

  /** Apply the Hue shift knob to a colour. */
  protected turn(r: number, g: number, b: number): RGB {
    if (!this.hueOn) return [r, g, b];
    const m = this.hue;
    return [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b];
  }

  /** Blend a colour toward the background by f (0 → colour, 1 → background), packed 0xRRGGBB. */
  protected fade(r: number, g: number, b: number, f: number) {
    const [br, bg, bb] = this.palette.background;
    return pack(r + (br - r) * f, g + (bg - g) * f, b + (bb - b) * f);
  }

  /**
   * Size the cell grid: cols × rows cells of cw × ch px. Trails and cells are cleared when the
   * grid's shape changes. Returns whether it did.
   */
  resizeCells(cols: number, rows: number, cw: number, ch: number) {
    const changed = cols !== this.cols || rows !== this.rows;
    this.cw = cw;
    this.ch = ch;
    this.cols = cols;
    this.rows = rows;
    if (changed) {
      const n = cols * rows;
      for (const layer of this.allLayers()) {
        layer.energy = new Float32Array(n);
        layer.energyTmp = new Float32Array(n);
      }
      this.cellFlag = new Uint8Array(n);
      this.cellFill = new Uint32Array(n);
      this.cellColor = new Uint32Array(n);
      this.cellGlyph = new Uint16Array(n);
    }
    return changed;
  }

  protected *allLayers() {
    for (const { layer } of this.overlays) yield layer;
    yield* this.layers;
  }

  /** Called after colours change; a renderer that keeps a painted background redraws it here. */
  protected repaint() {}

  /**
   * Work out a frame into the cells: one flock, or several sharing the screen (in the order
   * setAnimals() was given their animals): their events, the trails spreading and fading by dt
   * (s), overlays, then the animals. Returns how many flocks were drawn (0: nothing to draw).
   */
  draw(flocks: Flock<any> | readonly Flock<any>[], dt: number) {
    const { cols, layers } = this;
    if (cols === 0) return 0;
    let list: readonly Flock<any>[];
    if (Array.isArray(flocks)) list = flocks;
    else {
      this.one[0] = flocks as Flock<any>;
      list = this.one;
    }
    const n = Math.min(list.length, layers.length);
    if (n === 0) return 0;
    this.pen.t = list[0].time;

    for (let k = 0; k < n; k++) {
      const flock = list[k];
      for (const e of flock.events) this.stamp(layers[k], e.x, e.y, e.radius, e.amount);
      flock.events.length = 0;
    }
    for (const layer of this.allLayers()) this.diffuse(layer, dt);

    this.cellFlag.fill(CELL_NONE);
    for (const { overlay, layer } of this.overlays) {
      if (!overlay.under) continue;
      this.use(layer);
      overlay.under(this.pen, dt);
    }
    if (n === 1) {
      const flock = list[0];
      const animal = flock.animal;
      this.use(layers[0]);
      if (animal.drawAll) animal.drawAll(flock, this.pen);
      else if (animal.draw) for (const c of flock.creatures) animal.draw(c, this.pen, flock);
    } else {
      this.drawInterleaved(list, n);
    }
    this.use(layers[0]);
    return n;
  }

  /**
   * Several flocks into one cell buffer, far → near across all of them (each flock's creatures are
   * already sorted far → near, so this is a merge). An animal drawn as a crowd (drawAll) goes in
   * whole at its middle creature's depth.
   */
  private drawInterleaved(list: readonly Flock<any>[], n: number) {
    const { layers, pen, mergeAt: at, mergeDepth: crowd } = this;
    for (let k = 0; k < n; k++) {
      at[k] = 0;
      const cs = list[k].creatures;
      crowd[k] = cs.length ? cs[cs.length >> 1].depth : 0.5;
    }
    for (;;) {
      let best = -1;
      let bestDepth = Infinity;
      for (let k = 0; k < n; k++) {
        const flock = list[k];
        const animal = flock.animal;
        let d: number;
        if (animal.drawAll) {
          if (at[k] > 0) continue;
          d = crowd[k];
        } else {
          if (!animal.draw || at[k] >= flock.creatures.length) continue;
          d = flock.creatures[at[k]].depth;
        }
        if (d < bestDepth) {
          bestDepth = d;
          best = k;
        }
      }
      if (best < 0) return;
      const flock = list[best];
      this.use(layers[best]);
      if (flock.animal.drawAll) {
        flock.animal.drawAll(flock, pen);
        at[best] = 1;
      } else {
        flock.animal.draw!(flock.creatures[at[best]++], pen, flock);
      }
    }
  }

  /** The picture as text, one line per row of cells (trailing spaces trimmed); trails are left out. */
  toText() {
    const { cols, rows, cellFlag, cellGlyph } = this;
    const lines: string[] = [];
    for (let r = 0; r < rows; r++) {
      let line = "";
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        line += cellFlag[i] ? glyphString(cellGlyph[i]) : " ";
      }
      lines.push(line.trimEnd());
    }
    return lines.join("\n");
  }

  // ── trail ───────────────────────────────────────────────────────────

  cellIndex(x: number, y: number) {
    const c = Math.floor(x / this.cw);
    const r = Math.floor(y / this.ch);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return -1;
    return r * this.cols + c;
  }

  shed(x: number, y: number, amount: number) {
    const i = this.cellIndex(x, y);
    const field = this.layer.energy;
    if (i >= 0) field[i] = Math.min(1.6, field[i] + amount * this.tuning.trail);
  }

  private stamp(layer: Layer, x: number, y: number, radius: number, amount: number) {
    const field = layer.energy;
    const c0 = Math.floor(x / this.cw);
    const r0 = Math.floor(y / this.ch);
    for (let r = r0 - radius; r <= r0 + radius; r++) {
      for (let c = c0 - radius; c <= c0 + radius; c++) {
        if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) continue;
        const d = Math.hypot(c - c0, (r - r0) * 1.4);
        if (d > radius + 0.5) continue;
        const i = r * this.cols + c;
        field[i] = Math.min(1.6, field[i] + amount * (1 - d / (radius + 1)));
      }
    }
  }

  /**
   * Blur + decay so the trail drifts outward and fades. Both scale with dt, so the trail spreads
   * as fast on a 120 Hz screen as on a 60 Hz one (it used to blur a fixed amount per frame).
   * Frames longer than a 60th of a second blur in 60th-of-a-second steps, which keeps it smooth.
   */
  private diffuse(layer: Layer, dt: number) {
    while (dt > 1e-6) {
      const step = Math.min(dt, 1 / 60);
      this.diffuseStep(layer, step);
      dt -= step;
    }
  }

  private diffuseStep(layer: Layer, dt: number) {
    const { cols, rows } = this;
    const { energy, energyTmp: tmp } = layer;
    const decay = Math.exp(-dt * layer.tuning.trailFade);
    // Each neighbour's share: 1/8 per 60th of a second, as tuned (at most 1/8, since dt ≤ 1/60).
    const share = 0.125 * dt * 60;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const e = energy[i];
        const l = c > 0 ? energy[i - 1] : e;
        const rt = c < cols - 1 ? energy[i + 1] : e;
        const u = r > 0 ? energy[i - cols] : e;
        const d = r < rows - 1 ? energy[i + cols] : e;
        tmp[i] = (e + (l + rt + u + d - 4 * e) * share) * decay;
      }
    }
    layer.energy = tmp;
    layer.energyTmp = energy;
  }

  // ── drawing into cells ──────────────────────────────────────────────

  /** Run the sampler for one point, with the ink preset to its defaults. */
  private probe(sample: Sampler, p: Pose, hc: number, hs: number, px: number, py: number) {
    const ink = this.pen.ink;
    const dx = px - p.x;
    const dy = py - p.y;
    const u = (dx * hc + dy * hs) / p.span;
    const v = (dy * hc - dx * hs) / p.span;
    ink.glyphs = null;
    ink.au = u;
    ink.av = v;
    return sample(u, v, px, py);
  }

  /**
   * Supersample every cell within reach of the pose. Fully covered cells
   * become solid (or glyph-only, for glows); partial cells become soft edge
   * glyphs, which never cover anything solid.
   */
  shape(p: Pose, reach: number, sample: Sampler, { light = 1, tilt = 0, fog = (1 - p.depth) * this.tuning.fog }: ShapeOptions) {
    const { cellFlag, cellFill, cellColor, cellGlyph, cw, ch, cols, rows } = this;
    const ink = this.pen.ink;
    const t = this.pen.t;
    const { shimmer, sparkle } = this.tuning;
    const S = p.span;
    const hc = Math.cos(p.heading);
    const hs = Math.sin(p.heading);
    const R = reach * S;
    const c0 = Math.max(0, Math.floor((p.x - R) / cw));
    const c1 = Math.min(cols - 1, Math.floor((p.x + R) / cw));
    const r0 = Math.max(0, Math.floor((p.y - R) / ch));
    const r1 = Math.min(rows - 1, Math.floor((p.y + R) / ch));
    const { hueOn, hue: m } = this;
    // The skin's light flickers six times a second.
    const flicker = Math.floor(t * 6);

    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const x = c * cw;
        const y = r * ch;
        const center = this.probe(sample, p, hc, hs, x + cw / 2, y + ch / 2);
        let hits = center ? 1 : 0;
        let ir = ink.r;
        let ig = ink.g;
        let ib = ink.b;
        const kind = ink.kind;
        const glyphs = ink.glyphs;
        const au = ink.au;
        const av = ink.av;
        for (let k = 0; k < SUBSAMPLES.length; k += 2) {
          if (this.probe(sample, p, hc, hs, x + SUBSAMPLES[k] * cw, y + SUBSAMPLES[k + 1] * ch)) {
            if (hits === 0) {
              ir = ink.r;
              ig = ink.g;
              ib = ink.b;
            }
            hits++;
          }
        }
        if (hits === 0) continue;
        const coverage = hits / 5;
        const i = r * cols + c;
        const solid = center && coverage >= 0.6;
        if (!solid && cellFlag[i] === CELL_SOLID) continue;

        if (hueOn) {
          // this.turn(), written out: it runs for every cell, and this way makes no array.
          const sr = ir;
          const sg = ig;
          ir = m[0] * sr + m[1] * sg + m[2] * ib;
          ig = m[3] * sr + m[4] * sg + m[5] * ib;
          ib = m[6] * sr + m[7] * sg + m[8] * ib;
        }
        let k = light * (1 + (hash3(c, r, flicker) - 0.5) * 0.06);
        if (solid && kind === INK_SHIMMER) {
          // Iridescence: brightness rolls across the surface as it tilts and turns.
          k *= 1 - 0.4 * shimmer + shimmer * Math.sin(t * 2.2 + au * 9 + av * 6 + tilt + p.heading * 2);
        }
        ir *= k;
        ig *= k;
        ib *= k;
        // Body-anchored key so each glyph rides along with the animal.
        const key = (hash3(Math.round((au * S) / (cw * 0.9)), Math.round((av * S) / (cw * 0.9)), p.id) * 4294967295) >>> 0;

        if (!solid) {
          // Soft, anti-aliased silhouette: just a glyph that fades into the background.
          const set = coverage >= 0.5 ? EDGE_HEAVY : EDGE_LIGHT;
          cellFlag[i] = CELL_SOFT;
          cellColor[i] = this.fade(ir, ig, ib, Math.min(1, fog + 0.55 - 0.45 * coverage));
          cellGlyph[i] = set.charCodeAt((key >>> 8) % set.length);
          continue;
        }

        if (kind === INK_GLOW) {
          if (cellFlag[i] === CELL_SOLID) continue;
          const lum = (0.3 * ir + 0.59 * ig + 0.11 * ib) / 255;
          const set = glyphs ?? GLOW_RAMP;
          cellFlag[i] = CELL_SOFT;
          cellColor[i] = this.fade(ir, ig, ib, fog);
          cellGlyph[i] = set.charCodeAt(glyphs ? (key >>> 8) % set.length : clamp(Math.floor(lum * set.length), 0, set.length - 1));
          continue;
        }

        cellFlag[i] = CELL_SOLID;
        const roll = hash3(key, Math.floor(t * 2.4 + (key % 997) / 97), 7);
        let set: string;
        let gr: number;
        let gg: number;
        let gb: number;
        if (kind === INK_GLASS) {
          // See-through: the block mostly lets the background through; the glyph carries the colour.
          cellFill[i] = this.fade(ir, ig, ib, Math.min(1, 0.62 + fog * 0.38));
          set = glyphs ?? SCALE_RAMP;
          cellColor[i] = this.fade(ir, ig, ib, fog);
          cellGlyph[i] = set.charCodeAt((key >>> 8) % set.length);
          if (roll < sparkle) cellColor[i] = pack(...SPARKLES[key % SPARKLES.length]);
          continue;
        }
        if (kind === INK_LIT) {
          // Glowing: the block carries a deep version of the colour, the glyph a bright one.
          cellFill[i] = this.fade(ir * 0.58, ig * 0.58, ib * 0.58, fog);
          set = glyphs ?? ".:*";
          cellColor[i] = roll < sparkle
            ? pack(...SPARKLES[key % SPARKLES.length])
            : this.fade(Math.min(255, ir * 1.05 + 50), Math.min(255, ig * 1.05 + 50), Math.min(255, ib * 1.05 + 50), fog);
          cellGlyph[i] = set.charCodeAt((key >>> 8) % set.length);
          continue;
        }
        const fill = this.fade(ir, ig, ib, fog);
        cellFill[i] = fill;
        const fr = fill >>> 16;
        const fg = (fill >>> 8) & 255;
        const fb = fill & 255;
        if (kind === INK_BODY) {
          set = glyphs ?? BODY_GLYPHS;
          gr = fr * 1.6 + 44;
          gg = fg * 1.6 + 40;
          gb = fb * 1.6 + 36;
        } else if (kind === INK_DARK) {
          set = glyphs ?? DARK_GLYPHS;
          gr = fr * 1.7 + 34;
          gg = fg * 1.7 + 30;
          gb = fb * 1.7 + 30;
        } else if (kind === INK_SPOT) {
          set = glyphs ?? SPOT_GLYPHS;
          gr = fr * 0.4;
          gg = fg * 0.4;
          gb = fb * 0.4;
        } else {
          set = glyphs ?? SCALE_RAMP;
          gr = fr * 0.42;
          gg = fg * 0.42;
          gb = fb * 0.42;
        }
        let glyph: number;
        if (glyphs || (kind !== INK_SCALE && kind !== INK_SHIMMER)) {
          glyph = set.charCodeAt((key >>> 8) % set.length);
        } else {
          // Sparse glyphs on bright skin, dense in shadow.
          const lum = (0.3 * fr + 0.59 * fg + 0.11 * fb) / 255;
          const jitter = ((key >>> 4) % 3) - 1;
          glyph = set.charCodeAt(clamp(Math.floor((1 - lum) * (set.length - 0.01)) + jitter, 0, set.length - 1));
        }
        cellGlyph[i] = glyph;
        const glints = kind === INK_SHIMMER ? sparkle : kind === INK_SCALE ? sparkle / 3 : 0;
        cellColor[i] = roll < glints ? pack(...SPARKLES[key % SPARKLES.length]) : pack(gr, gg, gb);
      }
    }
  }

  line(x0: number, y0: number, x1: number, y1: number, color: RGB, fog: number, tip?: string) {
    const { cellFlag, cellColor, cellGlyph, cw } = this;
    const c = this.turnInto(color);
    const packed = this.fade(c[0], c[1], c[2], fog);
    const glyph = lineGlyph(Math.atan2(y1 - y0, x1 - x0)).charCodeAt(0);
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / (cw * 0.5)));
    let last = -1;
    for (let s = 1; s <= steps; s++) {
      const i = this.cellIndex(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps);
      if (i < 0 || cellFlag[i] === CELL_SOLID) continue;
      cellFlag[i] = CELL_SOFT;
      cellColor[i] = packed;
      cellGlyph[i] = glyph;
      last = i;
    }
    if (tip && last >= 0) cellGlyph[last] = tip.charCodeAt(0);
  }

  dot(x: number, y: number, glyph: string, color: RGB, fog: number) {
    const i = this.cellIndex(x, y);
    if (i < 0 || this.cellFlag[i] === CELL_SOLID) return;
    const c = this.turnInto(color);
    this.cellFlag[i] = CELL_SOFT;
    this.cellColor[i] = this.fade(c[0], c[1], c[2], fog);
    this.cellGlyph[i] = glyph.charCodeAt(0);
  }

  spot(x: number, y: number, glyph: string, color: RGB, fill: RGB, fog: number) {
    const i = this.cellIndex(x, y);
    if (i < 0) return;
    const f = this.turnInto(fill);
    this.cellFill[i] = this.fade(f[0], f[1], f[2], fog);
    const c = this.turnInto(color);
    this.cellColor[i] = this.fade(c[0], c[1], c[2], fog);
    this.cellFlag[i] = CELL_SOLID;
    this.cellGlyph[i] = glyph.charCodeAt(0);
  }
}

/** Paints the cells on a canvas: the background grid, the trails as grains, then blocks and glyphs. */
export class AsciiRenderer extends CellRenderer {
  private ctx: CanvasRenderingContext2D;
  private bg: HTMLCanvasElement;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private fontFamily = "ui-monospace, Menlo, monospace";
  /**
   * How glyphs are drawn: "text" draws each with fillText (the reference look); "atlas" stamps
   * glyphs pre-drawn into an image and colours them in one pass, which is much cheaper where text
   * drawing is slow (phones), at the cost of slightly different anti-aliasing.
   */
  glyphMode: GlyphMode = "text";
  /** Atlas mode: each glyph once, white on transparent, one cell-sized slot apiece. */
  private atlas: HTMLCanvasElement | null = null;
  private atlasCtx: CanvasRenderingContext2D | null = null;
  /** Char code → slot in the atlas. */
  private atlasSlots = new Map<number, number>();
  /** What the atlas was drawn for (font, cell size, dpr); anything else means drawing it again. */
  private atlasKey = "";
  /** The atlas as an ImageBitmap: drawing from a bitmap is much cheaper than from a canvas. */
  private atlasBitmap: ImageBitmap | null = null;
  /** Glyphs were added since the bitmap was taken. */
  private atlasDirty = false;
  /** Atlas mode: the frame's glyphs, stamped then coloured, before going onto the canvas. */
  private glyphLayer: HTMLCanvasElement | null = null;
  private glyphCtx: CanvasRenderingContext2D | null = null;

  /**
   * Caps tuning.detail (auto quality lowers it to keep the frame rate up). Call resize() after
   * changing it.
   */
  maxDetail = Infinity;

  private styles = new Map<number, string>();

  /** Scratch for drawTrail: grain cells in field order with their alpha levels, then sorted by level. */
  private trailLevel = new Uint8Array(0);

  private trailOrder = new Int32Array(0);
  private trailSorted = new Int32Array(0);

  constructor(private canvas: HTMLCanvasElement, tuning: Tuning) {
    super(tuning);
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("2D canvas unavailable");
    this.ctx = ctx;
    this.bg = document.createElement("canvas");
    this.setTheme("light");
  }

  /** Draw the atlas's glyphs again (e.g. once a webfont has loaded, as they were drawn in the fallback). */
  invalidateGlyphs() {
    this.atlasKey = "";
  }

  setFontFamily(family: string) {
    if (family) this.fontFamily = family;
  }

  resize(width: number, height: number, dpr: number) {
    const prevCols = this.cols;
    const prevRows = this.rows;
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.cw = clamp(Math.round(width / 124 / this.detail), 5, 24);
    this.ch = Math.round(this.cw * 1.45);
    this.cols = Math.ceil(width / this.cw);
    this.rows = Math.ceil(height / this.ch);

    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.bg.width = this.canvas.width;
    this.bg.height = this.canvas.height;

    const n = this.cols * this.rows;
    if (this.cols !== prevCols || this.rows !== prevRows) {
      for (const layer of this.allLayers()) {
        layer.energy = new Float32Array(n);
        layer.energyTmp = new Float32Array(n);
      }
      this.cellFlag = new Uint8Array(n);
      this.cellFill = new Uint32Array(n);
      this.cellColor = new Uint32Array(n);
      this.cellGlyph = new Uint16Array(n);
      this.trailLevel = new Uint8Array(n);
      this.trailOrder = new Int32Array(n);
      this.trailSorted = new Int32Array(n);
    }
    this.paintBackground();
  }

  /** The detail in effect: the first animal's knob, capped by maxDetail. */
  get detail() {
    return Math.min(this.layers[0].tuning.detail, this.maxDetail);
  }

  protected repaint() {
    // (Before the constructor has made the background canvas, there's nothing to paint.)
    if (this.bg) this.paintBackground();
  }

  private paintBackground() {
    const g = this.bg.getContext("2d");
    if (!g) return;
    const { width: W, height: H, dpr, cw, ch } = this;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = rgb(...this.palette.background);
    g.fillRect(0, 0, W, H);
    const [gr, gg, gb, ga] = this.palette.grid;
    paintGrid(g, W, H, cw, ch, dpr, `rgba(${gr},${gg},${gb},${(ga * this.layers[0].tuning.grid).toFixed(3)})`);
  }

  /**
   * Draw a frame: one flock, or several sharing the screen (in the order setAnimals() was given
   * their animals). dt is the time since the last frame, s.
   */
  render(flocks: Flock<any> | readonly Flock<any>[], dt: number) {
    const n = this.draw(flocks, dt);
    if (n === 0) return;
    const { ctx, dpr, ch, layers } = this;
    const time = this.pen.t;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.bg, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    for (const { layer } of this.overlays) this.drawTrail(layer, time);
    for (let k = 0; k < n; k++) this.drawTrail(layers[k], time);

    ctx.font = `600 ${Math.round(ch * 0.74)}px ${this.fontFamily}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    this.drawCells();
  }

  /**
   * One pass over the field works out each grain's alpha level; then the grains are drawn a level
   * at a time (sorted by level, in cell order within each), so each level's colour is set once.
   */
  private drawTrail(layer: Layer, t: number) {
    const { ctx, cols, cw, ch, cellFlag, trailLevel: levels, trailOrder: order } = this;
    const energy = layer.energy;
    const small = Math.max(2, Math.round(cw * 0.19));
    const counts = [0, 0, 0, 0, 0, 0];
    let grains = 0;
    for (let i = 0; i < energy.length; i++) {
      const e = energy[i];
      if (e < 0.12 || cellFlag[i] === CELL_SOLID) continue;
      // Each grain twinkles on its own clock.
      const twinkle = 0.75 + 0.25 * Math.sin(t * 5 + hash3(i % cols, (i / cols) | 0, 3) * 40);
      const level = clamp(Math.floor(e * twinkle * 4 * ALPHA_LEVELS) - 1, 0, ALPHA_LEVELS - 1);
      levels[grains] = level;
      order[grains++] = i;
      counts[level]++;
    }
    if (grains === 0) return;

    // Counting sort: where each level's run starts, then drop every grain into its run.
    const start = [0, 0, 0, 0, 0, 0];
    for (let l = 1; l < ALPHA_LEVELS; l++) start[l] = start[l - 1] + counts[l - 1];
    const sorted = this.trailSorted;
    for (let k = 0; k < grains; k++) sorted[start[levels[k]]++] = order[k];

    let k = 0;
    for (let level = 0; level < ALPHA_LEVELS; level++) {
      const end = k + counts[level];
      if (end === k) continue;
      ctx.fillStyle = layer.trailStyles[level];
      for (; k < end; k++) {
        const i = sorted[k];
        const col = i % cols;
        const row = (i / cols) | 0;
        const size = energy[i] > 0.6 ? small + 1 : small;
        ctx.fillRect(Math.round(col * cw + cw * 0.5 - size / 2), Math.round(row * ch + ch * 0.6 - size / 2), size, size);
      }
    }
  }

  /** The CSS colour for a packed 0xRRGGBB, built once and reused across frames. */
  private style(packed: number) {
    let s = this.styles.get(packed);
    if (s === undefined) {
      if (this.styles.size >= STYLE_CACHE_SIZE) this.styles.clear();
      s = "#" + HEX[packed >>> 16] + HEX[(packed >>> 8) & 255] + HEX[packed & 255];
      this.styles.set(packed, s);
    }
    return s;
  }

  /**
   * Every block first, then every glyph: two long runs of the same call, which the canvas handles
   * faster than alternating them. Glyphs stay inside their own cell, so the picture is the same.
   * The colour is only set when it changes from the last cell's.
   */
  private drawCells() {
    const { ctx, cols, rows, cw, ch, cellFlag, cellFill, cellColor, cellGlyph } = this;
    if (this.glyphMode === "atlas") {
      this.drawBlocks();
      this.drawGlyphsFromAtlas();
      return;
    }
    const n = cols * rows;
    let last = -1;
    for (let i = 0; i < n; i++) {
      if (cellFlag[i] !== CELL_SOLID) continue;
      const f = cellFill[i];
      if (f !== last) {
        ctx.fillStyle = this.style(f);
        last = f;
      }
      ctx.fillRect((i % cols) * cw + 1, ((i / cols) | 0) * ch + 1, cw - 1, ch - 1);
    }
    last = -1;
    for (let i = 0; i < n; i++) {
      if (!cellFlag[i]) continue;
      const g = cellColor[i];
      if (g !== last) {
        ctx.fillStyle = this.style(g);
        last = g;
      }
      ctx.fillText(glyphString(cellGlyph[i]), (i % cols) * cw + cw / 2, ((i / cols) | 0) * ch + ch / 2 + 1);
    }
  }

  /** The blocks of colour under solid cells (the first half of drawCells). */
  private drawBlocks() {
    const { ctx, cols, rows, cw, ch, cellFlag, cellFill } = this;
    const n = cols * rows;
    let last = -1;
    for (let i = 0; i < n; i++) {
      if (cellFlag[i] !== CELL_SOLID) continue;
      const f = cellFill[i];
      if (f !== last) {
        ctx.fillStyle = this.style(f);
        last = f;
      }
      ctx.fillRect((i % cols) * cw + 1, ((i / cols) | 0) * ch + 1, cw - 1, ch - 1);
    }
  }

  /** Slot size in device px. */
  private get slotW() {
    return Math.ceil(this.cw * this.dpr);
  }

  private get slotH() {
    return Math.ceil(this.ch * this.dpr);
  }

  /** Start the atlas afresh when the font, the cell size or the pixel ratio has changed. */
  private ensureAtlas(font: string) {
    const key = `${font}|${this.cw}|${this.ch}|${this.dpr}`;
    if (key === this.atlasKey && this.atlasCtx) return;
    this.atlasKey = key;
    this.atlasSlots.clear();
    this.atlas ??= document.createElement("canvas");
    this.atlas.width = this.slotW * ATLAS_COLS;
    this.atlas.height = this.slotH * 8;
    this.atlasCtx = this.atlas.getContext("2d");
    // Every printable ASCII glyph and the few others animals use, up front: one bitmap serves.
    for (let c = 33; c < 127; c++) this.slotOf(c, font);
    for (const c of ATLAS_EXTRA) this.slotOf(c.charCodeAt(0), font);
    this.atlasDirty = true;
  }

  /** Freeze the atlas into a bitmap to draw from (where the browser can do it synchronously). */
  private snapshotAtlas() {
    this.atlasDirty = false;
    this.atlasBitmap?.close();
    this.atlasBitmap = null;
    if (typeof OffscreenCanvas === "undefined") return;
    const copy = new OffscreenCanvas(this.atlas!.width, this.atlas!.height);
    const g = copy.getContext("2d");
    if (!g) return;
    g.drawImage(this.atlas!, 0, 0);
    this.atlasBitmap = copy.transferToImageBitmap();
  }

  /** The glyph's slot, drawing it into the atlas the first time (growing the atlas if it's full). */
  private slotOf(code: number, font: string) {
    let slot = this.atlasSlots.get(code);
    if (slot !== undefined) return slot;
    const atlas = this.atlas!;
    let g = this.atlasCtx!;
    const { slotW, slotH, dpr } = this;
    slot = this.atlasSlots.size;
    if ((Math.floor(slot / ATLAS_COLS) + 1) * slotH > atlas.height) {
      // Full: double its height, keeping what's drawn.
      const old = document.createElement("canvas");
      old.width = atlas.width;
      old.height = atlas.height;
      old.getContext("2d")!.drawImage(atlas, 0, 0);
      atlas.height *= 2;
      g = this.atlasCtx = atlas.getContext("2d")!;
      g.drawImage(old, 0, 0);
    }
    this.atlasSlots.set(code, slot);
    this.atlasDirty = true;
    const x = (slot % ATLAS_COLS) * slotW;
    const y = Math.floor(slot / ATLAS_COLS) * slotH;
    // The same font, size and place in the cell as fillText in text mode, in white.
    g.setTransform(dpr, 0, 0, dpr, x, y);
    g.font = font;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#fff";
    g.fillText(glyphString(code), this.cw / 2, this.ch / 2 + 1);
    g.setTransform(1, 0, 0, 1, 0, 0);
    return slot;
  }

  /**
   * Atlas mode: stamp every glyph's white mask onto the glyph layer, colour each in place
   * ("source-atop" keeps a fill only where the mask is, and leaves everything else alone), then
   * lay the layer over the canvas. Two cheap image and rectangle calls per glyph instead of one
   * text call.
   */
  private drawGlyphsFromAtlas() {
    const { ctx, cols, rows, cw, ch, dpr, cellFlag, cellColor, cellGlyph, canvas } = this;
    const font = ctx.font;
    this.ensureAtlas(font);
    const layer = (this.glyphLayer ??= document.createElement("canvas"));
    if (layer.width !== canvas.width || layer.height !== canvas.height) {
      layer.width = canvas.width;
      layer.height = canvas.height;
      this.glyphCtx = null;
    }
    const g = (this.glyphCtx ??= layer.getContext("2d"));
    if (!g) return;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "source-over";
    g.clearRect(0, 0, layer.width, layer.height);
    const { slotW, slotH, atlasSlots } = this;
    const n = cols * rows;
    // A glyph the atlas hasn't seen yet (rare: it starts with all of ASCII) joins it first.
    for (let i = 0; i < n; i++) if (cellFlag[i] && !atlasSlots.has(cellGlyph[i])) this.slotOf(cellGlyph[i], font);
    if (this.atlasDirty) this.snapshotAtlas();
    const source = this.atlasBitmap ?? this.atlas!;
    for (let i = 0; i < n; i++) {
      if (!cellFlag[i]) continue;
      const slot = atlasSlots.get(cellGlyph[i])!;
      g.drawImage(
        source,
        (slot % ATLAS_COLS) * slotW, Math.floor(slot / ATLAS_COLS) * slotH, slotW, slotH,
        (i % cols) * cw * dpr, ((i / cols) | 0) * ch * dpr, slotW, slotH,
      );
    }
    g.globalCompositeOperation = "source-atop";
    let last = -1;
    for (let i = 0; i < n; i++) {
      if (!cellFlag[i]) continue;
      const c = cellColor[i];
      if (c !== last) {
        g.fillStyle = this.style(c);
        last = c;
      }
      g.fillRect((i % cols) * cw * dpr, ((i / cols) | 0) * ch * dpr, slotW, slotH);
    }
    g.globalCompositeOperation = "source-over";
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(layer, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
}
