/**
 * Humpback whales seen from above, gliding slowly along the course.
 *
 * Only a few at a time, and huge: the nearest fills most of the screen's
 * short side. Each whale is a coarse follow-the-leader spine (the head swims,
 * every node behind it trails at a fixed spacing, with a stiff limit per
 * joint so the body only bends in long, lazy curves). Whales beat their tail
 * up and down, so from above the stroke reads as a slow side-to-side wave
 * along the back while the flukes broaden and narrow as they tilt through
 * each stroke, and grow and brighten a little at the top of it. The long
 * pectoral fins (a third of the body, white-edged, with a knobbly leading
 * edge) sweep slowly back and forth. A faint wake trails off the flukes.
 *
 * Now and then a whale blows: a burst of mist rises from the blowhole,
 * billows out and fades over a second and a half, left behind as the whale
 * glides on. A click makes the whale nearest it dive: the body fades down
 * into the deep and shrinks a little, the flukes lift last (showing their
 * pale undersides) and leave a smooth footprint on the surface; it stays
 * down a few seconds, still swimming, then comes back up with a blow.
 *
 * Look: a deep indigo-slate back, lighter mottling, knobs and barnacles on
 * the head, a pale underside showing along the flanks with ventral grooves
 * near the throat, a small dorsal hump, flukes with a white scalloped
 * trailing edge. On paper (light theme) the pale parts can't glow, so the
 * whale is inked instead: the white fins become a pale periwinkle wash held by
 * a dark indigo pencil line, the flukes' white scalloped edge is inked, the
 * flanks are a deeper periwinkle, barnacles are cream crusts with inked
 * centres and the blow is a blue-grey spray.
 *
 * Cost: big shapes, so the samplers stay cheap. All the spine work (the
 * drawn spine, arc lengths, the spine in the body's own frame, bounds) is
 * done once per frame; the body sampler rejects points outside the spine's
 * bounds at once and only measures the three spine segments nearest the
 * point. Fins and flukes are separate small shapes with tight reaches.
 */
import { SHARED_TUNING, type Animal, type Creature, type Flock } from "../flock";
import { INK_DARK, INK_LIT, INK_SCALE, ink, type RGB } from "../ink";
import { angleDiff, clamp, hash3, rand, smoothstep, TAU } from "../math";
import { lineGlyph, type Pen, type Pose } from "../renderer";
import { seg as nearest, toSegment } from "./shapes";

/** Spine nodes, head first: node i sits at s = i / (NODES - 1) of the body (0 snout → 1 fluke notch). */
const NODES = 11;
/** The body stops here; the flukes take over. */
const BODY_END = 0.94;
/** Where the flukes are centred along the spine. */
const FLUKE_AT = 0.965;
/** Where the pectoral fins join (s), and the blowhole. */
const FIN_AT = 0.3;
const BLOWHOLE_AT = 0.19;
/** How long a blow lasts, s. */
const SPOUT_LIFE = 1.6;
/** Rates the body sinks and rises at, per second (0 → 1 is a full dive). */
const SINK_RATE = 0.42;
const RISE_RATE = 0.36;

export interface Whale extends Creature {
  /** Simulated spine, head first: [x0, y0, x1, y1, …]. */
  nodes: Float32Array;
  /** Drawn spine (sim spine + stroke wave), rebuilt every frame. */
  rs: Float32Array;
  /** Arc length along the drawn spine, in units of the drawn length. */
  arc: Float32Array;
  /** Drawn spine in the body pose's frame, units of the drawn length. */
  nu: Float32Array;
  nv: Float32Array;
  /** Fluke stroke phase. */
  phase: number;
  /** 0 at the surface → 1 deep down. */
  sink: number;
  /** When a dive began (-1 when not diving) and when it heads back up. */
  diveAt: number;
  surfaceAt: number;
  rising: boolean;
  /** Has it blown since the last dive? */
  blown: boolean;
  /** The current (or last) blow: when, where, how many so far (seeds its mist). */
  spoutAt: number;
  spoutX: number;
  spoutY: number;
  spoutDir: number;
  spouts: number;
  nextSpout: number;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  density: 1,
  speed: 1,
  sway: 0.03,
  spread: 0.14,
  farthest: 0.45,
  farBias: 1.2,
  grip: 1,
  separation: 260,
  fog: 0.7,
  trail: 1.5,
  trailFade: 0.45,
  sparkle: 0.05,
  undulation: 1,
  finSweep: 1,
  meander: 0.5,
  spouts: 1,
  diveTime: 6,
};

// Indigo: the back is a deep block of it (lit ink halves it), the highlights and edges pale.
const BACK: RGB = [86, 102, 210];
const MOTTLE: RGB = [124, 138, 226];
const HUMP: RGB = [150, 164, 240];
const BELLY: RGB = [156, 170, 228];
const KNOB: RGB = [176, 188, 244];
const BARNACLE: RGB = [228, 232, 252];
const BLOWHOLE: RGB = [18, 20, 44];
const FIN: RGB = [86, 102, 206];
const FIN_EDGE: RGB = [214, 222, 248];
const FLUKE: RGB = [74, 88, 190];
const FLUKE_EDGE: RGB = [206, 216, 246];
const UNDERSIDE: RGB = [196, 206, 240];
const UNDER_MARK: RGB = [52, 60, 128];
const MIST: RGB = [216, 228, 255];
/** Roughly what a lit back block looks like, for mist drifting over it. */
const BACK_BLOCK: RGB = [46, 54, 114];

/** What each part is drawn with in one theme. */
interface WhaleInks {
  belly: RGB;
  knob: RGB;
  knobKind: number;
  barnacle: RGB;
  barnacleKind: number;
  finEdge: RGB;
  /** The fins' outline (on paper only; in the dark the pale fins carry their own shape). */
  rim: RGB;
  flukeEdge: RGB;
  flukeEdgeKind: number;
  underside: RGB;
  /** Mist over open water. */
  mist: RGB;
}

const DARK_INKS: WhaleInks = {
  belly: BELLY, knob: KNOB, knobKind: INK_LIT, barnacle: BARNACLE, barnacleKind: INK_LIT, finEdge: FIN_EDGE,
  rim: BARNACLE, flukeEdge: FLUKE_EDGE, flukeEdgeKind: INK_SCALE, underside: UNDERSIDE, mist: MIST,
};

/**
 * On paper: the indigo back stays a deep wash, but everything pale-on-dark is redrawn. The white
 * fins become a pale periwinkle wash inside a dark indigo pencil line; barnacles turn to cream
 * crusts with inked centres; the scalloped trailing edge of the flukes is inked; the flanks are a
 * deeper periwinkle so their soft edges still show; the blow is a blue-grey spray, not white mist.
 */
const LIGHT_INKS: WhaleInks = {
  belly: [116, 132, 208], knob: [150, 164, 230], knobKind: INK_SCALE, barnacle: [236, 230, 214], barnacleKind: INK_SCALE,
  finEdge: [176, 188, 236], rim: [34, 40, 96], flukeEdge: [150, 164, 228], flukeEdgeKind: INK_SCALE,
  underside: [178, 190, 236], mist: [84, 106, 176],
};

/** Body half-width at s (0 snout → 1 fluke notch), as a fraction of length. */
function halfWidth(s: number) {
  if (s < 0.17) {
    // A broad, rounded snout.
    const e = (0.17 - s) / 0.17;
    return 0.102 * Math.sqrt(1 - e * e * e);
  }
  if (s < 0.4) return 0.102 + 0.014 * Math.sin(((s - 0.17) / 0.23) * (Math.PI / 2));
  return 0.116 - 0.09 * smoothstep(0.44, 0.92, s);
}

/** How deep the flukes are, 0 → 1: on the way down they stay up until the body is nearly gone. */
function flukeSink(w: Whale) {
  return w.rising || w.diveAt < 0 ? w.sink : smoothstep(0.55, 1, w.sink);
}

/** How far the flukes are lifted out of the water mid-dive, 0 → 1. */
function flukeLift(w: Whale) {
  if (w.diveAt < 0 || w.rising) return 0;
  return Math.sin(Math.PI * clamp((w.sink - 0.25) / 0.72, 0, 1));
}

/** Interpolated point at s along a spine array, into out. */
function along(n: Float32Array, s: number, out: { x: number; y: number }) {
  const f = s * (NODES - 1);
  const i = Math.min(NODES - 2, Math.floor(f));
  const q = f - i;
  out.x = n[i * 2] + (n[i * 2 + 2] - n[i * 2]) * q;
  out.y = n[i * 2 + 1] + (n[i * 2 + 3] - n[i * 2 + 1]) * q;
  return out;
}

const pt = { x: 0, y: 0 };

/** Start a blow from the blowhole. */
function blow(w: Whale, t: number) {
  along(w.nodes, BLOWHOLE_AT, pt);
  w.spoutAt = t;
  w.spoutX = pt.x;
  w.spoutY = pt.y;
  w.spoutDir = w.heading;
  w.spouts++;
  w.blown = true;
}

function dive(w: Whale, flock: Flock<Whale>) {
  const k = flock.tuning as typeof DEFAULTS;
  w.diveAt = flock.time;
  w.surfaceAt = flock.time + 1 / SINK_RATE + k.diveTime * rand(0.8, 1.2);
  w.rising = false;
  w.blown = false;
}

export const whales: Animal<Whale> = {
  key: "whales",
  label: "Whale",
  swatch: [104, 120, 220],
  defaults: DEFAULTS,
  hide: ["shimmer"],
  controls: [
    ["Swimming", [
      { key: "undulation", label: "Undulation", min: 0, max: 3, step: 0.05, hint: "How much the body waves and the flukes rise and fall with each stroke." },
      { key: "finSweep", label: "Fin sweep", min: 0, max: 3, step: 0.05, hint: "How far the long front fins sweep back and forth." },
      { key: "meander", label: "Meander", min: 0, max: 2, step: 0.05, hint: "How much they wander off a straight line in long, slow curves." },
    ]],
    ["Breathing", [
      { key: "spouts", label: "Spout how often", min: 0, max: 4, step: 0.05, hint: "How often they blow a spout of mist. 0 means only when coming back up from a dive." },
      { key: "diveTime", label: "Dive time", min: 1, max: 20, step: 0.5, hint: "How many seconds a whale stays down after you click it." },
    ]],
  ],
  area: 330000,
  max: 16,
  scale: 3,
  speed: 34,
  trail: { light: [90, 110, 190], dark: [118, 142, 232] },

  create: (c) => ({
    ...c,
    nodes: new Float32Array(NODES * 2),
    rs: new Float32Array(NODES * 2),
    arc: new Float32Array(NODES),
    nu: new Float32Array(NODES),
    nv: new Float32Array(NODES),
    phase: rand(0, TAU),
    sink: 0,
    diveAt: -1,
    surfaceAt: 0,
    rising: false,
    blown: true,
    spoutAt: -99,
    spoutX: 0,
    spoutY: 0,
    spoutDir: 0,
    spouts: 0,
    nextSpout: 0,
  }),

  /** Lay the spine out straight behind the head and start a fresh life at the surface. */
  enter(w, flock) {
    const seg = w.span / (NODES - 1);
    for (let i = 0; i < NODES; i++) {
      w.nodes[i * 2] = w.x - Math.cos(w.heading) * seg * i;
      w.nodes[i * 2 + 1] = w.y - Math.sin(w.heading) * seg * i;
    }
    w.sink = 0;
    w.diveAt = -1;
    w.rising = false;
    w.blown = true;
    w.spoutAt = -99;
    w.nextSpout = flock.time + rand(1, 14);
  },

  /** The pointer is taken through flock.lure() in update, so skip the generic pull. */
  nudge() {},
  update(w, flock, dt) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = flock.time;
    const cruise = flock.cruise(w);

    // Long, lazy curves around the course, and a slow turn: whales don't steer hard.
    let want = flock.lure(w, flock.heading + w.bias * k.spread + k.meander * 0.4 * Math.sin(t * 0.09 + w.id * 2.3));
    const acc = flock.begin();
    flock.separate(w, k.separation, 0.36);
    if (acc.x || acc.y) want = Math.atan2(Math.sin(want) * cruise + acc.y * 0.3, Math.cos(want) * cruise + acc.x * 0.3);
    const turn = 0.22 * k.grip * dt;
    w.heading += clamp(angleDiff(w.heading, want), -turn, turn);
    // A gentle surge with each fluke stroke.
    const speed = cruise * (0.93 + 0.07 * Math.sin(w.phase - 0.6));
    w.vx = Math.cos(w.heading) * speed;
    w.vy = Math.sin(w.heading) * speed;
    w.x += w.vx * dt;
    w.y += w.vy * dt;
    w.phase += dt * TAU * (0.12 + speed * 0.003);

    // Follow-the-leader spine, stiff at every joint.
    const n = w.nodes;
    const seg = w.span / (NODES - 1);
    n[0] = w.x;
    n[1] = w.y;
    let prev = w.heading + Math.PI;
    for (let i = 1; i < NODES; i++) {
      let a = Math.atan2(n[i * 2 + 1] - n[i * 2 - 1], n[i * 2] - n[i * 2 - 2]);
      a = prev + clamp(angleDiff(prev, a), -0.07, 0.07);
      n[i * 2] = n[i * 2 - 2] + Math.cos(a) * seg;
      n[i * 2 + 1] = n[i * 2 - 1] + Math.sin(a) * seg;
      prev = a;
    }

    // Diving: down, a while under, then back up with a blow.
    if (w.diveAt >= 0) {
      if (t < w.surfaceAt) {
        const before = w.sink;
        w.sink = Math.min(1, w.sink + dt * SINK_RATE);
        // The flukes slip under: a smooth footprint on the surface.
        if (before < 0.85 && w.sink >= 0.85) {
          along(n, FLUKE_AT, pt);
          flock.events.push({ x: pt.x, y: pt.y, radius: Math.max(2, Math.round(3 * w.depth)), amount: 0.6 });
        }
      } else {
        w.rising = true;
        w.sink = Math.max(0, w.sink - dt * RISE_RATE);
        if (w.sink < 0.2 && !w.blown) blow(w, t);
        if (w.sink === 0) {
          w.diveAt = -1;
          w.rising = false;
          w.nextSpout = t + rand(8, 16) / Math.max(0.25, k.spouts);
        }
      }
    }
    // Blowing now and then while at the surface.
    if (t > w.nextSpout) {
      if (k.spouts > 0 && w.diveAt < 0) blow(w, t);
      w.nextSpout = t + (k.spouts > 0 ? (14 / k.spouts) * rand(0.6, 1.4) : rand(2, 6));
    }

    if (flock.passed(w, w.span * 1.35)) flock.reenter(w);
  },

  /** The whale nearest the click (if the click is near enough to it) dives. */
  tap(x, y, flock) {
    flock.events.push({ x, y, radius: 4, amount: 1 });
    let best: Whale | null = null;
    let bestD = Infinity;
    for (const w of flock.creatures) {
      if (w.diveAt >= 0) continue;
      const n = w.nodes;
      let d = Infinity;
      for (let i = 0; i < NODES - 1; i++) d = Math.min(d, toSegment(x, y, n[i * 2], n[i * 2 + 1], n[i * 2 + 2], n[i * 2 + 3]));
      if (d < w.span * 0.2 + 80 && d < bestD) {
        bestD = d;
        best = w;
      }
    }
    if (best) dive(best, flock);
  },

  draw(w, pen, flock) {
    drawWhale(w, pen, flock);
  },
};

const finPose: Pose = { x: 0, y: 0, heading: 0, span: 1, depth: 1, id: 0 };
const flukePose: Pose = { x: 0, y: 0, heading: 0, span: 1, depth: 1, id: 0 };
const bodyPose: Pose = { x: 0, y: 0, heading: 0, span: 1, depth: 1, id: 0 };
const tail = { x: 0, y: 0 };

function drawWhale(w: Whale, pen: Pen, flock: Flock<Whale>) {
  const k = flock.tuning as typeof DEFAULTS;
  const sink = w.sink;
  const fs = flukeSink(w);
  const lift = flukeLift(w);
  const base = pen.fogFor(w.depth);
  const und = k.undulation;

  if (sink < 0.985 || fs < 0.985) {
    // ── the drawn spine: the sim spine shrunk toward its middle as it sinks, plus the stroke wave
    const shrink = 1 - 0.12 * sink;
    const L = w.span * shrink;
    const n = w.nodes;
    const rs = w.rs;
    const arc = w.arc;
    const mid = (NODES >> 1) * 2;
    const mx = n[mid];
    const my = n[mid + 1];
    for (let i = 0; i < NODES; i++) {
      const s = i / (NODES - 1);
      const a = Math.max(0, i - 1);
      const b = Math.min(NODES - 1, i + 1);
      let tx = n[a * 2] - n[b * 2];
      let ty = n[a * 2 + 1] - n[b * 2 + 1];
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl;
      ty /= tl;
      // Seen from above, the up-and-down stroke shows as a slow sideways wave growing toward the tail.
      const off = L * 0.018 * und * s * s * Math.sin(w.phase - s * 2.2);
      rs[i * 2] = mx + (n[i * 2] - mx) * shrink - ty * off;
      rs[i * 2 + 1] = my + (n[i * 2 + 1] - my) * shrink + tx * off;
      arc[i] = i === 0 ? 0 : arc[i - 1] + Math.hypot(rs[i * 2] - rs[i * 2 - 2], rs[i * 2 + 1] - rs[i * 2 - 1]) / L;
    }
    const total = arc[NODES - 1] || 1;
    const fogBody = base + (0.97 - base) * sink;
    const fogFluke = (base + (0.97 - base) * fs) * (1 - 0.6 * lift);
    // Flukes in the air during a dive draw over what's left of the body.
    const flukesOnTop = lift > 0.2;
    if (!flukesOnTop && fs < 0.985) drawFlukes(w, pen, L, fogFluke, lift, und);
    if (sink < 0.985) {
      drawFins(w, pen, L, fogBody, k.finSweep);
      drawBody(w, pen, L, total, fogBody);
    }
    if (flukesOnTop) drawFlukes(w, pen, L, fogFluke, lift, und);

    // A faint wake just behind the flukes: off both tips and the notch.
    if (fs < 0.9) {
      const amount = 0.06 * w.depth * (1 - fs);
      for (let side = -1; side <= 1; side++) {
        pen.toWorld(flukePose, side ? -0.1 : -0.06, side * 0.12, tail);
        pen.shed(tail.x, tail.y, side ? amount : amount * 0.6);
      }
    }
  }
  drawSpout(w, pen);
}

/** The body: a single shape sampled against the drawn spine. */
function drawBody(w: Whale, pen: Pen, L: number, total: number, fog: number) {
  const out = pen.ink;
  const rs = w.rs;
  const arc = w.arc;
  const nu = w.nu;
  const nv = w.nv;
  // Pose: midway between the snout and the end of the body, facing along that chord.
  along(rs, BODY_END, tail);
  const hx = rs[0];
  const hy = rs[1];
  const p = bodyPose;
  p.x = (hx + tail.x) / 2;
  p.y = (hy + tail.y) / 2;
  p.heading = Math.atan2(hy - tail.y, hx - tail.x);
  p.span = L;
  p.depth = w.depth;
  p.id = w.id;
  const hc = Math.cos(p.heading);
  const hs = Math.sin(p.heading);
  // The spine in the pose's frame, and its bounds (plus the widest the body gets).
  const M = 0.12;
  let uMin = Infinity;
  let uMax = -Infinity;
  let vMin = Infinity;
  let vMax = -Infinity;
  let reach = 0;
  const last = Math.min(NODES - 1, Math.ceil(BODY_END * (NODES - 1)));
  for (let i = 0; i < NODES; i++) {
    const dx = (rs[i * 2] - p.x) / L;
    const dy = (rs[i * 2 + 1] - p.y) / L;
    const u = dx * hc + dy * hs;
    const v = dy * hc - dx * hs;
    nu[i] = u;
    nv[i] = v;
    if (i > last) continue;
    if (u < uMin) uMin = u;
    if (u > uMax) uMax = u;
    if (v < vMin) vMin = v;
    if (v > vMax) vMax = v;
    reach = Math.max(reach, Math.hypot(u, v));
  }
  uMin -= M;
  uMax += 0.01;
  vMin -= M;
  vMax += M;
  const seed = w.id * 1.37;
  const groove = lineGlyph(p.heading);
  const id = w.id;
  const C = pen.theme === "light" ? LIGHT_INKS : DARK_INKS;
  const { belly, knob, knobKind, barnacle, barnacleKind } = C;

  pen.shape(p, reach + M, (u, v) => {
    if (u < uMin || u > uMax || v < vMin || v > vMax) return false;
    // Nodes run head (largest u) to tail: find the segment around u, then measure its neighbours too.
    let j = 0;
    while (j < NODES - 2 && nu[j + 1] > u) j++;
    const j0 = j > 0 ? j - 1 : 0;
    const j1 = j < NODES - 2 ? j + 1 : NODES - 2;
    let best = Infinity;
    let s = 0;
    let side = 0;
    for (let i = j0; i <= j1; i++) {
      const au = nu[i];
      const av = nv[i];
      const su = nu[i + 1] - au;
      const sv = nv[i + 1] - av;
      const len2 = su * su + sv * sv || 1e-6;
      let q = ((u - au) * su + (v - av) * sv) / len2;
      q = q < 0 ? 0 : q > 1 ? 1 : q;
      const du = u - au - su * q;
      const dv = v - av - sv * q;
      const d2 = du * du + dv * dv;
      if (d2 < best) {
        best = d2;
        s = (arc[i] + q * (arc[i + 1] - arc[i])) / total;
        side = su * dv - sv * du;
      }
    }
    if (s > BODY_END || best > 0.0136) return false;
    const aa = Math.sqrt(best);
    const hw = halfWidth(s);
    if (aa > hw) return false;
    const a = side >= 0 ? aa : -aa;
    out.au = s;
    out.av = a;
    const x = aa / hw;

    // The pale underside shows along the flanks: wider at the throat, with the ventral grooves.
    const rim = s < 0.42 ? 0.68 + 0.2 * smoothstep(0.08, 0.42, s) : 0.88;
    if (x > rim && s > 0.04 && s < 0.86) return ink(out, ...belly, INK_SCALE, s < 0.42 ? groove : null);
    // Knobs on the head and barnacles on the chin.
    if (s < 0.17) {
      if (s < 0.045) return ink(out, ...barnacle, barnacleKind, "*o");
      const row = aa < 0.012 || Math.abs(x - 0.62) < 0.1;
      if (row && (s * 40) % 1 < 0.5) return ink(out, ...knob, knobKind, "o");
    }
    // The blowhole: a dark double slit.
    if (s > BLOWHOLE_AT - 0.01 && s < BLOWHOLE_AT + 0.012 && aa < 0.016) return ink(out, ...BLOWHOLE, INK_DARK, "\"");
    // A small dorsal hump catching the light, its shadow just behind.
    if (s > 0.6 && s < 0.7 && aa < 0.024 * Math.sin(((s - 0.6) / 0.1) * Math.PI)) return ink(out, ...HUMP, INK_LIT, "^");
    if (s >= 0.7 && s < 0.735 && aa < 0.014) return ink(out, ...BLOWHOLE, INK_DARK, "%");
    // Barnacle speckles, mostly on the front half and the flanks.
    if ((s < 0.35 || x > 0.5) && hash3(Math.round(s * 70), Math.round(a * 70), id + 5) > 0.972) {
      return ink(out, ...barnacle, barnacleKind, ".*");
    }
    // Lighter mottling over a back that's brightest along the spine.
    const m = Math.sin(s * 19 + seed) * Math.cos(a * 37 + seed * 1.7) + 0.6 * Math.sin(s * 43 - a * 29 + seed * 2.3);
    if (m > 0.8) return ink(out, ...MOTTLE, INK_LIT, ".:");
    const shade = 0.8 + 0.32 * (1 - x * x);
    return ink(out, BACK[0] * shade, BACK[1] * shade, BACK[2] * shade, INK_LIT, " ");
  }, { fog });
}

/** The two long pectoral fins, sweeping slowly; drawn before the body so it covers their roots. */
function drawFins(w: Whale, pen: Pen, L: number, fog: number, sweepKnob: number) {
  const out = pen.ink;
  const rs = w.rs;
  const t = pen.t;
  // Root on the drawn spine and the body's facing there.
  const f = FIN_AT * (NODES - 1);
  const i = Math.round(f);
  let tx = rs[(i - 1) * 2] - rs[(i + 1) * 2];
  let ty = rs[(i - 1) * 2 + 1] - rs[(i + 1) * 2 + 1];
  const tl = Math.hypot(tx, ty) || 1;
  tx /= tl;
  ty /= tl;
  const facing = Math.atan2(ty, tx);
  const root = halfWidth(FIN_AT) * 0.7 * L;
  const C = pen.theme === "light" ? LIGHT_INKS : DARK_INKS;
  const { finEdge, rim, barnacle, barnacleKind } = C;
  // On paper the trailing edge is inked too (in the dark the pale fin needs no outline).
  const trailRim = C === LIGHT_INKS ? 0.62 : 2;
  for (let side = -1; side <= 1; side += 2) {
    // Held swept back, sweeping slowly forward and back, each fin a little out of step.
    const sweep = sweepKnob * 0.26 * Math.sin(t * 0.45 + w.id * 1.9 + side * 0.5);
    const back = 0.72 - sweep;
    const dir = facing + side * (Math.PI / 2 + back);
    // As it sweeps forward it twists a little flatter: slightly longer from above.
    const len = 0.31 * (0.93 + 0.07 * Math.cos(t * 0.45 + w.id * 1.9 + side * 0.5 + 1.2));
    const rx = rs[i * 2] - ty * root * side;
    const ry = rs[i * 2 + 1] + tx * root * side;
    const p = finPose;
    p.x = rx + Math.cos(dir) * len * 0.5 * L;
    p.y = ry + Math.sin(dir) * len * 0.5 * L;
    p.heading = dir;
    p.span = L;
    p.depth = w.depth;
    p.id = w.id * 3 + side;
    const half = len * 0.5;
    // White fins with a darker top only toward the root, mottled per whale.
    const core = 0.35 + 0.25 * hash3(w.id, side, 9);
    pen.shape(p, half + 0.05, (u, v) => {
      if (u < -half || u > half || v > 0.07 || v < -0.07) return false;
      const q = (u + half) / len;
      // Root → tip: tapering, rounded at the tip, curved a little toward the trailing edge.
      const c = 0.048 * (1 - 0.72 * q) * Math.sqrt(1 - q * q * q * q * q * q);
      const dv = v - side * 0.012 * Math.sin(Math.PI * q);
      // The leading edge faces forward: the side away from `side` in the fin's frame.
      const lead = -side * dv;
      const ad = Math.abs(dv);
      if (lead > 0) {
        // Knobbly leading edge: a row of rounded tubercles.
        const bump = q > 0.08 && q < 0.94 ? Math.max(0, Math.sin(q * Math.PI * 9)) : 0;
        const edge = c * (1 + 0.38 * bump);
        if (ad > edge) return false;
        if (ad > c * 0.98) return ink(out, ...barnacle, barnacleKind, "o");
        if (ad > c * (trailRim + 0.2)) return ink(out, ...rim, INK_SCALE);
        return ad > c * 0.45 || q > core ? ink(out, ...finEdge, INK_SCALE) : ink(out, ...FIN, INK_LIT, " ");
      }
      if (ad > c * 0.85) return false;
      if (ad > c * trailRim) return ink(out, ...rim, INK_SCALE);
      return ad > c * 0.4 || q > core ? ink(out, ...finEdge, INK_SCALE) : ink(out, ...FIN, INK_LIT, " ");
    }, { fog });
  }
}

/** The flukes: broadening and narrowing as they tilt through each stroke, bigger and brighter at the top. */
function drawFlukes(w: Whale, pen: Pen, L: number, fog: number, lift: number, und: number) {
  const out = pen.ink;
  const rs = w.rs;
  along(rs, FLUKE_AT, tail);
  const n1 = (NODES - 1) * 2;
  const n0 = (NODES - 2) * 2;
  const up = Math.sin(w.phase);
  const tilt = Math.abs(Math.cos(w.phase));
  // Mid-stroke the flukes are pitched steepest, so they look shortest from above.
  const chord = lift > 0 ? 1 : clamp(1 - 0.32 * und * tilt, 0.4, 1);
  const spread = (1 + 0.07 * und * up) * (1 + 0.15 * lift);
  const p = flukePose;
  p.x = tail.x;
  p.y = tail.y;
  p.heading = Math.atan2(rs[n0 + 1] - rs[n1 + 1], rs[n0] - rs[n1]);
  p.span = L * spread;
  p.depth = w.depth;
  p.id = w.id * 7;
  const HS = 0.165;
  const id = w.id;
  const { flukeEdge, flukeEdgeKind, underside } = pen.theme === "light" ? LIGHT_INKS : DARK_INKS;
  pen.shape(p, HS + 0.03, (u, v) => {
    const av = Math.abs(v);
    if (av > HS || u > 0.055 || u < -0.1) return false;
    const x = av / HS;
    // Swept-back lobes, a notch in the middle, a scalloped trailing edge.
    const le = 0.05 - 0.085 * Math.pow(x, 1.6);
    let te = -0.035 - 0.05 * Math.sqrt(x) - 0.009 * Math.abs(Math.sin(x * Math.PI * 6));
    if (x < 0.07) te += 0.022 * (1 - x / 0.07);
    const x3 = x * x * x;
    const half = ((le - te) / 2) * Math.sqrt(1 - x3 * x3) * chord;
    const du = u - (le + te) / 2;
    if (du > half || du < -half) return false;
    if (lift > 0.35) {
      // Lifted for the dive: the pale underside with each whale's own dark markings.
      const mark = Math.sin(x * 9 + id) * Math.cos(du * 60 + id * 2.1) > 0.2 || du > half - 0.008;
      return mark ? ink(out, ...UNDER_MARK, INK_DARK, "%#") : ink(out, ...underside, INK_SCALE);
    }
    if (du < -half + 0.013 * chord + 0.004) return ink(out, ...flukeEdge, flukeEdgeKind);
    return ink(out, ...FLUKE, INK_LIT, du > half * 0.55 ? "." : " ");
  }, { fog, light: 1 + 0.12 * und * up });
}

/** Is (x, y) over this whale's front half (where a blow drifts)? Measured against the sim spine. */
function overBack(w: Whale, x: number, y: number) {
  const n = w.nodes;
  const L = w.span * (1 - 0.12 * w.sink);
  for (let i = 0; i < 5; i++) {
    const d = toSegment(x, y, n[i * 2], n[i * 2 + 1], n[i * 2 + 2], n[i * 2 + 3]);
    if (d < halfWidth((i + nearest.t) / (NODES - 1)) * L * 0.92) return true;
  }
  return false;
}

const mist: RGB = [0, 0, 0];
const mistFill: RGB = [0, 0, 0];

/**
 * A blow: mist rising from the blowhole, billowing out and fading, left behind as the whale glides
 * on. Seen from above the column comes straight at you, so it reads as a puff swelling outward.
 * Over the whale's back the mist has to cover solid cells, so there it's drawn as spots tinted with
 * the back's colour; over open water it's bare glyphs.
 */
function drawSpout(w: Whale, pen: Pen) {
  const age = pen.t - w.spoutAt;
  if (age < 0 || age > SPOUT_LIFE) return;
  const a = age / SPOUT_LIFE;
  const L = w.span;
  const base = pen.fogFor(w.depth);
  // Billows out quickly, then slows; drifts back off the whale a little.
  const grow = 1 - Math.pow(1 - Math.min(1, a * 1.4), 2.2);
  const R = L * 0.2 * (0.15 + 0.85 * grow);
  const drift = L * 0.06 * a;
  const ox = w.spoutX - Math.cos(w.spoutDir) * drift;
  const oy = w.spoutY - Math.sin(w.spoutDir) * drift;
  const P = 64;
  const mistDot = pen.theme === "light" ? LIGHT_INKS.mist : MIST;
  for (let j = 0; j < P; j++) {
    const h1 = hash3(w.id, j, w.spouts);
    const h2 = hash3(w.id, j + 101, w.spouts);
    const h3 = hash3(w.id, j + 211, w.spouts);
    // Each puff starts a little later than the last and rides out to its own radius.
    const start = h3 * 0.2;
    if (a < start) continue;
    const ang = h1 * TAU + a * (h2 - 0.5) * 1.2;
    // Denser toward the middle.
    const rf = Math.pow(h2, 0.8);
    const r = R * rf * (0.65 + 0.35 * h3);
    const x = ox + Math.cos(ang) * r;
    const y = oy + Math.sin(ang) * r;
    // Thick in the middle and early on, thinning out as it spreads.
    const dense = clamp((1 - Math.pow(a, 1.3)) * (1.3 - 0.75 * rf), 0, 1);
    if (dense < 0.05) continue;
    const glyph = dense > 0.7 ? "@" : dense > 0.5 ? "%" : dense > 0.34 ? "*" : dense > 0.2 ? "o" : dense > 0.1 ? ":" : ".";
    if (overBack(w, x, y)) {
      const m = Math.min(1, dense * 1.1);
      for (let c = 0; c < 3; c++) {
        mistFill[c] = BACK_BLOCK[c] + (MIST[c] * 0.72 - BACK_BLOCK[c]) * m;
        mist[c] = mistFill[c] + (255 - mistFill[c]) * Math.min(1, 0.3 + dense * 1.4);
      }
      pen.spot(x, y, glyph, mist, mistFill, w.depth);
    } else {
      pen.dot(x, y, glyph, mistDot, w.depth, Math.min(0.97, base + (0.97 - base) * (1 - dense) * 0.9));
    }
  }
}
