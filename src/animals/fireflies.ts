/**
 * Fireflies drifting through a summer night. Made for dark mode; on paper (the
 * light theme) the lanterns are painted lit instead, see PAPER_LANTERN below.
 *
 * Each firefly wanders lazily along the course: its heading strays on a slow
 * random walk, its pace rises and falls (now and then it all but hovers), and
 * it bobs gently up and down. The body is a tiny dark speck you can barely
 * see; what you see is the lantern. Each one flashes in its own rhythm: a
 * quick bright rise that eases out, then dark for a while.
 *
 * Neighbours pull their rhythms toward each other (Kuramoto coupling: every
 * firefly nudges its phase toward the average of those within reach), so
 * patches of them slowly fall into step and flash together. Sync sets how
 * strong the pull is; at 0 each keeps its own time.
 *
 *   lantern  one bright, near-white cell on a deep chartreuse block
 *   halo     soft glow around each lit lantern, added up across the flock
 *            so the halos of a synced patch melt into one another
 *   trail    a faint afterglow shed where they flash
 *
 * A click makes the ones nearby flash together at once (their phases snap to
 * the same moment), in a bigger, brighter burst, and they rise a little.
 */
import { SHARED_TUNING, type Animal, type Creature, type Flock } from "../flock";
import type { RGB } from "../ink";
import { clamp, frac, rand, smoothstep, TAU } from "../math";
import type { Pen } from "../renderer";

export interface Firefly extends Creature {
  /** Flash phase, radians; a flash starts at every whole turn. */
  phase: number;
  /** Own natural flash rate, rad/s at Blink rate 1. */
  omega: number;
  /** How fast this one's flash eases out. */
  decay: number;
  /** Kuramoto pull from the neighbours this step, rad/s at Sync 1. */
  pull: number;
  /** Heading offset from the course, on a slow random walk. */
  wander: number;
  /** Speed as a fraction of cruise, on a slow random walk (near 0 is hovering). */
  pace: number;
  /** Extra brightness and halo from a click, easing back to 0. */
  burst: number;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  speed: 1,
  sway: 0.12,
  spread: 0.3,
  farthest: 0.3,
  farBias: 1.2,
  grip: 0.7,
  fog: 0.7,
  trail: 0.7,
  trailFade: 1.1,
  grid: 0.6,
  blinkRate: 1,
  sync: 1,
  glow: 1,
  wander: 1,
};

/** Near-white lantern glyph. */
const LANTERN: RGB = [246, 255, 196];
/** Deep chartreuse block under a bright lantern. */
const LANTERN_FILL: RGB = [172, 228, 48];
/** The halo: deep green at its fringe, chartreuse, then pale toward the lantern. */
const HALO_DEEP: RGB = [96, 150, 24];
const HALO: RGB = [214, 255, 86];
const HALO_PALE: RGB = [240, 255, 186];
/** The body: a dark speck that barely shows. */
const BODY: RGB = [74, 80, 46];
const BG: RGB = [6, 7, 12];

/**
 * On paper a lantern can't give off light, so it's painted lit instead: a deep, saturated
 * amber-chartreuse block with a dark olive glyph, sitting in a watercolour wash of yellow-green
 * that deepens toward it, with darker olive glyphs at its core. The bodies are dark ink specks.
 */
const PAPER_BG: RGB = [246, 243, 236];
const PAPER_LANTERN: RGB = [50, 56, 0];
const PAPER_LANTERN_FILL: RGB = [188, 172, 0];
/** A dim or far lantern: a bare glyph in deep olive-gold. */
const PAPER_EMBER: RGB = [92, 104, 0];
/** The wash: barely tinted paper at its fringe, then chartreuse toward the lantern. */
const PAPER_WASH_PALE: RGB = [222, 234, 140];
const PAPER_WASH: RGB = [190, 214, 40];
/** Its glyphs, and the bare dots past the wash's edge. */
const PAPER_HALO_GLYPH: RGB = [72, 96, 0];
const PAPER_BODY: RGB = [34, 28, 18];
/** Below this much halo light a cell is only a dot; from here on it's a tinted block. */
const WASH_FROM = 0.16;

/** Natural flash rate at Blink rate 1, flashes per second. */
const FLASH_HZ = 0.33;
/** How long the flash takes to light, as a fraction of the cycle. */
const RISE = 0.03;
/** Clicks reach this far, px. */
const TAP_RADIUS = 260;
const HALO_GLYPHS = ".:+*";

const mix = (a: RGB, b: RGB, f: number, out: RGB): RGB => {
  out[0] = a[0] + (b[0] - a[0]) * f;
  out[1] = a[1] + (b[1] - a[1]) * f;
  out[2] = a[2] + (b[2] - a[2]) * f;
  return out;
};
const col: RGB = [0, 0, 0];
const fill: RGB = [0, 0, 0];

/** Added-up halo light per cell, per flock. */
const glows = new WeakMap<Flock<Firefly>, { field: Float32Array }>();

/** Brightness of the flash, 0 dark → 1 at its peak (more with a click's burst). */
function flash(f: Firefly) {
  const p = frac(f.phase / TAU);
  const b = p < RISE ? smoothstep(0, RISE, p) : Math.exp(-(p - RISE) * f.decay);
  return b + f.burst * 0.45;
}

/** Where it is drawn: its position plus a gentle bob. */
const bob = (f: Firefly, t: number) => f.y + Math.sin(t * (1.1 + 0.6 * f.roll) + f.id * 1.9) * f.span * 0.09;

export const fireflies: Animal<Firefly> = {
  key: "fireflies",
  label: "Firefly",
  swatch: [214, 255, 86],
  defaults: DEFAULTS,
  hide: ["shimmer", "sparkle", "separation"],
  controls: [
    ["Glowing", [
      { key: "blinkRate", label: "Blink rate", min: 0.2, max: 3, step: 0.05, hint: "How often each one flashes." },
      { key: "sync", label: "Sync", min: 0, max: 3, step: 0.05, hint: "How strongly neighbours fall into step and flash together. 0 lets each keep its own time." },
      { key: "glow", label: "Glow size", min: 0.3, max: 2.5, step: 0.05, hint: "How far the glow spreads around each flash." },
    ]],
    ["Drifting", [
      { key: "wander", label: "Wander", min: 0, max: 3, step: 0.05, hint: "How much they meander off course as they drift. 0 floats them straight along." },
    ]],
  ],
  area: 12000,
  scale: 0.3,
  speed: 26,
  trail: { light: [140, 156, 20], dark: [176, 230, 70] },

  create: (c) => ({
    ...c,
    phase: rand(0, TAU),
    omega: TAU * FLASH_HZ * rand(0.92, 1.08),
    decay: rand(6.5, 9.5),
    pull: 0,
    wander: rand(-0.6, 0.6),
    pace: rand(0.4, 1.1),
    burst: 0,
  }),

  enter(f) {
    f.burst = 0;
    f.wander = rand(-0.6, 0.6);
  },

  /** Kuramoto coupling: each one's pull toward the phases of those within reach, closer ones counting more. */
  prepare(flock) {
    const list = flock.creatures;
    const n = list.length;
    const reach = flock.base * 1.5;
    const reach2 = reach * reach;
    for (const f of list) f.pull = 0;
    // sin(φj − φi) = sin φj cos φi − cos φj sin φi: one sin and cos per firefly instead of per pair.
    grow(n);
    const sn = sns;
    const cs = css;
    const wt = wts;
    for (let i = 0; i < n; i++) {
      sn[i] = Math.sin(list[i].phase);
      cs[i] = Math.cos(list[i].phase);
      wt[i] = 0;
    }
    for (let i = 0; i < n; i++) {
      const a = list[i];
      for (let j = i + 1; j < n; j++) {
        const b = list[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > reach2) continue;
        const w = 1 - Math.sqrt(d2) / reach;
        const s = sn[j] * cs[i] - cs[j] * sn[i];
        a.pull += w * s;
        b.pull -= w * s;
        wt[i] += w;
        wt[j] += w;
      }
    }
    for (let i = 0; i < n; i++) if (wt[i] > 0) list[i].pull /= Math.max(1, wt[i]);
  },

  update(f, flock, dt) {
    const k = flock.tuning as typeof DEFAULTS;
    f.phase += dt * (f.omega * k.blinkRate + 2.5 * k.sync * f.pull);
    if (f.phase > TAU * 1000) f.phase -= TAU * 1000;
    f.burst *= Math.exp(-dt * 1.4);

    // Lazy drift: the heading strays on a slow random walk, and the pace rises and falls.
    const root = Math.sqrt(dt);
    f.wander += -f.wander * 0.35 * dt + rand(-1, 1) * root * 1.5 * k.wander;
    f.wander = clamp(f.wander, -1.6, 1.6);
    f.pace += -(f.pace - 0.75) * 0.4 * dt + rand(-1, 1) * root * 0.9;
    f.pace = clamp(f.pace, 0.05, 1.5);

    const cruise = flock.cruise(f);
    flock.begin();
    flock.steer(f, flock.heading + f.bias * k.spread + f.wander, cruise * f.pace, k.grip);
    const speed = flock.move(f, dt, cruise * 1.8);
    if (speed > 2) flock.face(f, dt, 2);
    if (flock.passed(f, f.span * 0.8)) flock.reenter(f);
  },

  /** A click: the ones nearby flash together right away, in a bright burst, and rise a little. */
  tap(x, y, flock) {
    for (const f of flock.creatures) {
      const d = Math.hypot(f.x - x, f.y - y);
      if (d > TAP_RADIUS) continue;
      const s = 1 - d / TAP_RADIUS;
      f.phase = 0;
      f.burst = Math.max(f.burst, 0.5 + 0.5 * s);
      f.vy -= 40 * s * (0.5 + 0.5 * f.depth);
      f.startledUntil = flock.time + 0.6;
    }
  },

  drawAll(flock, pen) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = pen.t;
    const cols = pen.cols;
    const rows = pen.rows;
    const cw = pen.cw;
    const ch = pen.ch;
    let g = glows.get(flock);
    if (!g || g.field.length !== cols * rows) glows.set(flock, (g = { field: new Float32Array(cols * rows) }));
    const field = g.field;
    field.fill(0);

    const paper = pen.theme === "light";
    // Bodies first: dark specks the glow draws over. (On paper the wash is solid, so they go on top of it.)
    if (!paper) {
      for (const f of flock.creatures) {
        if (flash(f) < 0.35) pen.dot(f.x, bob(f, t), f.depth > 0.7 ? "·" : ".", BODY, f.depth);
      }
    }

    // Halos, added up per cell so overlapping ones brighten together.
    for (const f of flock.creatures) {
      const b = flash(f);
      if (b < 0.02) continue;
      const x = f.x;
      const y = bob(f, t);
      const R = Math.max(cw * 0.9, f.span * 0.95 * k.glow * (1 + 0.6 * f.burst) * (0.7 + 0.3 * Math.min(1, b)));
      const gain = 1.5 * b * (1 - 0.8 * pen.fogFor(f.depth));
      const c0 = Math.max(0, Math.floor((x - R) / cw));
      const c1 = Math.min(cols - 1, Math.floor((x + R) / cw));
      const r0 = Math.max(0, Math.floor((y - R) / ch));
      const r1 = Math.min(rows - 1, Math.floor((y + R) / ch));
      for (let r = r0; r <= r1; r++) {
        const dy = (r + 0.5) * ch - y;
        for (let c = c0; c <= c1; c++) {
          const d = Math.hypot((c + 0.5) * cw - x, dy) / R;
          if (d >= 1) continue;
          field[r * cols + c] += gain * (1 - d) * Math.sqrt(1 - d);
        }
      }
      // A faint afterglow where it flashes.
      pen.shed(x, y, 0.05 * Math.min(1, b) * f.depth);
    }
    if (paper) {
      drawWash(field, pen);
      for (const f of flock.creatures) {
        if (flash(f) < 0.35) drawPaperBody(f.x, bob(f, t), f.depth > 0.6 ? "•" : "·", f.depth, field, pen);
      }
    } else drawField(field, pen);

    // Lanterns last, over their own halos.
    for (const f of flock.creatures) {
      const b = flash(f);
      if (b < 0.12) continue;
      const x = f.x;
      const y = bob(f, t);
      const lit = Math.min(1, b);
      if (paper) {
        if (lit * f.depth > 0.3) {
          mix(PAPER_BG, PAPER_LANTERN, Math.min(1, 0.5 + lit * 1.6), col);
          // Out of its own wash, deepening to full amber-chartreuse quickly, so even a fading lantern reads.
          mix(PAPER_WASH, PAPER_LANTERN_FILL, Math.min(1, Math.sqrt(lit) * 1.4), fill);
          pen.spot(x, y, b > 0.8 && f.depth > 0.6 ? "●" : "*", col, fill, f.depth);
        } else {
          mix(PAPER_BG, PAPER_EMBER, Math.min(1, lit * 1.6), col);
          pen.dot(x, y, lit > 0.5 ? "*" : "+", col, f.depth);
        }
      } else if (lit * f.depth > 0.3) {
        mix(BG, LANTERN, Math.min(1, lit * 1.6), col);
        mix(BG, LANTERN_FILL, Math.sqrt(lit), fill);
        pen.spot(x, y, b > 0.8 && f.depth > 0.6 ? "●" : "*", col, fill, f.depth);
      } else {
        mix(BG, HALO_PALE, Math.min(1, lit * 1.6), col);
        pen.dot(x, y, lit > 0.5 ? "*" : "+", col, f.depth);
      }
    }
  },
};

/** Paint the added-up halo field: fringe dots in deep green, chartreuse, pale near the lanterns. */
function drawField(field: Float32Array, pen: Pen) {
  const cols = pen.cols;
  const cw = pen.cw;
  const ch = pen.ch;
  for (let i = 0; i < field.length; i++) {
    const v = field[i];
    if (v < 0.04) continue;
    const e = Math.min(1.2, v);
    if (e < 0.6) mix(HALO_DEEP, HALO, e / 0.6, col);
    else mix(HALO, HALO_PALE, (e - 0.6) / 0.6, col);
    const glyph = HALO_GLYPHS[clamp(Math.floor(e * 4), 0, HALO_GLYPHS.length - 1)];
    pen.dot(((i % cols) + 0.5) * cw, (((i / cols) | 0) + 0.5) * ch, glyph, col, 1, clamp(0.62 - e * 1.1, 0, 0.8));
  }
}

/**
 * The halo on paper: a watercolour wash. Where the light is strong enough a cell becomes a block of
 * tinted paper (pale yellow-green deepening to chartreuse) with an olive glyph; past that, the
 * fringe is olive dots fading into the paper.
 */
function drawWash(field: Float32Array, pen: Pen) {
  const cols = pen.cols;
  const cw = pen.cw;
  const ch = pen.ch;
  for (let i = 0; i < field.length; i++) {
    // Paper shows a wash less than the night shows a glow, so it's laid on a little heavier.
    const v = field[i] * 1.4;
    if (v < 0.04) continue;
    const e = Math.min(1.2, v);
    const glyph = HALO_GLYPHS[clamp(Math.floor(e * 4), 0, HALO_GLYPHS.length - 1)];
    const x = ((i % cols) + 0.5) * cw;
    const y = (((i / cols) | 0) + 0.5) * ch;
    if (e < WASH_FROM) {
      pen.dot(x, y, glyph, PAPER_HALO_GLYPH, 1, clamp(0.75 - e * 2, 0.3, 0.75));
      continue;
    }
    washAt(e, fill);
    mix(fill, PAPER_HALO_GLYPH, clamp(0.55 + e * 0.5, 0, 1), col);
    pen.spot(x, y, glyph, col, fill, 1);
  }
}

/** The wash's colour for this much halo light (at least WASH_FROM), into out. */
function washAt(e: number, out: RGB) {
  const w = clamp((e - WASH_FROM) / (1.2 - WASH_FROM), 0, 1);
  if (w < 0.4) mix(PAPER_BG, PAPER_WASH_PALE, 0.45 + w * 1.375, out);
  else mix(PAPER_WASH_PALE, PAPER_WASH, (w - 0.4) / 0.6, out);
}

/** A dark firefly on paper: an ink speck, sitting on the wash if a neighbour's halo covers it. */
function drawPaperBody(x: number, y: number, glyph: string, depth: number, field: Float32Array, pen: Pen) {
  const i = pen.cellIndex(x, y);
  if (i < 0) return;
  const e = Math.min(1.2, field[i] * 1.4);
  if (e < WASH_FROM) {
    pen.dot(x, y, glyph, PAPER_BODY, depth, pen.fogFor(depth) * 0.5);
    return;
  }
  washAt(e, fill);
  mix(fill, PAPER_BODY, 1 - 0.3 * pen.fogFor(depth), col);
  pen.spot(x, y, glyph, col, fill, 1);
}

/** Scratch for the coupling (sin, cos, total weight per firefly), grown as needed; only used within one step. */
let scratchN = 0;
let sns = new Float32Array(0);
let css = new Float32Array(0);
let wts = new Float32Array(0);
function grow(n: number) {
  if (n <= scratchN) return;
  scratchN = Math.max(n, 64);
  sns = new Float32Array(scratchN);
  css = new Float32Array(scratchN);
  wts = new Float32Array(scratchN);
}
