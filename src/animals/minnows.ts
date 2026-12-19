/**
 * A school of silvery minnows streaming along the course.
 *
 * Each fish holds the course (with a slow snaking wave down the school, so it
 * bends like a ribbon) and follows the boids rules among neighbours at about
 * the same depth: keep a little room (separation), swim the way the others
 * swim (alignment) and drift toward the middle of the group (cohesion). The
 * neighbour lookups go through a spatial grid rebuilt every step. Fish arrive
 * in schools of a few dozen at nearly the same depth, so each school swims
 * at one pace. Now and then a fish darts sideways for a moment, and the ones
 * around it follow.
 *
 * A click splits the school like a fountain: fish close to it dart off
 * sideways, away from it, and for a couple of seconds the spot pushes every
 * fish away and round it, so the school parts on both sides, curves around
 * the point and closes back up behind it.
 *
 * Look: slender silver bodies with an aqua tint and a darker line down the
 * back, a forked see-through tail that flicks with quick beats. They flash
 * bright as they turn (the flank catches the light), with a white glint on
 * the sharpest turns. The far ones are drawn as a few glyphs: a body stroke
 * and a forked tail. On paper (the light theme) the silver is a deeper
 * steel-teal that flashes toward aqua rather than white, so it doesn't vanish.
 */
import { SHARED_TUNING, type Animal, type Creature, type Flock } from "../flock";
import { INK_DARK, INK_GLASS, INK_SHIMMER, ink, type RGB } from "../ink";
import { angleDiff, clamp, hash3, rand, smoothstep, TAU } from "../math";
import type { Pen, Pose } from "../renderer";

export interface Minnow extends Creature {
  /** Tail-beat phase. */
  phase: number;
  /** Smoothed turn rate, rad/s (signed). */
  turn: number;
  /** 0 → 1: how bright the flank flashes right now. */
  flash: number;
  /** A quick sideways dart: until when, and its push. */
  dartUntil: number;
  dartX: number;
  dartY: number;
  /** The last click that split it from its school: where, and when (it closes up behind that spot). */
  splitX: number;
  splitY: number;
  splitAt: number;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  density: 1,
  speed: 1,
  sway: 0.1,
  spread: 0.04,
  farthest: 0.42,
  farBias: 1.25,
  grip: 1.1,
  separation: 380,
  fog: 0.62,
  shimmer: 0.45,
  sparkle: 0.1,
  trail: 0.6,
  trailFade: 1.4,
  schooling: 1,
  tightness: 1,
  dart: 1,
  tailBeat: 1,
  flash: 1,
};

const SIDE_DEEP: RGB = [112, 192, 194];
const SIDE_PALE: RGB = [206, 240, 236];
const BACK: RGB = [44, 96, 106];
const TAIL: RGB = [150, 214, 210];
const GLINT: RGB = [255, 255, 255];
const WHITE: RGB = [240, 252, 250];
const EYE: RGB = [18, 34, 42];

/**
 * On paper, silver can't be pale or it vanishes: the fish are drawn in deeper steel-teal, with a
 * dark ink line down the back, and their flash brightens them toward a clear aqua rather than
 * toward white. The far ones, a stroke and a fork of glyphs, are inked dark enough to read.
 */
const DARK = { deep: SIDE_DEEP, pale: SIDE_PALE, back: BACK, tail: TAIL, flash: WHITE, far: SIDE_PALE, farFlash: WHITE, farTail: TAIL, gain: 0.75, farFog: 1 };
const PAPER = {
  deep: [44, 116, 130] as RGB,
  pale: [138, 190, 198] as RGB,
  back: [26, 58, 72] as RGB,
  tail: [56, 132, 142] as RGB,
  flash: [150, 222, 226] as RGB,
  far: [62, 112, 126] as RGB,
  farFlash: [24, 150, 166] as RGB,
  farTail: [70, 126, 138] as RGB,
  /** How much the flank brightens as it flashes (less than on dark, so it stays coloured). */
  gain: 0.45,
  /** Far fish fade a little less into the paper than into the night. */
  farFog: 0.8,
};

/** How long a click keeps pushing the school apart, s. */
const ZONE_LIFE = 2.2;
/** How far a click's push reaches, as a multiple of the nearest fish's length. */
const ZONE_REACH = 1.5;
/** Fish only school with others within this much depth. */
const SAME_DEPTH = 0.12;

interface Zone {
  x: number;
  y: number;
  born: number;
}

/** Per flock: the spatial grid for neighbour lookups and the clicks still pushing. */
interface School {
  size: number;
  cols: number;
  rows: number;
  head: Int32Array;
  next: Int32Array;
  zones: Zone[];
  /** The school now arriving: where its first fish came in, its depth roll, and how many more join it. */
  lead: { x: number; y: number; roll: number; left: number; at: number };
  /** Set when someone's depth roll changed, so the list gets re-sorted far → near. */
  unsorted: boolean;
}

const schools = new WeakMap<Flock<Minnow>, School>();
const school = (flock: Flock<Minnow>) => {
  let s = schools.get(flock);
  if (!s) schools.set(flock, (s = { size: 1, cols: 0, rows: 0, head: new Int32Array(0), next: new Int32Array(0), zones: [],
    lead: { x: 0, y: 0, roll: 0, left: 0, at: -1 }, unsorted: false }));
  return s;
};

/** Bucket everyone into grid cells of `size` px (anyone off screen goes in the nearest edge cell). */
function buildGrid(s: School, list: Creature[], W: number, H: number, size: number) {
  s.size = size;
  s.cols = Math.max(1, Math.ceil(W / size));
  s.rows = Math.max(1, Math.ceil(H / size));
  const n = s.cols * s.rows;
  if (s.head.length < n) s.head = new Int32Array(n);
  if (s.next.length < list.length) s.next = new Int32Array(Math.max(list.length, 64));
  s.head.fill(-1, 0, n);
  for (let i = 0; i < list.length; i++) {
    const cell = cellOf(s, list[i].x, list[i].y);
    s.next[i] = s.head[cell];
    s.head[cell] = i;
  }
}

function cellOf(s: School, x: number, y: number) {
  const c = clamp(Math.floor(x / s.size), 0, s.cols - 1);
  const r = clamp(Math.floor(y / s.size), 0, s.rows - 1);
  return r * s.cols + c;
}

/** Body half-width at u (fraction of length, head +0.5 → tail tip -0.5), before the tail fork. */
function halfWidth(u: number) {
  if (u > 0.32) return 0.08 * Math.sqrt(Math.sin(((0.5 - u) / 0.18) * (Math.PI / 2)));
  if (u > 0.05) return 0.08 + 0.008 * Math.sin(((0.32 - u) / 0.27) * Math.PI);
  if (u > -0.3) return 0.08 - 0.058 * smoothstep(0.05, -0.3, u);
  return 0;
}

/** Sideways offset of the spine at u: the tail wave, growing toward the tail, plus a curve into the turn. */
function bend(f: Minnow, u: number, beat: number) {
  const s = 0.5 - u;
  return 0.07 * beat * Math.pow(s, 1.5) * Math.sin(f.phase - s * 5) + clamp(f.turn * 0.025, -0.08, 0.08) * s * s;
}

/** Blend a → b by f into a scratch colour, which is only good until the next call. */
const mixed: RGB = [0, 0, 0];
const mix = (a: RGB, b: RGB, f: number): RGB => {
  mixed[0] = a[0] + (b[0] - a[0]) * f;
  mixed[1] = a[1] + (b[1] - a[1]) * f;
  mixed[2] = a[2] + (b[2] - a[2]) * f;
  return mixed;
};

/** The fork glyph for a tail seen trailing behind a fish heading this way: open toward the back. */
function tailGlyph(heading: number) {
  const c = Math.cos(heading);
  const s = Math.sin(heading);
  return Math.abs(c) >= Math.abs(s) ? (c > 0 ? ">" : "<") : s > 0 ? "v" : "^";
}

const at = { x: 0, y: 0 };
const bt = { x: 0, y: 0 };
const pose: Pose = { x: 0, y: 0, heading: 0, span: 1, depth: 1, id: 0 };

export const minnows: Animal<Minnow> = {
  key: "minnows",
  label: "Minnow",
  swatch: [110, 232, 224],
  defaults: DEFAULTS,
  controls: [
    ["Schooling", [
      { key: "schooling", label: "Schooling", min: 0, max: 3, step: 0.05, hint: "How strongly each fish swims with its neighbours, matching their way and keeping together. 0 and they each go their own way." },
      { key: "tightness", label: "School tightness", min: 0.4, max: 2.5, step: 0.05, hint: "How close together they swim. Higher packs the school tighter." },
      { key: "dart", label: "Darting", min: 0, max: 3, step: 0.05, hint: "How often a fish darts off sideways for a moment." },
    ]],
    ["Look", [
      { key: "tailBeat", label: "Tail beat", min: 0.2, max: 3, step: 0.05, hint: "How fast and wide the tails flick." },
      { key: "flash", label: "Flash", min: 0, max: 2, step: 0.05, hint: "How bright their silver sides flash as they turn." },
    ]],
  ],
  area: 7200,
  max: 240,
  scale: 0.44,
  speed: 72,
  trail: { light: [52, 128, 138], dark: [90, 200, 196] },

  create: (c) => ({ ...c, phase: rand(0, TAU), turn: 0, flash: 0, dartUntil: 0, dartX: 0, dartY: 0, splitX: 0, splitY: 0, splitAt: -99 }),

  /**
   * Fish arrive in schools: the first of a school comes in where the flock put it, and the next
   * dozens join it close by, at nearly its depth (so they swim at the same pace and school together).
   */
  enter(f, flock) {
    f.turn = 0;
    f.flash = 0;
    f.dartUntil = 0;
    f.splitAt = -99;
    const s = school(flock);
    const L = s.lead;
    const t = flock.time;
    const onScreen = f.x >= 0 && f.y >= 0 && f.x <= flock.width && f.y <= flock.height;
    if (L.left <= 0 || t - L.at > (onScreen ? 0.5 : 2.5)) {
      L.x = f.x;
      L.y = f.y;
      L.roll = f.roll;
      L.left = Math.round(rand(14, 40));
      L.at = t;
      return;
    }
    L.left--;
    L.at = t;
    // Close by the school's first fish, spread across the stream and trailing behind it.
    const a = flock.course;
    const spacing = flock.base * flock.tuning.size * 0.45;
    const across = (Math.random() + Math.random() + Math.random() - 1.5) * spacing * 3.2;
    const back = onScreen ? (Math.random() - 0.5) * spacing * 6 : -Math.random() * spacing * 5;
    f.x = L.x + Math.cos(a) * back - Math.sin(a) * across;
    f.y = L.y + Math.sin(a) * back + Math.cos(a) * across;
    f.roll = clamp(L.roll + rand(-0.05, 0.05), 0, 1);
    f.depth = flock.depthOf(f.roll);
    f.span = flock.base * f.depth * flock.tuning.size;
    s.unsorted = true;
  },

  prepare(flock) {
    const s = school(flock);
    if (s.unsorted) {
      flock.creatures.sort((a, b) => a.roll - b.roll);
      s.unsorted = false;
    }
    // Cells about one neighbour radius across, so a 3×3 block covers everyone in reach.
    buildGrid(s, flock.creatures, flock.width, flock.height, Math.max(24, flock.base * flock.tuning.size * 2.6));
    const t = flock.time;
    for (let i = s.zones.length - 1; i >= 0; i--) if (t - s.zones[i].born > ZONE_LIFE) s.zones.splice(i, 1);
  },

  update(f, flock, dt) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = flock.time;
    const s = school(flock);
    const list = flock.creatures;
    const cruise = flock.cruise(f);
    const acc = flock.begin();

    // The course, with a slow wave travelling down the stream so the school snakes like a ribbon.
    const course = flock.course;
    const along = f.x * Math.cos(course) + f.y * Math.sin(course);
    const want = flock.heading + f.bias * k.spread + 0.3 * Math.sin(t * 0.7 - along * 0.007);
    flock.steer(f, want, cruise, k.grip);

    // Boids, among neighbours at about the same depth.
    const reach = f.span * 3;
    const room = (f.span * 0.85) / k.tightness;
    let n = 0;
    let sx = 0;
    let sy = 0;
    let svx = 0;
    let svy = 0;
    const c0 = clamp(Math.floor((f.x - reach) / s.size), 0, s.cols - 1);
    const c1 = clamp(Math.floor((f.x + reach) / s.size), 0, s.cols - 1);
    const r0 = clamp(Math.floor((f.y - reach) / s.size), 0, s.rows - 1);
    const r1 = clamp(Math.floor((f.y + reach) / s.size), 0, s.rows - 1);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        for (let i = s.head[r * s.cols + c]; i >= 0; i = s.next[i]) {
          const o = list[i];
          if (o === f || !o || Math.abs(o.depth - f.depth) > SAME_DEPTH) continue;
          const dx = f.x - o.x;
          const dy = f.y - o.y;
          const d2 = dx * dx + dy * dy;
          if (d2 > reach * reach) continue;
          const d = Math.sqrt(d2);
          n++;
          sx += o.x;
          sy += o.y;
          svx += o.vx;
          svy += o.vy;
          if (d < room && d > 1e-3) {
            const w = (1 - d / room) * k.separation * 1.2;
            acc.x += (dx / d) * w;
            acc.y += (dy / d) * w;
          }
        }
      }
    }
    if (n > 0 && k.schooling > 0) {
      const align = 2.2 * k.schooling;
      const cohere = 0.32 * k.schooling * k.tightness;
      acc.x += (svx / n - f.vx) * align + (sx / n - f.x) * cohere;
      acc.y += (svy / n - f.vy) * align + (sy / n - f.y) * cohere;
    }

    // A click's spot pushes everyone away and round it, so the school flows past on both sides.
    for (const z of s.zones) {
      const age = (t - z.born) / ZONE_LIFE;
      const R = flock.base * k.size * ZONE_REACH * (1 - 0.35 * age);
      const dx = f.x - z.x;
      const dy = f.y - z.y;
      const d = Math.hypot(dx, dy);
      if (d > R || d < 1e-3) continue;
      const w = (1 - d / R) * (1 - age * age) * 520;
      const ux = dx / d;
      const uy = dy / d;
      // Round it on whichever side the fish is already heading.
      const side = f.vx * -uy + f.vy * ux >= 0 ? 1 : -1;
      acc.x += ux * w - uy * side * w * 1.1;
      acc.y += uy * w + ux * side * w * 1.1;
      if (z.born > f.splitAt) {
        f.splitX = z.x;
        f.splitY = z.y;
        f.splitAt = z.born;
      }
    }
    // Split by a click: once past the spot, close back up toward its line, so the school rejoins behind it.
    const since = t - f.splitAt;
    if (since > 0.5 && since < 6) {
      const ca = Math.cos(course);
      const sa = Math.sin(course);
      const ox = f.x - f.splitX;
      const oy = f.y - f.splitY;
      const ahead = ox * ca + oy * sa;
      const across = -ox * sa + oy * ca;
      const ramp = Math.min(1, (since - 0.5) / 1.5) * (1 - since / 6) * smoothstep(-20, 60, ahead);
      const w = -across * 1.6 * ramp;
      acc.x += -sa * w;
      acc.y += ca * w;
    }

    // Now and then a quick dart off to one side.
    if (t > f.dartUntil + 0.4 && Math.random() < 0.3 * k.dart * dt) {
      const a = f.heading + (Math.random() < 0.5 ? -1 : 1) * rand(0.6, 1.2);
      f.dartX = Math.cos(a) * cruise * 7;
      f.dartY = Math.sin(a) * cruise * 7;
      f.dartUntil = t + rand(0.1, 0.22);
    }
    if (t < f.dartUntil) {
      acc.x += f.dartX;
      acc.y += f.dartY;
    }

    const speed = flock.move(f, dt, cruise * 1.9);
    const before = f.heading;
    if (speed > 4) flock.face(f, dt, 9);
    const rate = angleDiff(before, f.heading) / dt;
    f.turn += (rate - f.turn) * Math.min(1, dt * 10);
    f.flash = Math.max(f.flash * Math.exp(-dt * 3.5), clamp((Math.abs(f.turn) - 0.4) / 3, 0, 1));
    f.phase += dt * TAU * (3 + 3 * clamp(speed / cruise, 0, 2.5)) * k.tailBeat;
    if (flock.passed(f, f.span)) flock.reenter(f);
  },

  /** A click: fish close by dart off sideways, and the spot keeps the school parted for a moment. */
  tap(x, y, flock) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = flock.time;
    const s = school(flock);
    s.zones.push({ x, y, born: t });
    if (s.zones.length > 6) s.zones.shift();
    flock.events.push({ x, y, radius: 4, amount: 0.9 });
    const R = flock.base * k.size * ZONE_REACH * 1.2;
    for (const f of flock.creatures) {
      const dx = f.x - x;
      const dy = f.y - y;
      const d = Math.hypot(dx, dy) || 1;
      if (d > R) continue;
      const strength = 1 - d / R;
      // Sideways to its own heading, on the side away from the click.
      const px = -Math.sin(f.heading);
      const py = Math.cos(f.heading);
      const side = px * dx + py * dy >= 0 ? 1 : -1;
      const kick = flock.cruise(f) * (1.2 + 2 * strength);
      f.vx += px * side * kick + (dx / d) * kick * 0.4;
      f.vy += py * side * kick + (dy / d) * kick * 0.4;
      f.startledUntil = t + 0.5 + 0.7 * strength;
      f.flash = 1;
      f.dartUntil = 0;
      f.splitX = x;
      f.splitY = y;
      f.splitAt = t;
    }
  },

  drawAll(flock, pen) {
    for (const f of flock.creatures) drawMinnow(f, pen, flock);
  },
};

function drawMinnow(f: Minnow, pen: Pen, flock: Flock<Minnow>) {
  const k = flock.tuning as typeof DEFAULTS;
  const S = f.span;
  const beat = Math.min(1.6, k.tailBeat);
  const glow = clamp(f.flash * k.flash, 0, 1.6);
  pose.x = f.x;
  pose.y = f.y;
  pose.heading = f.heading;
  pose.span = S;
  pose.depth = f.depth;
  pose.id = f.id;
  const pal = pen.theme === "light" ? PAPER : DARK;

  // Far and small: a body stroke and a forked tail, brightening toward white as they turn.
  if (S < pen.cw * 5) {
    const color = mix(pal.far, pal.farFlash, Math.min(1, glow));
    const fog = Math.max(0, pen.fogFor(f.depth) * pal.farFog - 0.25 * glow);
    pen.toWorld(pose, -0.26, bend(f, -0.26, beat), at);
    pen.toWorld(pose, 0.45, 0, bt);
    pen.line(at.x, at.y, bt.x, bt.y, color, f.depth, undefined, fog);
    pen.toWorld(pose, -0.5, bend(f, -0.5, beat), at);
    pen.dot(at.x, at.y, tailGlyph(f.heading), pal.farTail, f.depth, Math.min(0.95, fog + 0.15));
    return;
  }

  const out = pen.ink;
  // Keep the body at least about a cell wide, so even a slim fish reads as solid.
  const minW = (pen.cw * 0.48) / S;
  const backLine = 0.08 * S > pen.cw * 0.9;
  pen.shape(pose, 0.56, (u, v) => {
    if (u > 0.5 || u < -0.52) return false;
    const vv = v - bend(f, u, beat);
    const av = Math.abs(vv);
    if (u < -0.3) {
      // A forked tail: two lobes spreading back, with a notch between them.
      const q = (-0.3 - u) / 0.2;
      const w = 0.024 + q * 0.12;
      if (av > w) return false;
      if (q > 0.45 && av < (q - 0.45) * 0.16) return false;
      return ink(out, ...pal.tail, INK_GLASS, q > 0.5 ? "<>" : "=");
    }
    const w = Math.max(halfWidth(u), minW * (u > 0.44 ? 0.6 : 1));
    if (av > w) return false;
    // A darker line down the back, on fish wide enough to show it beside the silver.
    if (backLine && av < w * 0.3 && u < 0.4 && u > -0.26) return ink(out, ...pal.back, INK_DARK, ":=");
    const c = mix(pal.deep, pal.pale, clamp(av / w, 0, 1) * 0.8 + 0.2 * clamp(u + 0.3, 0, 1));
    return ink(out, c[0], c[1], c[2], INK_SHIMMER);
  }, { light: 0.85 + pal.gain * glow, tilt: f.phase * 0.35 + f.turn * 0.8 });

  // A big dark eye on the head: one cell, so it reads the same however the fish turns.
  pen.toWorld(pose, 0.36, 0, at);
  pen.spot(at.x, at.y, "●", EYE, mix(pal.pale, pal.flash, Math.min(1, glow)), f.depth);

  // The sharpest turns throw off a white glint.
  if (glow > 0.45 && hash3(f.id, Math.floor(pen.t * 12), 5) < glow * 0.5) {
    pen.toWorld(pose, 0.1, 0, at);
    pen.spot(at.x, at.y, "*", GLINT, pal.pale, f.depth);
  }

  // Tiny eddies off the tail.
  if (hash3(f.id, Math.floor(pen.t * 4), 9) < 0.15) {
    pen.toWorld(pose, -0.45, bend(f, -0.45, beat), at);
    pen.shed(at.x, at.y, 0.05 * f.depth);
  }
}
