/**
 * The same picture as AsciiRenderer, drawn with WebGL: an opt-in alternative for big screens and
 * busy scenes, where painting thousands of cells one canvas call at a time is the slow part.
 *
 * A frame is a clear to the background colour and then one instanced draw call: one quad per
 * grid line, trail grain, block and glyph, in that order (the order the 2D renderer paints them,
 * so the blending comes out the same; grid lines blend twice where they cross, as the 2D stroke
 * does). Grid lines, grains and blocks sample a white slot of the glyph atlas, glyphs their own
 * slot; every quad is tinted by its colour. The instances are packed each frame into one
 * interleaved typed array that is kept and reused.
 *
 * The cells themselves are worked out by CellRenderer, exactly as for the canvas: only the
 * painting differs. Colours are the 2D renderer's sRGB values as they are.
 */
import type { Flock, Tuning } from "./flock";
import { clamp, hash3 } from "./math";
import { CellRenderer, type GlyphMode } from "./renderer";

const ALPHA_LEVELS = 6;
const CELL_SOLID = 1;

/** Slots per row of the glyph atlas. */
export const ATLAS_COLS = 16;
/** Glyphs beyond ASCII that animals draw, put in the atlas from the start (as in AsciiRenderer). */
export const ATLAS_EXTRA = "●•·§°∙○◦";
/** Atlas slot 0: opaque white, which every solid quad (grid line, grain, block) samples. */
export const WHITE_SLOT = 0;
/** A quad's atlas origin when it is solid colour rather than a glyph. */
export const SOLID = 65535;

// ── pure parts (no DOM, no GL): tested in test/webgl.test.ts ─────────────

/** Bytes per instance: rect (4 × f32), atlas texel origin (2 × u16), colour (4 × u8). */
export const INSTANCE_BYTES = 24;

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** A colour as the 32-bit word whose bytes in memory are r, g, b, a (what the colour attribute reads). */
export function rgbaWord(r: number, g: number, b: number, a: number) {
  return (LITTLE_ENDIAN ? (a << 24) | (b << 16) | (g << 8) | r : (r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

/** A packed 0xRRGGBB (the cell buffers' colours) as an opaque rgbaWord. */
export function opaqueWord(packed: number) {
  return rgbaWord(packed >>> 16, (packed >>> 8) & 255, packed & 255, 255);
}

/**
 * The quads of a frame, interleaved in one ArrayBuffer that grows when it must and is reused
 * otherwise: per instance x, y, w, h (device px), u, v (atlas texel origin), rgba.
 */
export class QuadBatch {
  count = 0;
  bytes = new ArrayBuffer(0);
  u8 = new Uint8Array(0);
  f32 = new Float32Array(0);
  u16 = new Uint16Array(0);
  u32 = new Uint32Array(0);

  get capacity() {
    return this.bytes.byteLength / INSTANCE_BYTES;
  }

  /** Room for n quads (keeps nothing when it grows: call before pushing a frame's quads). */
  reserve(n: number) {
    if (n <= this.capacity) return;
    const cap = Math.max(n, Math.ceil(this.capacity * 1.5), 256);
    this.bytes = new ArrayBuffer(cap * INSTANCE_BYTES);
    this.u8 = new Uint8Array(this.bytes);
    this.f32 = new Float32Array(this.bytes);
    this.u16 = new Uint16Array(this.bytes);
    this.u32 = new Uint32Array(this.bytes);
  }

  push(x: number, y: number, w: number, h: number, u: number, v: number, rgba: number) {
    const k = this.count++;
    const f = k * 6;
    this.f32[f] = x;
    this.f32[f + 1] = y;
    this.f32[f + 2] = w;
    this.f32[f + 3] = h;
    this.u16[k * 12 + 8] = u;
    this.u16[k * 12 + 9] = v;
    this.u32[f + 5] = rgba;
  }

  /** Quad k as plain numbers (for tests). */
  read(k: number) {
    const f = k * 6;
    const word = this.u32[f + 5];
    const bytes = new Uint8Array(this.bytes, k * INSTANCE_BYTES + 20, 4);
    return {
      x: this.f32[f], y: this.f32[f + 1], w: this.f32[f + 2], h: this.f32[f + 3],
      u: this.u16[k * 12 + 8], v: this.u16[k * 12 + 9],
      rgba: [bytes[0], bytes[1], bytes[2], bytes[3]] as [number, number, number, number], word,
    };
  }
}

/** A grain's alpha level from its energy and twinkle (as AsciiRenderer.drawTrail). */
export function grainLevel(energy: number, twinkle: number) {
  return clamp(Math.floor(energy * twinkle * 4 * ALPHA_LEVELS) - 1, 0, ALPHA_LEVELS - 1);
}

/** The twinkle's phase per cell (hash3(col, row, 3) × 40), worked out once per grid. */
export function twinklePhases(cols: number, rows: number, out = new Float64Array(cols * rows)) {
  for (let i = 0; i < cols * rows; i++) out[i] = hash3(i % cols, (i / cols) | 0, 3) * 40;
  return out;
}

/** Small grain side, CSS px (large ones, energy > 0.6, are one px bigger). */
export const grainSize = (cw: number) => Math.max(2, Math.round(cw * 0.19));

/**
 * Each alpha level's colour word for a trail: trailRGB at palette.trailAlpha × (level + 1) / 6,
 * the alpha rounded the way the 2D renderer's rgba() style string rounds it.
 */
export function grainWords(rgb: readonly number[], trailAlpha: number, out = new Uint32Array(ALPHA_LEVELS)) {
  const r = clamp(Math.round(rgb[0]), 0, 255);
  const g = clamp(Math.round(rgb[1]), 0, 255);
  const b = clamp(Math.round(rgb[2]), 0, 255);
  for (let l = 0; l < ALPHA_LEVELS; l++) {
    const a = Number(((trailAlpha * (l + 1)) / ALPHA_LEVELS).toFixed(3));
    out[l] = rgbaWord(r, g, b, Math.round(a * 255));
  }
  return out;
}

/** What the cells are drawn on: their grid and the pixel ratio. */
export interface Frame {
  cols: number;
  cells: number;
  cw: number;
  ch: number;
  dpr: number;
  /** Each column's and row's device position (whole px) and quarter-px remainder (see cellOrigins). */
  colX: CellOrigins;
  rowY: CellOrigins;
}

/** Glyph phases: the remainder of a cell's device position past a whole pixel, in quarters. */
export const PHASES = 4;

export interface CellOrigins {
  /** Whole device px. */
  px: Int32Array;
  /** Quarters of a px past it, 0–3. */
  phase: Uint8Array;
}

/**
 * Where each of `count` cells of `cell` CSS px starts on the device: k × cell × dpr, rounded to a
 * quarter px (the 2D canvas places text to a quarter px too), split into whole px and quarters.
 * At a whole pixel ratio every phase is 0; at 1.5 every other cell starts half a px in.
 */
export function cellOrigins(count: number, cell: number, dpr: number): CellOrigins {
  const px = new Int32Array(count);
  const phase = new Uint8Array(count);
  for (let k = 0; k < count; k++) {
    const q = Math.round(k * cell * dpr * PHASES);
    px[k] = Math.floor(q / PHASES);
    phase[k] = q - px[k] * PHASES;
  }
  return { px, phase };
}

/**
 * One trail field's grains (energy ≥ 0.12 and not under a solid cell), at their alpha level's
 * colour, sized and placed as AsciiRenderer.drawTrail does (CSS px rounded, then × dpr).
 */
export function pushGrains(
  batch: QuadBatch, f: Frame, energy: Float32Array, cellFlag: Uint8Array, phases: Float64Array, t: number, words: Uint32Array,
) {
  const { cols, cw, ch, dpr } = f;
  const small = grainSize(cw);
  const t5 = t * 5;
  for (let i = 0; i < f.cells; i++) {
    const e = energy[i];
    if (e < 0.12 || cellFlag[i] === CELL_SOLID) continue;
    const level = grainLevel(e, 0.75 + 0.25 * Math.sin(t5 + phases[i]));
    const col = i % cols;
    const row = (i / cols) | 0;
    const size = e > 0.6 ? small + 1 : small;
    const x = Math.round(col * cw + cw * 0.5 - size / 2);
    const y = Math.round(row * ch + ch * 0.6 - size / 2);
    batch.push(x * dpr, y * dpr, size * dpr, size * dpr, SOLID, SOLID, words[level]);
  }
}

/** The blocks of colour under solid cells, inset 1 CSS px as in AsciiRenderer.drawCells. */
export function pushBlocks(batch: QuadBatch, f: Frame, cellFlag: Uint8Array, cellFill: Uint32Array) {
  const { cols, cw, ch, dpr } = f;
  const w = (cw - 1) * dpr;
  const h = (ch - 1) * dpr;
  for (let i = 0; i < f.cells; i++) {
    if (cellFlag[i] !== CELL_SOLID) continue;
    batch.push(((i % cols) * cw + 1) * dpr, (((i / cols) | 0) * ch + 1) * dpr, w, h, SOLID, SOLID, opaqueWord(cellFill[i]));
  }
}

/** Where a slot is in the atlas and how big, device px. */
export interface AtlasGeometry {
  /** Slot size including the padding on every side. */
  slotW: number;
  slotH: number;
  /** Room around the cell for glyph ink that spills past it. */
  pad: number;
}

/** Slots one cell (device px, rounded up) plus padding on each side, so a glyph that spills isn't cut. */
export function atlasGeometry(cw: number, ch: number, dpr: number): AtlasGeometry {
  const pad = Math.ceil(2 * dpr);
  return { slotW: Math.ceil(cw * dpr) + 2 * pad, slotH: Math.ceil(ch * dpr) + 2 * pad, pad };
}

/** Texel origin of a slot. */
export function slotOrigin(slot: number, g: AtlasGeometry) {
  return { u: (slot % ATLAS_COLS) * g.slotW, v: Math.floor(slot / ATLAS_COLS) * g.slotH };
}

/** Atlas rows for this many slots: a power of two, at least 8 (it doubles when full). */
export function atlasRows(slots: number) {
  let rows = 8;
  while (rows * ATLAS_COLS < slots) rows *= 2;
  return rows;
}

/**
 * The glyphs, each a padded slot of the atlas on the cell's whole device pixel, so the atlas's
 * texels land 1:1 on the screen's. A cell that starts part way into a pixel (pixel ratio 1.5)
 * takes a variant of the glyph drawn that far into its slot. slots[variant] maps a char code to
 * its slot (-1, or no table: not in the atlas yet); missing() adds one and returns its slot.
 */
export function pushGlyphs(
  batch: QuadBatch, f: Frame, g: AtlasGeometry, cellFlag: Uint8Array, cellColor: Uint32Array, cellGlyph: Uint16Array,
  slots: readonly (Int16Array | null)[], missing: (code: number, variant: number) => number,
) {
  const { cols, colX, rowY } = f;
  const { slotW, slotH, pad } = g;
  for (let i = 0; i < f.cells; i++) {
    if (!cellFlag[i]) continue;
    const col = i % cols;
    const row = (i / cols) | 0;
    const code = cellGlyph[i];
    // Its column's and row's phases (always 0 at a whole pixel ratio).
    const variant = colX.phase[col] * PHASES + rowY.phase[row];
    const table = slots[variant];
    let slot = table ? table[code] : -1;
    if (slot < 0) slot = missing(code, variant);
    batch.push(
      colX.px[col] - pad, rowY.px[row] - pad, slotW, slotH,
      (slot % ATLAS_COLS) * slotW, Math.floor(slot / ATLAS_COLS) * slotH, opaqueWord(cellColor[i]),
    );
  }
}

/** The grid's colour word at the grid knob, the alpha rounded as paintGrid's style string has it. */
export function gridWord(grid: readonly number[], knob: number) {
  const a = Number((grid[3] * knob).toFixed(3));
  return rgbaWord(grid[0], grid[1], grid[2], Math.round(clamp(a, 0, 1) * 255));
}

/**
 * The faint cell grid as paintGrid strokes it: a 1 device px line at round(k × cell × dpr) (the
 * stroke at that + 0.5 covers exactly that pixel) for k = 0 … ceil(length / cell), the whole
 * height (or width) of the canvas. W and H are the canvas's CSS size.
 */
export function pushGrid(batch: QuadBatch, f: Frame, W: number, H: number, word: number) {
  const { cw, ch, dpr } = f;
  const DW = Math.round(W * dpr);
  const DH = Math.round(H * dpr);
  for (let c = 0; c <= Math.ceil(W / cw); c++) {
    const x = Math.round(c * cw * dpr);
    if (x < DW) batch.push(x, 0, 1, DH, SOLID, SOLID, word);
  }
  for (let r = 0; r <= Math.ceil(H / ch); r++) {
    const y = Math.round(r * ch * dpr);
    if (y < DH) batch.push(0, y, DW, 1, SOLID, SOLID, word);
  }
}

// ── GL ────────────────────────────────────────────────────────────────

type GL = WebGLRenderingContext | WebGL2RenderingContext;

const CONTEXT_OPTIONS: WebGLContextAttributes = {
  alpha: false,
  antialias: false,
  depth: false,
  stencil: false,
  premultipliedAlpha: true,
  // So toBlob, captureStream and drawImage of the canvas (the engine's exports) see the frame.
  preserveDrawingBuffer: true,
};

const PRECISION = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
`;

// A quad covers the whole pixels its rect touches; the fragment shader works out how much of each
// pixel the rect covers, so a rect on fractional pixels (a pixel ratio of 1.5) gets the soft edge
// the 2D canvas gives it. Glyph quads sit on whole pixels, so their atlas texels map 1:1.
// a_uv.x == 65535 (SOLID) marks a quad of plain colour.
const QUAD_VERTEX = `attribute vec2 a_corner;
attribute vec4 a_rect;
attribute vec2 a_uv;
attribute vec4 a_color;
uniform vec2 u_view;
uniform vec2 u_atlas;
varying vec2 v_uv;
varying vec2 v_pos;
varying vec4 v_rect;
varying vec4 v_color;
void main() {
  vec2 lo = floor(a_rect.xy);
  vec2 hi = ceil(a_rect.xy + a_rect.zw);
  vec2 p = mix(lo, hi, a_corner);
  // A solid quad samples the middle of the white slot; a glyph its slot, texel for pixel.
  v_uv = (a_uv.x == 65535.0 ? vec2(0.5) : a_uv + p - a_rect.xy) / u_atlas;
  v_pos = p;
  v_rect = vec4(a_rect.xy, a_rect.xy + a_rect.zw);
  v_color = a_color;
  gl_Position = vec4(p.x / u_view.x * 2.0 - 1.0, 1.0 - p.y / u_view.y * 2.0, 0.0, 1.0);
}`;

const QUAD_FRAGMENT = `${PRECISION}
uniform sampler2D u_tex;
varying vec2 v_uv;
varying vec2 v_pos;
varying vec4 v_rect;
varying vec4 v_color;
void main() {
  vec2 cover = clamp(min(v_pos + 0.5, v_rect.zw) - max(v_pos - 0.5, v_rect.xy), 0.0, 1.0);
  float a = v_color.a * texture2D(u_tex, v_uv).a * cover.x * cover.y;
  gl_FragColor = vec4(v_color.rgb * a, a);
}`;

const A_CORNER = 0;
const A_RECT = 1;
const A_UV = 2;
const A_COLOR = 3;

interface Instancing {
  draw(mode: number, first: number, count: number, instances: number): void;
  divisor(index: number, divisor: number): void;
}

/** Everything that lives in the GL context, made again after the context is restored. */
interface Resources {
  quad: WebGLProgram;
  quadU: { view: WebGLUniformLocation | null; atlas: WebGLUniformLocation | null; tex: WebGLUniformLocation | null };
  corners: WebGLBuffer;
  instances: WebGLBuffer;
  /** Bytes allocated for instances on the GPU. */
  instanceBytes: number;
  atlas: WebGLTexture;
  instancing: Instancing;
}

function instancingOf(gl: GL): Instancing | null {
  if (typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext) {
    return { draw: (m, f, c, n) => gl.drawArraysInstanced(m, f, c, n), divisor: (i, d) => gl.vertexAttribDivisor(i, d) };
  }
  const ext = gl.getExtension("ANGLE_instanced_arrays");
  if (!ext) return null;
  return { draw: (m, f, c, n) => ext.drawArraysInstancedANGLE(m, f, c, n), divisor: (i, d) => ext.vertexAttribDivisorANGLE(i, d) };
}

function compile(gl: GL, vertex: string, fragment: string) {
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      throw new Error(`WebGL shader: ${gl.getShaderInfoLog(shader)}`);
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.bindAttribLocation(program, A_CORNER, "a_corner");
  gl.bindAttribLocation(program, A_RECT, "a_rect");
  gl.bindAttribLocation(program, A_UV, "a_uv");
  gl.bindAttribLocation(program, A_COLOR, "a_color");
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`WebGL program: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

function newTexture(gl: GL) {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function getGL(canvas: HTMLCanvasElement | OffscreenCanvas): GL | null {
  const c = canvas as HTMLCanvasElement;
  return (c.getContext("webgl2", CONTEXT_OPTIONS) as WebGL2RenderingContext | null)
    ?? (c.getContext("webgl", CONTEXT_OPTIONS) as WebGLRenderingContext | null);
}

let supportedCache: boolean | undefined;

/**
 * Paints the cells with WebGL: the background grid, trails as grains, then blocks and glyphs, in
 * a clear and one instanced draw call a frame. Same surface as AsciiRenderer, so an engine can use either. A canvas
 * keeps the first kind of context it is asked for, so choose before anything calls getContext.
 */
export class WebGLRenderer extends CellRenderer {
  private gl: GL;
  private gl2: boolean;
  private res: Resources | null = null;
  /** The context is lost: frames are worked out but not drawn until it comes back. */
  private lost = false;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private fontFamily = "ui-monospace, Menlo, monospace";
  private font = "";
  /** Accepted for AsciiRenderer's API; glyphs always come from the atlas here. */
  glyphMode: GlyphMode = "atlas";
  /** Caps tuning.detail (auto quality lowers it). Call resize() after changing it. */
  maxDetail = Infinity;

  private readonly batch = new QuadBatch();
  private phases = new Float64Array(0);
  private readonly frame: Frame = {
    cols: 0, cells: 0, cw: 0, ch: 0, dpr: 1, colX: cellOrigins(0, 1, 1), rowY: cellOrigins(0, 1, 1),
  };
  /** Flocks drawn in the last frame (to paint it again after a context restore). */
  private lastDrawn = 0;

  // Colours, set in repaint(): the background, the grid's word and each trail's grain words.
  private background: readonly number[] = [0, 0, 0];
  private grid = 0;
  private grainWordsOf = new Map<object, Uint32Array>();

  // Glyph atlas: a 2D canvas the glyphs are drawn into, uploaded as a texture.
  private atlas: HTMLCanvasElement | null = null;
  private atlasCtx: CanvasRenderingContext2D | null = null;
  private atlasGeom: AtlasGeometry = { slotW: 1, slotH: 1, pad: 0 };
  /** Per glyph variant (see pushGlyphs), char code → slot (-1: not drawn yet); made when first needed. */
  private readonly slots: (Int16Array | null)[] = new Array(PHASES * PHASES).fill(null);
  private slotCount = 0;
  private atlasFor = { font: "", cw: 0, ch: 0, dpr: 0 };
  private atlasDirty = true;
  private readonly addGlyph = (code: number, variant: number) => this.slotOf(code, variant);

  /** WebGL (2 or 1 with instancing) can be had here. */
  static supported(): boolean {
    if (supportedCache !== undefined) return supportedCache;
    supportedCache = false;
    try {
      if (typeof document === "undefined") return false;
      const gl = getGL(document.createElement("canvas"));
      if (gl) {
        supportedCache = instancingOf(gl) !== null;
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch (_) {
      supportedCache = false;
    }
    return supportedCache;
  }

  constructor(private canvas: HTMLCanvasElement, tuning: Tuning) {
    super(tuning);
    const gl = getGL(canvas);
    if (!gl) throw new Error("WebGL unavailable");
    this.gl = gl;
    this.gl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
    this.res = this.createResources();
    if (!this.res) throw new Error("WebGL instancing unavailable");
    canvas.addEventListener("webglcontextlost", this.onLost);
    canvas.addEventListener("webglcontextrestored", this.onRestored);
    // (repaint() ran inside super() before this class's fields existed.)
    this.setTheme(this.theme);
  }

  /** Which WebGL the renderer got. */
  get api(): "webgl2" | "webgl" {
    return this.gl2 ? "webgl2" : "webgl";
  }

  /** Whether the context is lost right now (frames are skipped until it is restored). */
  get contextLost() {
    return this.lost;
  }

  /** Let go of the GL resources and the context listeners. */
  dispose() {
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored);
    this.freeResources();
  }

  private onLost = (e: Event) => {
    // Without preventDefault the context never comes back.
    e.preventDefault();
    this.lost = true;
    this.res = null;
  };

  private onRestored = () => {
    this.lost = false;
    this.res = this.createResources();
    this.atlasDirty = true;
    // Paint the last frame again from the cells and trails as they are.
    if (this.res && this.lastDrawn > 0) this.paint(this.lastDrawn);
  };

  private createResources(): Resources | null {
    const gl = this.gl;
    if (gl.isContextLost()) return null;
    const instancing = instancingOf(gl);
    if (!instancing) return null;
    const quad = compile(gl, QUAD_VERTEX, QUAD_FRAGMENT);
    const corners = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const u = (p: WebGLProgram, name: string) => gl.getUniformLocation(p, name);
    return {
      quad,
      quadU: { view: u(quad, "u_view"), atlas: u(quad, "u_atlas"), tex: u(quad, "u_tex") },
      corners,
      instances: gl.createBuffer()!,
      instanceBytes: 0,
      atlas: newTexture(gl),
      instancing,
    };
  }

  private freeResources() {
    const { gl, res } = this;
    this.res = null;
    if (!res || gl.isContextLost()) return;
    gl.deleteProgram(res.quad);
    gl.deleteBuffer(res.corners);
    gl.deleteBuffer(res.instances);
    gl.deleteTexture(res.atlas);
  }

  /** Draw the atlas's glyphs again (e.g. once a webfont has loaded). */
  invalidateGlyphs() {
    this.atlasFor.font = "";
  }

  setFontFamily(family: string) {
    if (family) this.fontFamily = family;
    this.font = `600 ${Math.round(this.ch * 0.74)}px ${this.fontFamily}`;
  }

  /** The detail in effect: the first animal's knob, capped by maxDetail. */
  get detail() {
    return Math.min(this.layers[0].tuning.detail, this.maxDetail);
  }

  resize(width: number, height: number, dpr: number) {
    this.width = width;
    this.height = height;
    this.dpr = dpr;
    const cw = clamp(Math.round(width / 124 / this.detail), 5, 24);
    const ch = Math.round(cw * 1.45);
    if (this.resizeCells(Math.ceil(width / cw), Math.ceil(height / ch), cw, ch) || this.phases.length !== this.cols * this.rows) {
      this.phases = twinklePhases(this.cols, this.rows);
    }
    this.frame.colX = cellOrigins(this.cols + 1, cw, dpr);
    this.frame.rowY = cellOrigins(this.rows + 1, ch, dpr);
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.setFontFamily(this.fontFamily);
    this.lastDrawn = 0;
  }

  /** After a theme, animal, hue or grid change (restyle() has set every layer's trail colour). */
  protected repaint() {
    // (Called from CellRenderer's constructor before this class's fields exist.)
    if (!this.grainWordsOf) return;
    const { background, grid, trailAlpha } = this.palette;
    this.background = background;
    this.grid = gridWord(grid, this.layers[0].tuning.grid);
    this.grainWordsOf.clear();
    for (const layer of this.allLayers()) this.grainWordsOf.set(layer, grainWords(layer.trailRGB, trailAlpha));
  }

  /**
   * Draw a frame: one flock, or several sharing the screen (in the order setAnimals() was given
   * their animals). dt is the time since the last frame, s. While the context is lost the frame
   * is still worked out (trails keep spreading), just not drawn.
   */
  render(flocks: Flock<any> | readonly Flock<any>[], dt: number) {
    const n = this.draw(flocks, dt);
    if (n === 0) return;
    this.lastDrawn = n;
    if (this.lost || !this.res) return;
    this.paint(n);
  }

  /** Put the cells and trails, as they are, on the canvas. */
  private paint(n: number) {
    const { gl, res, canvas } = this;
    if (!res || gl.isContextLost()) return;
    const W = canvas.width;
    const H = canvas.height;
    if (W === 0 || H === 0) return;

    this.packFrame(n);

    gl.viewport(0, 0, W, H);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    // The background, then grid lines, grains, blocks and glyphs: one instanced draw, in that order.
    const [br, bg, bb] = this.background;
    gl.clearColor(br / 255, bg / 255, bb / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const count = this.batch.count;
    if (count === 0) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, res.atlas);
    if (this.atlasDirty) this.uploadAtlas();
    gl.useProgram(res.quad);
    gl.uniform1i(res.quadU.tex, 0);
    gl.uniform2f(res.quadU.view, W, H);
    gl.uniform2f(res.quadU.atlas, this.atlas!.width, this.atlas!.height);

    gl.bindBuffer(gl.ARRAY_BUFFER, res.corners);
    gl.enableVertexAttribArray(A_CORNER);
    gl.vertexAttribPointer(A_CORNER, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, res.instances);
    const bytes = count * INSTANCE_BYTES;
    if (res.instanceBytes < bytes) {
      res.instanceBytes = this.batch.bytes.byteLength;
      gl.bufferData(gl.ARRAY_BUFFER, res.instanceBytes, gl.DYNAMIC_DRAW);
    }
    // WebGL 2 can upload part of an array without a view of it; WebGL 1 needs one (a small object).
    if (this.gl2) (gl as WebGL2RenderingContext).bufferSubData(gl.ARRAY_BUFFER, 0, this.batch.u8, 0, bytes);
    else gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.batch.u8.subarray(0, bytes));
    const { instancing } = res;
    gl.enableVertexAttribArray(A_RECT);
    gl.vertexAttribPointer(A_RECT, 4, gl.FLOAT, false, INSTANCE_BYTES, 0);
    instancing.divisor(A_RECT, 1);
    gl.enableVertexAttribArray(A_UV);
    gl.vertexAttribPointer(A_UV, 2, gl.UNSIGNED_SHORT, false, INSTANCE_BYTES, 16);
    instancing.divisor(A_UV, 1);
    gl.enableVertexAttribArray(A_COLOR);
    gl.vertexAttribPointer(A_COLOR, 4, gl.UNSIGNED_BYTE, true, INSTANCE_BYTES, 20);
    instancing.divisor(A_COLOR, 1);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    instancing.draw(gl.TRIANGLE_STRIP, 0, 4, count);

    for (let a = A_RECT; a <= A_COLOR; a++) {
      instancing.divisor(a, 0);
      gl.disableVertexAttribArray(a);
    }
  }

  /** Fill the batch: the grid, every trail's grains (overlays first), then blocks, then glyphs. */
  private packFrame(n: number) {
    const { batch, frame: f, layers, overlays, cellFlag } = this;
    const cells = this.cols * this.rows;
    f.cols = this.cols;
    f.cells = cells;
    f.cw = this.cw;
    f.ch = this.ch;
    f.dpr = this.dpr;
    this.ensureAtlas();
    batch.count = 0;
    batch.reserve(cells * (overlays.length + n + 2) + this.cols + this.rows + 2);
    pushGrid(batch, f, this.width, this.height, this.grid);
    const t = this.pen.t;
    for (let k = 0; k < overlays.length; k++) this.pushTrail(overlays[k].layer, t);
    for (let k = 0; k < n; k++) this.pushTrail(layers[k], t);
    pushBlocks(batch, f, cellFlag, this.cellFill);
    pushGlyphs(batch, f, this.atlasGeom, cellFlag, this.cellColor, this.cellGlyph, this.slots, this.addGlyph);
  }

  private pushTrail(layer: { energy: Float32Array; trailRGB: readonly number[] }, t: number) {
    let words = this.grainWordsOf.get(layer);
    if (!words) {
      // (A layer restyle() hasn't seen: not expected, but cheap to cover.)
      words = grainWords(layer.trailRGB, this.palette.trailAlpha);
      this.grainWordsOf.set(layer, words);
    }
    pushGrains(this.batch, this.frame, layer.energy, this.cellFlag, this.phases, t, words);
  }

  // ── glyph atlas ──

  /** Start the atlas afresh when the font, the cell size or the pixel ratio has changed. */
  private ensureAtlas() {
    const { font, cw, ch, dpr, atlasFor: k } = this;
    if (k.font === font && k.cw === cw && k.ch === ch && k.dpr === dpr && this.atlasCtx) return;
    k.font = font;
    k.cw = cw;
    k.ch = ch;
    k.dpr = dpr;
    const geom = (this.atlasGeom = atlasGeometry(cw, ch, dpr));
    for (const table of this.slots) table?.fill(-1);
    this.slotCount = 0;
    const atlas = (this.atlas ??= document.createElement("canvas"));
    atlas.width = geom.slotW * ATLAS_COLS;
    atlas.height = geom.slotH * atlasRows(1 + 95 + ATLAS_EXTRA.length);
    const g = (this.atlasCtx = atlas.getContext("2d"));
    if (!g) throw new Error("2D canvas unavailable");
    g.clearRect(0, 0, atlas.width, atlas.height);
    // Slot 0: opaque white, for grains and blocks.
    g.fillStyle = "#fff";
    g.fillRect(0, 0, geom.slotW, geom.slotH);
    this.slotCount = 1;
    // Every printable ASCII glyph and the few others animals use, up front, on whole pixels.
    for (let c = 32; c < 127; c++) this.slotOf(c, 0);
    for (const c of ATLAS_EXTRA) this.slotOf(c.charCodeAt(0), 0);
    this.atlasDirty = true;
  }

  /**
   * The glyph's slot in a variant, drawing it into the atlas the first time (doubling the atlas if
   * it's full).
   */
  private slotOf(code: number, variant: number) {
    const table = (this.slots[variant] ??= new Int16Array(65536).fill(-1));
    const known = table[code];
    if (known >= 0) return known;
    const atlas = this.atlas!;
    let g = this.atlasCtx!;
    const { slotH, pad } = this.atlasGeom;
    const slot = this.slotCount++;
    // (Past what a slot index holds, which no animal comes near: draw a blank.)
    if (slot > 32767) return this.slots[0]![32];
    const rows = atlasRows(this.slotCount);
    if (rows * slotH > atlas.height) {
      const old = document.createElement("canvas");
      old.width = atlas.width;
      old.height = atlas.height;
      old.getContext("2d")!.drawImage(atlas, 0, 0);
      atlas.height = rows * slotH;
      g = this.atlasCtx = atlas.getContext("2d")!;
      g.drawImage(old, 0, 0);
    }
    table[code] = slot;
    this.atlasDirty = true;
    const { u, v } = slotOrigin(slot, this.atlasGeom);
    // The same font, size and place in the cell as AsciiRenderer's fillText, in white, starting as
    // far into a pixel as the cells of this variant do.
    const dx = Math.floor(variant / PHASES) / PHASES;
    const dy = (variant % PHASES) / PHASES;
    g.setTransform(this.dpr, 0, 0, this.dpr, u + pad + dx, v + pad + dy);
    g.font = this.font;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#fff";
    g.fillText(String.fromCharCode(code), this.cw / 2, this.ch / 2 + 1);
    g.setTransform(1, 0, 0, 1, 0, 0);
    return slot;
  }

  private uploadAtlas() {
    const gl = this.gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.atlas!);
    this.atlasDirty = false;
  }
}
