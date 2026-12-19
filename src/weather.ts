/**
 * Weather drawn under the animals, as a renderer overlay.
 *
 *   rain  streaks falling at three depths: a far drop is a lone `'`, nearer ones grow a `|` body
 *         under it. Each drop has its own spot to land (the view looks down on the scene, so they
 *         land all over it) and splashes there: a `,` for a moment and a ring of wet in a trail
 *         field of its own, which spreads and dries like an animal's trail.
 *   snow  slow `*` (near) and `.` (far) flakes that drift and sway, wrapping round to the top.
 *
 * Particles live in typed arrays sized to the screen, so a frame costs a few hundred dots.
 */
import type { RGB } from "./ink";
import { TAU, rand } from "./math";
import type { Overlay, Pen } from "./renderer";

export type WeatherKind = "clear" | "rain" | "snow";

/** Cells of screen per drop / flake. */
const RAIN_CELLS = 38;
const SNOW_CELLS = 55;
/** Most particles, whatever the screen. */
const MAX_PARTICLES = 1400;
/** How long a splash shows, s. */
const SPLASH_TIME = 0.12;

const RAIN: Record<"light" | "dark", RGB> = { light: [66, 92, 140], dark: [150, 172, 220] };
const SNOW: Record<"light" | "dark", RGB> = { light: [104, 122, 156], dark: [226, 234, 248] };

export class Weather implements Overlay {
  kind: WeatherKind = "clear";
  readonly trail = { light: [86, 116, 168] as RGB, dark: [120, 150, 210] as RGB };
  readonly trailFade = 2.4;

  private n = 0;
  private x = new Float32Array(0);
  private y = new Float32Array(0);
  /** Depth 0 far → 1 near. */
  private z = new Float32Array(0);
  /** Rain: where it lands, px. Snow: sway phase. */
  private land = new Float32Array(0);
  /** Rain: time left showing its splash, s (0: falling). */
  private splash = new Float32Array(0);
  private cols = 0;
  private rows = 0;
  private time = 0;

  constructor(kind: WeatherKind = "clear") {
    this.kind = kind;
  }

  /** Change the weather; the new one fills the screen at once. */
  set(kind: WeatherKind) {
    if (kind === this.kind) return;
    this.kind = kind;
    this.cols = 0; // reseed on the next frame
  }

  under(pen: Pen, dt: number) {
    if (this.kind === "clear") return;
    const W = pen.cols * pen.cw;
    const H = pen.rows * pen.ch;
    if (pen.cols !== this.cols || pen.rows !== this.rows) this.seed(pen.cols, pen.rows, W, H);
    this.time += dt;
    if (this.kind === "rain") this.rain(pen, dt, W, H);
    else this.snow(pen, dt, W, H);
  }

  private seed(cols: number, rows: number, W: number, H: number) {
    this.cols = cols;
    this.rows = rows;
    const per = this.kind === "rain" ? RAIN_CELLS : SNOW_CELLS;
    const n = Math.min(MAX_PARTICLES, Math.round((cols * rows) / per));
    this.n = n;
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.z = new Float32Array(n);
    this.land = new Float32Array(n);
    this.splash = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      // Most of it far away, like the animals.
      this.z[i] = Math.pow(Math.random(), 1.6);
      this.x[i] = rand(0, W);
      if (this.kind === "rain") {
        this.land[i] = rand(H * 0.05, H);
        this.y[i] = rand(-H * 0.2, this.land[i]);
      } else {
        this.y[i] = rand(0, H);
        this.land[i] = rand(0, TAU);
      }
    }
  }

  private rain(pen: Pen, dt: number, W: number, H: number) {
    const { x, y, z, land, splash, n } = this;
    const color = RAIN[pen.theme];
    const ch = pen.ch;
    for (let i = 0; i < n; i++) {
      const d = z[i];
      const fog = (1 - d) * 0.72;
      if (splash[i] > 0) {
        pen.dot(x[i], land[i], ",", color, d, fog);
        splash[i] -= dt;
        if (splash[i] <= 0) {
          // Back to the top for the next drop.
          splash[i] = 0;
          x[i] = rand(0, W);
          land[i] = rand(H * 0.05, H);
          y[i] = -rand(0, H * 0.25);
        }
        continue;
      }
      y[i] += (520 + 620 * d) * dt;
      if (y[i] >= land[i]) {
        splash[i] = SPLASH_TIME;
        const wet = 0.35 + 0.5 * d;
        pen.shed(x[i], land[i], wet);
        pen.shed(x[i] - pen.cw, land[i], wet * 0.45);
        pen.shed(x[i] + pen.cw, land[i], wet * 0.45);
        pen.dot(x[i], land[i], ",", color, d, fog);
        continue;
      }
      // The streak: a body of | that grows with nearness, capped by a ' at its top.
      const body = d > 0.66 ? 2 : d > 0.33 ? 1 : 0;
      for (let k = 0; k < body; k++) pen.dot(x[i], y[i] - k * ch, "|", color, d, fog);
      pen.dot(x[i], y[i] - body * ch, "'", color, d, Math.min(1, fog + 0.15));
    }
  }

  private snow(pen: Pen, dt: number, W: number, H: number) {
    const { x, y, z, land: phase, n } = this;
    const color = SNOW[pen.theme];
    const t = this.time;
    for (let i = 0; i < n; i++) {
      const d = z[i];
      y[i] += (18 + 46 * d) * dt;
      x[i] += (Math.sin(t * 0.7 + phase[i]) * (10 + 22 * d) + 6) * dt;
      if (y[i] > H + pen.ch) {
        y[i] = -pen.ch;
        x[i] = rand(0, W);
      }
      if (x[i] > W) x[i] -= W;
      else if (x[i] < 0) x[i] += W;
      pen.dot(x[i], y[i], d > 0.45 ? "*" : ".", color, d, (1 - d) * 0.6);
    }
  }
}
