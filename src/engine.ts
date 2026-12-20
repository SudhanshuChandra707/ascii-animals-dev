import { ANIMALS, type AnimalKey } from "./animals";
import { Flock, type Animal, type Cursor, type CursorMode, type Tuning } from "./flock";
import { GifEncoder } from "./gif";
import { pickGlyphMode, QualityGovernor } from "./quality";
import { AsciiRenderer, type GlyphMode, type Theme } from "./renderer";
import { Weather, type WeatherKind } from "./weather";
import { WebGLRenderer } from "./webgl";

const STEP = 1 / 60;

/** A built-in animal by name, or any Animal definition. */
const resolve = (animal: AnimalKey | Animal<any>) => (typeof animal === "string" ? ANIMALS[animal] : animal);
const MAX_STEPS = 4;
/** With reduced motion, how far a click jumps ahead (0.75 s) before drawing the next still. */
const REACTION_STEPS = 45;
/** Knobs that belong to the whole picture (the cell grid), so set() applies them to every animal. */
const GLOBAL_KNOBS = new Set(["detail", "grid"]);
/** Smoothing time constant for fps and frame time, s. */
const SMOOTHING = 0.5;
/** How often "stats" fires, s. */
const STATS_EVERY = 0.5;

/**
 * One animal of a scene: by name, an Animal definition, or either with its own knob overrides and
 * share (its population in the mix as a fraction of what it would be alone; by default about
 * 0.9/√n for n animals, 1 alone).
 */
export type SceneAnimal =
  | AnimalKey
  | Animal<any>
  | { animal: AnimalKey | Animal<any>; tuning?: Partial<Tuning>; share?: number };

export type GlyphSetting = GlyphMode | "auto";
export type RendererKind = "canvas" | "webgl";

export interface EngineStats {
  /** Smoothed frames per second. */
  fps: number;
  /** Smoothed time spent stepping and drawing a frame, ms. */
  frameMs: number;
  /** The ASCII detail in effect (auto quality may hold it below the knob). */
  detail: number;
  /** Auto quality's multiplier on density (1 when it isn't cutting). */
  density: number;
}

export interface EngineEvents {
  stats: EngineStats;
}

export interface EngineOptions {
  /** One animal (ignored when `animals` is given). */
  animal?: AnimalKey | Animal<any>;
  /** Several animals sharing the screen, e.g. SCENES.pond.animals. */
  animals?: readonly SceneAnimal[];
  /** Pins the population (each animal's, times its share in a mix). */
  count?: number;
  theme?: Theme;
  /** Overrides for every animal's knobs (a SceneAnimal's own tuning goes on top). */
  tuning?: Partial<Tuning>;
  /** Trade detail, then density, for frame rate when it runs slow. Off by default. */
  autoQuality?: boolean;
  /** Draw at most this many frames a second (e.g. 30 to save battery); 0, the default, is uncapped. */
  maxFps?: number;
  /**
   * How glyphs are drawn: "text" (each with fillText, the reference look), "atlas" (pre-drawn
   * glyphs stamped and coloured in one pass, for browsers where that's faster) or "auto" (the
   * default): text on computers; on phones and tablets (a coarse pointer) it times a moment of
   * each and keeps the atlas only if it's clearly faster there.
   */
  glyphs?: GlyphSetting;
  /**
   * What paints the cells: "canvas" (2D canvas, the default) or "webgl" (the same picture on the
   * GPU in one draw call; falls back to canvas where WebGL isn't available). Fixed for the
   * engine's life: a canvas only ever has one kind of context.
   */
  renderer?: RendererKind;
  cursor?: CursorMode;
  /** 0–2, 1 by default. */
  cursorStrength?: number;
  weather?: WeatherKind;
}

interface Member {
  animal: Animal<any>;
  tuning: Tuning;
  flock: Flock<any>;
  share: number;
}

/**
 * Wires Flocks + an AsciiRenderer to a canvas: fixed-timestep loop, resize,
 * click-to-startle, switching animals (one, or several sharing the screen),
 * the pointer, weather, stats and auto quality, exports, pausing off-screen,
 * and prefers-reduced-motion.
 */
export class AnimalEngine {
  private members: Member[] = [];
  private flocks: Flock<any>[] = [];
  private renderer: AsciiRenderer | WebGLRenderer;
  private count?: number;
  private overrides?: Partial<Tuning>;
  private raf = 0;
  private last = 0;
  private acc = 0;
  private visible = true;
  private reducedMotion: MediaQueryList;
  private resizeObserver: ResizeObserver;
  private intersectionObserver: IntersectionObserver;
  private disposed = false;
  private halted = false;
  private rect = { left: 0, top: 0 };

  private readonly cursorState: Cursor = { x: 0, y: 0, active: false, mode: "off", strength: 1 };
  private weather: Weather | null = null;
  private removeWeather: (() => void) | null = null;

  private readonly quality = new QualityGovernor();
  /** Frame cap (0: none). */
  private cap = 0;
  private glyphSetting: GlyphSetting = "auto";
  /** Auto on a touch device: timing each way of drawing glyphs, frame by frame. */
  private glyphTrial: { frames: number; text: number[]; atlas: number[] } | null = null;
  private smoothFps = 0;
  private smoothMs = 0;
  private statsAt = 0;
  private clock = 0;
  private listeners: { [K in keyof EngineEvents]: Set<(e: EngineEvents[K]) => void> } = { stats: new Set() };
  private recording: { recorder: MediaRecorder; stream: MediaStream; timer: ReturnType<typeof setTimeout> } | null = null;
  /** A GIF being captured: its frame timer and how to abandon it. */
  private gifCapture: { timer: ReturnType<typeof setTimeout>; fail: (e: Error) => void } | null = null;

  /** count pins the population; tuning overrides any of the animals' defaults. */
  constructor(
    private canvas: HTMLCanvasElement,
    {
      animal = "butterflies",
      animals,
      count,
      theme = "light",
      tuning,
      autoQuality = false,
      maxFps = 0,
      glyphs = "auto",
      renderer = "canvas",
      cursor = "off",
      cursorStrength = 1,
      weather = "clear",
    }: EngineOptions = {},
  ) {
    this.count = count;
    this.overrides = tuning;
    const initial = { ...resolve(animal).defaults } as Tuning;
    this.renderer = AnimalEngine.makeRenderer(canvas, initial, renderer);
    this.renderer.setFontFamily(getComputedStyle(canvas).fontFamily);
    this.build(animals?.length ? animals : [animal]);
    this.renderer.setTheme(theme);
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.quality.setEnabled(autoQuality);
    this.maxFps = maxFps;
    this.useGlyphs(glyphs);
    this.cursorState.mode = cursor;
    this.cursorState.strength = cursorStrength;
    if (weather !== "clear") this.applyWeather(weather);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.intersectionObserver = new IntersectionObserver(([entry]) => {
      this.visible = entry.isIntersecting;
      this.schedule();
    });
    this.intersectionObserver.observe(canvas);

    this.reducedMotion.addEventListener("change", this.onMotionPreference);
    window.addEventListener("pointerdown", this.onPointerDown, { passive: true });
    window.addEventListener("pointermove", this.onPointerMove, { passive: true });
    window.addEventListener("pointerup", this.onPointerUp, { passive: true });
    window.addEventListener("pointercancel", this.onPointerGone, { passive: true });
    window.addEventListener("blur", this.onPointerGone);
    document.documentElement.addEventListener("pointerleave", this.onPointerGone);

    this.resize();
    // Canvas text can't trigger a webfont load; once the mono face is in, redraw.
    document.fonts?.load(`600 16px ${getComputedStyle(canvas).fontFamily}`).then(() => {
      // Atlas glyphs drawn before the font arrived are the fallback's: draw them again.
      this.renderer.invalidateGlyphs();
      if (!this.disposed && this.reducedMotion.matches) this.drawStill();
    });
    this.schedule();
  }

  /** Stop drawing and let go of everything: listeners, observers, a recording in progress. */
  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    this.intersectionObserver.disconnect();
    this.reducedMotion.removeEventListener("change", this.onMotionPreference);
    window.removeEventListener("pointerdown", this.onPointerDown);
    window.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("pointerup", this.onPointerUp);
    window.removeEventListener("pointercancel", this.onPointerGone);
    window.removeEventListener("blur", this.onPointerGone);
    document.documentElement.removeEventListener("pointerleave", this.onPointerGone);
    this.removeWeather?.();
    this.removeWeather = null;
    if (this.renderer instanceof WebGLRenderer) this.renderer.dispose();
    if (this.recording) {
      clearTimeout(this.recording.timer);
      if (this.recording.recorder.state !== "inactive") this.recording.recorder.stop();
      for (const track of this.recording.stream.getTracks()) track.stop();
      this.recording = null;
    }
    if (this.gifCapture) {
      clearTimeout(this.gifCapture.timer);
      this.gifCapture.fail(new Error("The engine was destroyed"));
      this.gifCapture = null;
    }
    this.listeners.stats.clear();
  }

  /** WebGL if asked for and available (a failure before any context exists falls back), else the 2D canvas. */
  private static makeRenderer(canvas: HTMLCanvasElement, tuning: Tuning, kind: RendererKind) {
    if (kind === "webgl" && WebGLRenderer.supported()) {
      try {
        return new WebGLRenderer(canvas, tuning);
      } catch {
        // No WebGL context after all (none was made, so the canvas can still go 2D).
      }
    }
    return new AsciiRenderer(canvas, tuning);
  }

  // ── animals ───────────────────────────────────────────────────────

  /** The first animal (the single-animal API's animal). */
  get animal(): Animal<any> {
    return this.members[0].animal;
  }

  /** The first animal's live knobs; change them through set() so resizes and repaints happen. */
  get tuning(): Tuning {
    return this.members[0].tuning;
  }

  /** Every animal on screen, in draw order of their layers. */
  get animals(): Animal<any>[] {
    return this.members.map((m) => m.animal);
  }

  /** Swap in another animal with its own defaults (plus any overrides); the screen fills with it at once. */
  setAnimal(animal: AnimalKey | Animal<any>, tuning?: Partial<Tuning>) {
    this.overrides = undefined;
    this.build([{ animal, tuning }]);
    this.resize();
  }

  /** Several animals sharing the screen (e.g. SCENES.night.animals); the screen fills with them at once. */
  setAnimals(animals: readonly SceneAnimal[]) {
    if (animals.length === 0) throw new Error("setAnimals needs at least one animal");
    this.overrides = undefined;
    this.build(animals);
    this.resize();
  }

  private build(list: readonly SceneAnimal[]) {
    const fallback = list.length === 1 ? 1 : 0.9 / Math.sqrt(list.length);
    const seen = new Set<string>();
    this.members = list.map((entry) => {
      const spec = typeof entry === "object" && "animal" in entry && !("update" in entry) ? entry : { animal: entry as AnimalKey | Animal<any> };
      const animal = resolve(spec.animal);
      if (seen.has(animal.key)) throw new Error(`"${animal.key}" is in the scene twice`);
      seen.add(animal.key);
      const tuning = { ...animal.defaults, ...this.overrides, ...spec.tuning } as Tuning;
      const share = spec.share ?? fallback;
      const count = this.count === undefined ? undefined : Math.max(1, Math.round(this.count * (list.length === 1 ? 1 : share)));
      const flock = new Flock(animal, tuning, count);
      return { animal, tuning, flock, share };
    });
    // One cell grid for everyone: the first animal's detail and grid knobs.
    const first = this.members[0].tuning;
    for (const m of this.members.slice(1)) {
      m.tuning.detail = first.detail;
      m.tuning.grid = first.grid;
    }
    this.flocks = this.members.map((m) => m.flock);
    for (const f of this.flocks) f.cursor = this.cursorState;
    this.applyDensity();
    this.renderer.setAnimals(this.members);
  }

  private member(key?: string) {
    return key === undefined ? this.members[0] : this.members.find((m) => m.animal.key === key);
  }

  /**
   * Set a knob, on the first animal or the one named. Detail and grid belong to the whole picture,
   * so they go to every animal. Returns false if no such animal is on screen.
   */
  set(key: string, value: number | boolean, animal?: AnimalKey | string) {
    const target = this.member(animal);
    if (!target) return false;
    if (GLOBAL_KNOBS.has(key)) for (const m of this.members) m.tuning[key] = value;
    else target.tuning[key] = value;
    if (key === "detail") {
      this.quality.manual("detail");
      this.renderer.maxDetail = this.quality.detailCap;
      this.resize();
    } else if (key === "density") {
      this.quality.manual("density");
      this.applyDensity();
    } else if (key === "hueShift" || key === "grid") {
      this.renderer.restyle();
    }
    if (this.reducedMotion.matches) this.drawStill();
    return true;
  }

  /** The live knobs of an animal on screen, by key; undefined if it isn't. */
  tuningOf(animal: AnimalKey | string): Tuning | undefined {
    return this.member(animal)?.tuning;
  }

  setTheme(theme: Theme) {
    this.renderer.setTheme(theme);
    if (this.reducedMotion.matches) this.drawStill();
  }

  // ── pointer, weather ──────────────────────────────────────────────

  /** Animals drift toward the pointer, shy away from it, or ignore it (the default). strength: 0–2. */
  setCursor(mode: CursorMode, strength = this.cursorState.strength) {
    this.cursorState.mode = mode;
    this.cursorState.strength = Math.max(0, Math.min(2, strength));
  }

  get cursor(): { mode: CursorMode; strength: number } {
    return { mode: this.cursorState.mode, strength: this.cursorState.strength };
  }

  setWeather(kind: WeatherKind) {
    this.applyWeather(kind);
    if (this.reducedMotion.matches) this.drawStill();
  }

  get weatherKind(): WeatherKind {
    return this.weather?.kind ?? "clear";
  }

  private applyWeather(kind: WeatherKind) {
    if (kind === "clear") {
      this.removeWeather?.();
      this.removeWeather = null;
      this.weather = null;
      return;
    }
    if (this.weather) {
      this.weather.set(kind);
      return;
    }
    this.weather = new Weather(kind);
    this.removeWeather = this.renderer.addOverlay(this.weather);
  }

  // ── stats, auto quality ───────────────────────────────────────────

  /** Smoothed frames per second (0 until it has drawn a few frames; it doesn't draw with reduced motion). */
  get fps() {
    return this.smoothFps;
  }

  get stats(): EngineStats {
    return { fps: this.smoothFps, frameMs: this.smoothMs, detail: this.renderer.detail, density: this.quality.density };
  }

  /** How glyphs are drawn, as asked for ("auto" included); see glyphMode for what's in use. */
  get glyphs(): GlyphSetting {
    return this.glyphSetting;
  }

  set glyphs(setting: GlyphSetting) {
    this.useGlyphs(setting);
    if (this.reducedMotion.matches) this.drawStill();
  }

  private useGlyphs(setting: GlyphSetting) {
    this.glyphSetting = setting;
    this.renderer.glyphMode = setting === "auto" ? "text" : setting;
    // Computers keep text; a touch device tries both and keeps the faster (see trialGlyphs).
    // (WebGL always draws glyphs from its own atlas: nothing to try.)
    const canvas2d = this.renderer instanceof AsciiRenderer;
    this.glyphTrial = canvas2d && setting === "auto" && matchMedia("(pointer: coarse)").matches ? { frames: 0, text: [], atlas: [] } : null;
  }

  /**
   * One frame of the auto trial: after a warm-up, 40 frames drawn with text, a short warm-up for
   * the atlas, 40 frames with the atlas, then whichever was clearly faster (pickGlyphMode).
   */
  private trialGlyphs(renderMs: number) {
    const t = this.glyphTrial!;
    const f = t.frames++;
    if (f >= 30 && f < 70) t.text.push(renderMs);
    else if (f === 70) this.renderer.glyphMode = "atlas";
    else if (f >= 80 && f < 120) t.atlas.push(renderMs);
    else if (f >= 120) {
      this.renderer.glyphMode = pickGlyphMode(t.text, t.atlas);
      this.glyphTrial = null;
    }
  }

  /** What paints the cells: "canvas" or "webgl" (the option, unless WebGL wasn't available). */
  get rendererKind(): RendererKind {
    return this.renderer instanceof WebGLRenderer ? "webgl" : "canvas";
  }

  /** How glyphs are being drawn right now: "text" or "atlas". */
  get glyphMode(): GlyphMode {
    return this.renderer.glyphMode;
  }

  /** Frames a second it draws at most; 0 is as fast as the display goes. */
  get maxFps() {
    return this.cap;
  }

  /** Cap the frame rate, e.g. 30 to save battery (the animals move at the same speed, less smoothly). 0 uncaps it. */
  set maxFps(fps: number) {
    this.cap = fps > 0 && fps < Infinity ? fps : 0;
    this.quality.setTarget(this.cap);
  }

  /** Whether it's paused (see the setter). */
  get paused() {
    return this.halted;
  }

  /** Stop animating, the last frame staying on screen, until set back to false (e.g. while a wallpaper is covered). */
  set paused(on: boolean) {
    if (on === this.halted) return;
    this.halted = on;
    this.schedule();
  }

  get autoQuality() {
    return this.quality.enabled;
  }

  /** Trade detail (not below 0.7), then density, for frame rate when it stays under 45 fps; give them back when there's room. */
  set autoQuality(on: boolean) {
    if (on === this.quality.enabled) return;
    this.quality.setEnabled(on);
    this.applyQuality();
  }

  /** Listen for an event (stats: about twice a second while animating). Returns a function that stops listening. */
  on<K extends keyof EngineEvents>(event: K, fn: (e: EngineEvents[K]) => void) {
    this.listeners[event].add(fn);
    return () => this.off(event, fn);
  }

  off<K extends keyof EngineEvents>(event: K, fn: (e: EngineEvents[K]) => void) {
    this.listeners[event].delete(fn);
  }

  private applyQuality() {
    const cap = this.quality.detailCap;
    if (cap !== this.renderer.maxDetail) {
      this.renderer.maxDetail = cap;
      this.resize();
    }
    this.applyDensity();
  }

  private applyDensity() {
    const solo = this.members.length === 1;
    for (const m of this.members) m.flock.densityScale = (solo ? 1 : m.share) * this.quality.density;
  }

  /** Fold one frame into the smoothed stats, run auto quality, and fire "stats" now and then. */
  private track(gap: number, work: number) {
    if (gap <= 0) return;
    const k = 1 - Math.exp(-gap / SMOOTHING);
    const fps = 1 / gap;
    this.smoothFps = this.smoothFps === 0 ? fps : this.smoothFps + (fps - this.smoothFps) * k;
    this.smoothMs = this.smoothMs === 0 ? work : this.smoothMs + (work - this.smoothMs) * k;
    this.clock += gap;
    if (this.quality.update(this.clock, this.smoothFps, this.smoothMs, this.tuning.detail)) this.applyQuality();
    if (this.clock - this.statsAt >= STATS_EVERY && this.listeners.stats.size) {
      this.statsAt = this.clock;
      const stats = this.stats;
      for (const fn of this.listeners.stats) fn(stats);
    }
  }

  // ── export ────────────────────────────────────────────────────────

  /** The current frame as a PNG. */
  toPNG(): Promise<Blob> {
    return new Promise((done, fail) =>
      this.canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("Couldn't encode the canvas"))), "image/png"),
    );
  }

  /** The current frame as text, one line per row of cells. */
  toText() {
    return this.renderer.toText();
  }

  /**
   * Record the next `seconds` as a looping animated GIF: `fps` frames a second (default 12),
   * scaled down to at most `width` px wide (default 640; GIFs get big fast). Works in any browser;
   * the encoding at the end takes a moment. Rejects while another GIF is being made.
   */
  recordGif(seconds = 3, { fps = 12, width = 640 }: { fps?: number; width?: number } = {}): Promise<Blob> {
    if (this.gifCapture) return Promise.reject(new Error("Already making a GIF"));
    if (this.disposed) return Promise.reject(new Error("The engine was destroyed"));
    const src = this.canvas;
    const scale = Math.min(1, width / src.width);
    const w = Math.max(1, Math.round(src.width * scale));
    const h = Math.max(1, Math.round(src.height * scale));
    const frame = document.createElement("canvas");
    frame.width = w;
    frame.height = h;
    const g = frame.getContext("2d", { willReadFrequently: true });
    if (!g) return Promise.reject(new Error("2D canvas unavailable"));
    g.imageSmoothingQuality = "high";
    const rate = Math.max(1, Math.min(50, fps));
    const gif = new GifEncoder(w, h, { delayMs: 1000 / rate });
    const total = Math.max(1, Math.round(seconds * rate));
    return new Promise((done, fail) => {
      const grab = () => {
        g.drawImage(src, 0, 0, w, h);
        gif.addFrame(g.getImageData(0, 0, w, h).data);
        if (gif.frames < total) {
          this.gifCapture = { timer: setTimeout(grab, 1000 / rate), fail };
          return;
        }
        this.gifCapture = null;
        try {
          done(new Blob([gif.finish() as Uint8Array<ArrayBuffer>], { type: "image/gif" }));
        } catch (e) {
          fail(e as Error);
        }
      };
      this.gifCapture = { timer: setTimeout(grab, 0), fail };
    });
  }

  /** Whether record() can work here (canvas.captureStream and MediaRecorder with WebM). */
  static get canRecord() {
    return (
      typeof MediaRecorder !== "undefined" &&
      typeof HTMLCanvasElement !== "undefined" &&
      typeof HTMLCanvasElement.prototype.captureStream === "function" &&
      WEBM_TYPES.some((t) => MediaRecorder.isTypeSupported(t))
    );
  }

  /** Record the next `seconds` of animation as a WebM video. Rejects where that isn't supported, or while recording. */
  record(seconds: number, { fps = 60, bitsPerSecond = 8e6 }: { fps?: number; bitsPerSecond?: number } = {}): Promise<Blob> {
    if (!AnimalEngine.canRecord) return Promise.reject(new Error("Recording isn't supported in this browser"));
    if (this.recording) return Promise.reject(new Error("Already recording"));
    if (this.disposed) return Promise.reject(new Error("The engine was destroyed"));
    const mimeType = WEBM_TYPES.find((t) => MediaRecorder.isTypeSupported(t))!;
    const stream = this.canvas.captureStream(fps);
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitsPerSecond });
    const chunks: Blob[] = [];
    return new Promise((done, fail) => {
      const finish = () => {
        if (this.recording?.recorder === recorder) {
          clearTimeout(this.recording.timer);
          this.recording = null;
        }
        for (const track of stream.getTracks()) track.stop();
      };
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      recorder.onstop = () => {
        finish();
        done(new Blob(chunks, { type: "video/webm" }));
      };
      recorder.onerror = () => {
        finish();
        fail(new Error("Recording failed"));
      };
      const timer = setTimeout(() => recorder.state !== "inactive" && recorder.stop(), Math.max(0.1, seconds) * 1000);
      this.recording = { recorder, stream, timer };
      recorder.start(250);
    });
  }

  // ── loop ──────────────────────────────────────────────────────────

  private resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    this.rect = { left: rect.left, top: rect.top };
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.resize(rect.width, rect.height, dpr);
    for (const f of this.flocks) f.resize(rect.width, rect.height);
    if (this.reducedMotion.matches) this.drawStill();
  }

  private schedule() {
    cancelAnimationFrame(this.raf);
    if (this.disposed || !this.visible || this.halted || this.reducedMotion.matches) return;
    this.last = performance.now();
    // After a pause the first gaps say nothing about the load.
    this.quality.reset();
    this.raf = requestAnimationFrame(this.frame);
  }

  private step() {
    for (const f of this.flocks) f.step(STEP);
  }

  private frame = (now: number) => {
    // Capped: skip display frames until it's time for the next (a little early is fine).
    if (this.cap && now - this.last < 1000 / this.cap - 2) {
      this.raf = requestAnimationFrame(this.frame);
      return;
    }
    const start = performance.now();
    const gap = (now - this.last) / 1000;
    const dt = Math.min(0.1, gap);
    this.last = now;
    this.acc += dt;
    let steps = 0;
    while (this.acc >= STEP && steps < MAX_STEPS) {
      this.step();
      this.acc -= STEP;
      steps++;
    }
    if (steps === MAX_STEPS) this.acc = 0;
    const renderStart = performance.now();
    this.renderer.render(this.flocks, dt);
    if (this.glyphTrial) this.trialGlyphs(performance.now() - renderStart);
    // Gaps over a second (a background tab) aren't frame rate.
    if (gap < 1) this.track(gap, performance.now() - start);
    this.raf = requestAnimationFrame(this.frame);
  };

  /** Reduced motion: let the animals spread out, then show a single frame. */
  private drawStill() {
    const cursor = this.cursorState.active;
    this.cursorState.active = false; // the pointer doesn't move anyone in a still
    if (this.flocks[0].time < 4) {
      for (let i = 0; i < 240; i++) this.step();
    }
    this.cursorState.active = cursor;
    this.renderer.render(this.flocks, STEP);
  }

  private onMotionPreference = () => {
    if (this.reducedMotion.matches) {
      cancelAnimationFrame(this.raf);
      this.drawStill();
    } else {
      this.schedule();
    }
  };

  private onPointerDown = (e: PointerEvent) => {
    this.onPointerMove(e);
    // Only clicks that land on the canvas itself, not on UI floating above it.
    if (e.target !== this.canvas) return;
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    for (const f of this.flocks) f.startle(x, y);
    if (this.reducedMotion.matches) {
      // No animation: skip ahead to where the reaction leaves them and show that as the next still.
      const cursor = this.cursorState.active;
      this.cursorState.active = false;
      for (let i = 0; i < REACTION_STEPS; i++) this.step();
      this.cursorState.active = cursor;
      this.renderer.render(this.flocks, STEP);
    }
  };

  /** The pointer, tracked over the whole window (UI included) so it still leads them under the composer. */
  private onPointerMove = (e: PointerEvent) => {
    const c = this.cursorState;
    c.x = e.clientX - this.rect.left;
    c.y = e.clientY - this.rect.top;
    // A finger only counts while it's down.
    c.active = e.pointerType !== "touch" || e.buttons !== 0 || e.type === "pointerdown";
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.pointerType === "touch") this.cursorState.active = false;
  };

  private onPointerGone = () => {
    this.cursorState.active = false;
  };
}

const WEBM_TYPES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
