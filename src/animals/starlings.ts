/**
 * A murmuration of starlings.
 *
 * Like real starlings, each bird watches a fixed number of its nearest
 * neighbours (about seven, wherever they are), not everyone within a
 * distance: it keeps a little room from them, flies the way they fly and
 * drifts toward their middle. On top of that the flock keeps to a patch of
 * sky round a roost point that wanders slowly to and fro along the course:
 * free to sweep about near it, turned back harder the farther out a bird
 * gets. With the way they all want to fly wheeling round, the cloud
 * overshoots, turns back, stretches thin, folds over itself and pulses.
 * Stragglers that leave come back in upstream and rejoin. Lookups go through
 * a spatial grid. Birds that get packed close draw as dark, solid cells and
 * the ones in thin parts as faint glyphs, so density waves show as dark-thick
 * and light-thin bands rolling through the cloud.
 *
 * A click sends a wave of panic through the flock: birds near it veer
 * sharply away, and after a short delay each panicked bird passes the scare
 * (and the way it swerved) on to its neighbours, a little weaker each time,
 * so you see the wave travel out across the flock as a band of birds
 * flashing their pale undersides, before they close up again.
 *
 * Look: tiny, dark and glossy, with a sheen that turns violet to green as
 * they bank, and pale speckles. The near ones have a body and two flapping
 * wing strokes, the middle ones a single glyph whose wings beat (v - ^), the
 * far ones a dot. On paper (light theme) they're ink specks: a deep violet
 * to bottle-green gloss, buff speckles, and a lilac flash when scared.
 */
import { SHARED_TUNING, type Animal, type Creature, type Flock } from "../flock";
import type { RGB } from "../ink";
import { clamp, hash3, rand, TAU } from "../math";
import type { Pen } from "../renderer";

/** Most neighbours a bird can watch (the Neighbours knob goes up to this). */
const MAX_NEIGHBOURS = 12;

export interface Starling extends Creature {
  /** Wingbeat phase. */
  phase: number;
  /** The nearest neighbours it watches, found every step. */
  nb: Starling[];
  nbCount: number;
  /** 0 thin → 1 packed in tight. */
  dense: number;
  /** How scared it is right now, 1 → 0 as it calms down. */
  panic: number;
  /** The wave it last caught, and how strong it was when it caught it. */
  wave: number;
  level: number;
  /** When it passes the scare on to its neighbours (Infinity once it has). */
  passAt: number;
  /** Which way it veers away, unit vector. */
  ex: number;
  ey: number;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  density: 1,
  speed: 1,
  sway: 0.3,
  farthest: 0.4,
  farBias: 1.2,
  grip: 1,
  separation: 420,
  fog: 0.55,
  sparkle: 0.12,
  trail: 0.25,
  trailFade: 2,
  cohesion: 1,
  alignment: 1,
  neighbours: 7,
  waveSpeed: 1,
};

/** Glossy black with a violet or green sheen, and pale undersides and speckles. */
const VIOLET: RGB = [166, 112, 250];
const GREEN: RGB = [92, 196, 158];
const GLOSS: RGB = [150, 118, 214];
const FILL: RGB = [36, 22, 58];
const FILL_THICK: RGB = [62, 36, 100];
const SPECKLE: RGB = [232, 226, 244];
const UNDERSIDE: RGB = [236, 228, 255];
/** Glyphs on a flashing pale block. */
const INK_DARK_VIOLET: RGB = [44, 26, 78];

/** What a bird is drawn with in one theme. */
interface StarlingInks {
  violet: RGB;
  green: RGB;
  gloss: RGB;
  fill: RGB;
  fillThick: RGB;
  speckle: RGB;
  underside: RGB;
  /** How much the thin parts of the cloud fade back. */
  thin: number;
}

const DARK_INKS: StarlingInks = {
  violet: VIOLET, green: GREEN, gloss: GLOSS, fill: FILL, fillThick: FILL_THICK, speckle: SPECKLE, underside: UNDERSIDE, thin: 0.35,
};

/**
 * On paper a murmuration is ink specks on a pale sky: the gloss is deep violet turning to bottle
 * green (dark enough to read as near-black specks that still shift colour as they bank), the
 * speckles are buff gold rather than white, a scare flashes lilac instead of white, and the thin
 * parts fade back less, since fading toward paper makes them vanish rather than glow softly.
 */
const LIGHT_INKS: StarlingInks = {
  violet: [92, 48, 168], green: [18, 112, 92], gloss: [62, 34, 120], fill: FILL, fillThick: [54, 30, 92],
  speckle: [184, 132, 48], underside: [160, 120, 228], thin: 0.2,
};

/** How long a scare takes to hop from one bird to the next at Wave speed 1, s. */
const HOP = 0.13;
/** How much of the scare each hop passes on. */
const DECAY = 0.9;
/** How far round the click birds panic straight away, as a multiple of the nearest birds' wingspan. */
const SCARE_REACH = 1.8;

/** Per flock: the spatial grid, the scratch for the nearest-neighbour search, and the wave count. */
interface Murmuration {
  size: number;
  cols: number;
  rows: number;
  head: Int32Array;
  next: Int32Array;
  bestD: Float32Array;
  bestO: (Starling | null)[];
  waves: number;
}

const murmurations = new WeakMap<Flock<Starling>, Murmuration>();
const murmuration = (flock: Flock<Starling>) => {
  let m = murmurations.get(flock);
  if (!m) {
    m = {
      size: 1, cols: 0, rows: 0, head: new Int32Array(0), next: new Int32Array(0),
      bestD: new Float32Array(MAX_NEIGHBOURS), bestO: new Array(MAX_NEIGHBOURS).fill(null), waves: 0,
    };
    murmurations.set(flock, m);
  }
  return m;
};

/** Bucket everyone into grid cells of `size` px (anyone off screen goes in the nearest edge cell). */
function buildGrid(m: Murmuration, list: Creature[], W: number, H: number, size: number) {
  m.size = size;
  m.cols = Math.max(1, Math.ceil(W / size));
  m.rows = Math.max(1, Math.ceil(H / size));
  const n = m.cols * m.rows;
  if (m.head.length < n) m.head = new Int32Array(n);
  if (m.next.length < list.length) m.next = new Int32Array(Math.max(list.length, 64));
  m.head.fill(-1, 0, n);
  for (let i = 0; i < list.length; i++) {
    const c = clamp(Math.floor(list[i].x / size), 0, m.cols - 1);
    const r = clamp(Math.floor(list[i].y / size), 0, m.rows - 1);
    m.next[i] = m.head[r * m.cols + c];
    m.head[r * m.cols + c] = i;
  }
}

/** Find b's `want` nearest neighbours in the grid, searching outward one ring of cells at a time. */
function findNeighbours(b: Starling, list: Starling[], m: Murmuration, want: number) {
  const { bestD, bestO } = m;
  let found = 0;
  const bc = clamp(Math.floor(b.x / m.size), 0, m.cols - 1);
  const br = clamp(Math.floor(b.y / m.size), 0, m.rows - 1);
  for (let ring = 0; ring <= 2; ring++) {
    for (let r = br - ring; r <= br + ring; r++) {
      if (r < 0 || r >= m.rows) continue;
      for (let c = bc - ring; c <= bc + ring; c++) {
        if (c < 0 || c >= m.cols) continue;
        // Only the outer ring of cells is new.
        if (ring > 0 && r !== br - ring && r !== br + ring && c !== bc - ring && c !== bc + ring) continue;
        for (let i = m.head[r * m.cols + c]; i >= 0; i = m.next[i]) {
          const o = list[i];
          if (o === b || !o) continue;
          const d = (o.x - b.x) ** 2 + (o.y - b.y) ** 2;
          if (found === want && d >= bestD[want - 1]) continue;
          // Insertion into the sorted short list.
          let j = found < want ? found++ : want - 1;
          while (j > 0 && bestD[j - 1] > d) {
            bestD[j] = bestD[j - 1];
            bestO[j] = bestO[j - 1];
            j--;
          }
          bestD[j] = d;
          bestO[j] = o;
        }
      }
    }
    // Everyone in the next ring is at least this far away: stop once the list can't improve.
    if (found === want && bestD[want - 1] <= (ring * m.size) ** 2) break;
  }
  for (let j = 0; j < found; j++) b.nb[j] = bestO[j] as Starling;
  b.nbCount = found;
  return found > 0 ? Math.sqrt(bestD[found - 1]) : Infinity;
}

/** Cruising speed: nearly the same for everyone, so the depths don't split into layers. */
const cruiseOf = (b: Creature, flock: Flock<Starling>) => flock.animal.speed * flock.tuning.speed * (0.85 + 0.15 * b.depth);

const roost = { x: 0, y: 0 };
/** The middle of the sky the flock keeps to: it wanders slowly to and fro along the course. */
function roostOf(flock: Flock<Starling>) {
  const { width: W, height: H, time: t } = flock;
  const a = flock.course;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const along = 0.12 * (W * Math.abs(ca) + H * Math.abs(sa)) * Math.sin(t * 0.05 + 0.6);
  const across = 0.07 * (W * Math.abs(sa) + H * Math.abs(ca)) * Math.sin(t * 0.083 + 2);
  roost.x = W / 2 + ca * along - sa * across;
  roost.y = H / 2 + sa * along + ca * across;
  return roost;
}

const mix = (a: RGB, b: RGB, f: number): RGB => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];

export const starlings: Animal<Starling> = {
  key: "starlings",
  label: "Starling",
  swatch: [166, 112, 250],
  defaults: DEFAULTS,
  hide: ["shimmer", "spread"],
  controls: [
    ["Flocking", [
      { key: "cohesion", label: "Cohesion", min: 0, max: 3, step: 0.05, hint: "How strongly each bird closes in on its neighbours and the flock pulls back together." },
      { key: "alignment", label: "Alignment", min: 0, max: 3, step: 0.05, hint: "How closely each bird copies the way its neighbours fly." },
      { key: "neighbours", label: "Neighbours", min: 1, max: MAX_NEIGHBOURS, step: 1, hint: "How many of its nearest neighbours each bird keeps an eye on. Real starlings watch about seven." },
    ]],
    ["Panic", [
      { key: "waveSpeed", label: "Wave speed", min: 0.2, max: 3, step: 0.05, hint: "How fast a scare spreads from bird to bird after you click." },
    ]],
  ],
  area: 5600,
  max: 200,
  scale: 0.16,
  speed: 120,
  trail: { light: [120, 90, 170], dark: [130, 100, 200] },

  create: (c) => ({
    ...c,
    phase: rand(0, TAU),
    nb: new Array(MAX_NEIGHBOURS).fill(null),
    nbCount: 0,
    dense: 0,
    panic: 0,
    wave: 0,
    level: 0,
    passAt: Infinity,
    ex: 0,
    ey: 0,
  }),

  enter(b, flock) {
    b.nbCount = 0;
    b.panic = 0;
    b.level = 0;
    b.passAt = Infinity;
    // Seeded on screen (not flying in from the edge): start in the cloud round the roost.
    const { width: W, height: H } = flock;
    if (b.x >= 0 && b.y >= 0 && b.x <= W && b.y <= H) {
      const home = roostOf(flock);
      const a = rand(0, TAU);
      const r = Math.sqrt(Math.random());
      b.x = home.x + Math.cos(a) * r * W * 0.2;
      b.y = home.y + Math.sin(a) * r * H * 0.16;
    }
  },

  prepare(flock) {
    const k = flock.tuning as typeof DEFAULTS;
    const m = murmuration(flock);
    const list = flock.creatures;
    const t = flock.time;
    const span = flock.base * k.size;
    buildGrid(m, list, flock.width, flock.height, Math.max(18, span * 1.4));
    const want = clamp(Math.round(k.neighbours), 1, MAX_NEIGHBOURS);
    for (const b of list) {
      const far = findNeighbours(b, list, m, want);
      // Packed tight when even the farthest of its neighbours is close by.
      const thick = clamp(1 - (far / (span * Math.sqrt(want / 7)) - 0.9) / 1.3, 0, 1);
      b.dense += (thick - b.dense) * 0.25;
    }

    // The panic wave: each scared bird passes it on to its neighbours after a short delay.
    const hop = HOP / Math.max(0.05, k.waveSpeed);
    for (const b of list) {
      if (t < b.passAt) continue;
      b.passAt = Infinity;
      const pass = b.level * DECAY;
      if (pass < 0.12) continue;
      for (let j = 0; j < b.nbCount; j++) {
        const o = b.nb[j];
        if (o.gone || (o.wave === b.wave && o.level >= pass)) continue;
        o.wave = b.wave;
        o.level = pass;
        o.panic = Math.max(o.panic, pass);
        o.passAt = t + hop * rand(0.7, 1.3);
        // Veer mostly the way whoever passed it on veered, a little away from them.
        let dx = o.x - b.x;
        let dy = o.y - b.y;
        const d = Math.hypot(dx, dy) || 1;
        dx = (dx / d) * 0.4 + b.ex;
        dy = (dy / d) * 0.4 + b.ey;
        const e = Math.hypot(dx, dy) || 1;
        o.ex = dx / e;
        o.ey = dy / e;
      }
    }
  },

  update(b, flock, dt) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = flock.time;
    const cruise = cruiseOf(b, flock);
    const span = flock.base * k.size;
    const acc = flock.begin();

    // The way they all want to go keeps wheeling round, so the cloud banks and folds together.
    const wheel = 1.5 * Math.sin(t * 0.11) + 0.7 * Math.sin(t * 0.27 + 2);
    flock.steer(b, flock.heading + wheel, cruise, 0.35 * k.grip);

    // Boids, over its nearest neighbours.
    const room = span * 1.2;
    let sx = 0;
    let sy = 0;
    let svx = 0;
    let svy = 0;
    const n = b.nbCount;
    for (let j = 0; j < n; j++) {
      const o = b.nb[j];
      sx += o.x;
      sy += o.y;
      svx += o.vx;
      svy += o.vy;
      const dx = b.x - o.x;
      const dy = b.y - o.y;
      const d = Math.hypot(dx, dy);
      if (d < room && d > 1e-3) {
        const w = (1 - d / room) * k.separation;
        acc.x += (dx / d) * w;
        acc.y += (dy / d) * w;
      }
    }
    if (n > 0) {
      acc.x += (svx / n - b.vx) * 2.4 * k.alignment + (sx / n - b.x) * 0.5 * k.cohesion;
      acc.y += (svy / n - b.vy) * 2.4 * k.alignment + (sy / n - b.y) * 0.5 * k.cohesion;
    }

    // The roost: free to sweep about near it, then turned back harder the farther out a bird gets.
    // Overshooting and wheeling back is what stretches, folds and pulses the cloud.
    const home = roostOf(flock);
    const hx = b.x - home.x;
    const hy = b.y - home.y;
    const out = Math.hypot(hx / (flock.width * 0.32), hy / (flock.height * 0.3));
    const d = Math.hypot(hx, hy) || 1;
    const pull = (0.04 * d + Math.max(0, out - 0.5) * 520) * k.cohesion;
    acc.x -= (hx / d) * pull;
    acc.y -= (hy / d) * pull;

    // Keep up a steady flying speed.
    const speed = Math.hypot(b.vx, b.vy) || 1;
    acc.x += (b.vx / speed) * (cruise - speed) * 2;
    acc.y += (b.vy / speed) * (cruise - speed) * 2;

    // Scared: a sharp swerve toward the escape side (turning, not scattering) and a burst of speed.
    if (b.panic > 0.05) {
      const ux = b.vx / speed;
      const uy = b.vy / speed;
      const ahead = b.ex * ux + b.ey * uy;
      const w = b.panic * cruise * 7;
      acc.x += (b.ex - ahead * ux) * w + ux * b.panic * cruise * 1.5;
      acc.y += (b.ey - ahead * uy) * w + uy * b.panic * cruise * 1.5;
    }

    flock.move(b, dt, cruise * (1.5 + b.panic));
    flock.face(b, dt, 14);
    b.panic = Math.max(0, b.panic - dt * 1.8);
    // Quick wingbeats, quicker when scared, and now and then a short glide (wings still).
    const glide = hash3(b.id, Math.floor(t * 0.7 + b.roll * 5), 3) < 0.3 ? 0.15 : 1;
    b.phase += dt * TAU * 5 * (glide + b.panic * 1.5);
    if (flock.passed(b, span * 2)) flock.reenter(b);
  },

  /** A click scares the birds right beside it; the scare then spreads from bird to bird. */
  tap(x, y, flock) {
    const k = flock.tuning as typeof DEFAULTS;
    const m = murmuration(flock);
    const wave = ++m.waves;
    const R = flock.base * k.size * SCARE_REACH;
    const t = flock.time;
    for (const b of flock.creatures) {
      const dx = b.x - x;
      const dy = b.y - y;
      const d = Math.hypot(dx, dy) || 1;
      if (d > R) continue;
      b.wave = wave;
      b.level = 1;
      b.panic = 1;
      b.passAt = t + (HOP / Math.max(0.05, k.waveSpeed)) * rand(0.5, 1);
      b.ex = dx / d;
      b.ey = dy / d;
      const kick = cruiseOf(b, flock) * (0.6 + 0.8 * (1 - d / R));
      b.vx += b.ex * kick;
      b.vy += b.ey * kick;
      b.startledUntil = t + 0.6;
    }
  },

  drawAll(flock, pen) {
    for (const b of flock.creatures) drawStarling(b, pen, flock);
  },
};

const wing = { x: 0, y: 0 };
const shoulder = { x: 0, y: 0 };

/** A bird's colour: its sheen (0 violet → 1 green), glossier where packed, speckled or flashing when scared. */
function plumage(C: StarlingInks, sheen: number, dense: number, speckled: boolean, scare: number) {
  let color = mix(C.violet, C.green, sheen * sheen * 0.75);
  // Packed parts are darker and glossier.
  color = mix(color, C.gloss, dense * 0.4);
  if (speckled) color = C.speckle;
  if (scare > 0) color = mix(color, C.underside, scare);
  return color;
}

function drawStarling(b: Starling, pen: Pen, flock: Flock<Starling>) {
  const k = flock.tuning as typeof DEFAULTS;
  const t = pen.t;
  const S = b.span;
  const C = pen.theme === "light" ? LIGHT_INKS : DARK_INKS;
  // The sheen turns violet → green as the bird banks.
  const sheen = 0.5 + 0.5 * Math.sin(b.heading * 2 + t * 0.9 + b.id * 0.37);
  // Pale speckles twinkling here and there.
  const speckled = hash3(b.id, Math.floor(t * 3 + b.roll * 7), 11) < k.sparkle * 0.9;
  // Scared birds flash their pale undersides, so the wave shows as it travels.
  const scare = clamp((b.panic - 0.1) * 1.4, 0, 1);
  const color = plumage(C, sheen, b.dense, speckled, scare);
  // Thin parts fade back; packed ones and scared ones stand out.
  const fog = clamp(pen.fogFor(b.depth) + C.thin * (1 - b.dense) - 0.4 * scare, 0, 0.92);
  const fill = b.dense > 0.7 ? C.fillThick : C.fill;
  const solid = b.dense > 0.55 && scare < 0.5;
  // On paper the plumage is ink-dark, which would vanish on a dark block: there it keeps the bright sheen.
  const glyph = solid && C !== DARK_INKS ? plumage(DARK_INKS, sheen, b.dense, speckled, scare) : color;
  // Wings up, level or down.
  const beat = Math.cos(b.phase);
  const flap = beat > 0.35 ? "v" : beat < -0.35 ? "^" : "-";

  // Mid-scare: the pale underside flashes as a light block, so the wave reads as a bright band.
  if (scare > 0.3 && S < pen.cw * 2.8) {
    pen.spot(b.x, b.y, S < pen.cw * 1.6 ? "." : flap, INK_DARK_VIOLET, mix(FILL_THICK, UNDERSIDE, 0.25 + 0.5 * scare), b.depth);
    return;
  }

  // Far: a single dot, heavier where the flock is thick.
  if (S < pen.cw * 1.6) {
    if (solid) pen.spot(b.x, b.y, ".", glyph, fill, b.depth);
    else pen.dot(b.x, b.y, b.dense > 0.3 || scare > 0 ? "*" : beat > 0 ? "." : "'", color, b.depth, fog);
    return;
  }

  // Middle distance: one glyph whose wings flap up and down, on a dark block where the flock is thick.
  if (S < pen.cw * 2.8) {
    if (solid) pen.spot(b.x, b.y, flap, glyph, fill, b.depth);
    else pen.dot(b.x, b.y, flap, color, b.depth, fog);
    return;
  }

  // Near: a body and two wing strokes out to the sides, the tips sweeping forward and back with each beat.
  const h = b.heading;
  if (scare > 0.3) pen.spot(b.x, b.y, "o", INK_DARK_VIOLET, mix(FILL_THICK, UNDERSIDE, 0.25 + 0.5 * scare), b.depth);
  else if (solid) pen.spot(b.x, b.y, speckled ? "*" : "o", glyph, fill, b.depth);
  else pen.dot(b.x, b.y, "o", color, b.depth, fog);
  const reach = Math.max(pen.cw * 1.4, S * 0.5) * (0.65 + 0.35 * Math.abs(Math.sin(b.phase)));
  for (const side of [-1, 1]) {
    const out = h + side * Math.PI / 2;
    shoulder.x = b.x + Math.cos(out) * pen.cw * 0.6;
    shoulder.y = b.y + Math.sin(out) * pen.cw * 0.6;
    const a = h + side * (Math.PI / 2 + 0.45 * beat);
    wing.x = b.x + Math.cos(a) * reach;
    wing.y = b.y + Math.sin(a) * reach;
    pen.line(shoulder.x, shoulder.y, wing.x, wing.y, color, b.depth, undefined, fog);
  }
  if (b.panic > 0.5) pen.shed(b.x, b.y, 0.04 * b.depth);
}
