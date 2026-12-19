/**
 * Bats hawking insects at dusk, fluttering along the course.
 *
 * Flight is erratic on purpose: every fraction of a second a bat jinks onto a
 * new heading (a random offset around its course, so on average it still
 * goes the right way) and snaps round to it with a hard grip, so the path is
 * a string of sudden zigzags rather than a smooth curve. Now and then it
 * swoops: an S-shaped dive off to one side and back, faster, drawn a touch
 * smaller at the bottom of the dip (farther away, seen from above). Wingbeats
 * are fast and each downstroke shoves it forward a little.
 *
 * A click scatters them: bats near it jink away in random directions, fast,
 * with frantic wingbeats and quicker jinks, then calm down and fall back
 * onto the course.
 *
 * Look, from above: membranous wings stretched between finger bones. Each
 * wing is a fan of triangles from the wrist out to the finger tips, with a
 * scalloped trailing edge between them; the arm and finger bones are paler
 * lines across the dark membrane, drawn in the glyph that matches their
 * angle on screen. The leading edge and the scalloped trailing edge are lit
 * coral so the dark wings read on black. Wings foreshorten across the body
 * as they beat (and the banked-down wing more), and fold at the wrist on the
 * upstroke. A furry body with a tail membrane between the legs, a round head
 * and two small coral ears. On paper (the light theme) they're ink-dark
 * silhouettes with the coral edges painted in a deep rose instead of lit.
 */
import { SHARED_TUNING, type Animal, type Creature } from "../flock";
import { INK_BODY, INK_DARK, INK_LIT, INK_SCALE, ink, type RGB } from "../ink";
import { angleDiff, clamp, lerp, rand, TAU } from "../math";
import { lineGlyph } from "../renderer";
import { inEllipse, toSegment } from "./shapes";

export interface Bat extends Creature {
  /** Wingbeat phase. */
  phase: number;
  /** How flat the wings look from above: ~0.55 at the top or bottom of the stroke → 1 level. */
  open: number;
  /** 0 spread → 1 folded at the wrist (on the upstroke). */
  fold: number;
  /** Current jink: heading offset from where it means to go, radians. */
  jink: number;
  /** When the next jink comes. */
  jinkAt: number;
  /** Swoop progress 0 → 1, or 1 when not swooping. */
  swoop: number;
  swoopDur: number;
  /** Which side the swoop curls toward, ±1. */
  swoopSide: number;
  /** Size multiplier: dips below 1 at the bottom of a swoop. */
  dip: number;
  /** Smoothed turn rate, rad/s, for banking. */
  bank: number;
  /** Scattering from a click: which way, how fast at first, and when it began. */
  fleeDir: number;
  fleeSpeed: number;
  fleeFrom: number;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  detail: 1.6,
  fog: 0.6,
  density: 1,
  speed: 1,
  sway: 0.05,
  spread: 0.12,
  size: 1.05,
  farthest: 0.3,
  farBias: 1.4,
  separation: 320,
  trail: 0.7,
  trailFade: 1.1,
  sparkle: 0.03,
  jinking: 1,
  flapRate: 1,
  swoop: 1,
  scatter: 1,
};

const CORAL: RGB = [255, 112, 128];
const MEMBRANE: RGB = [74, 30, 48];
const BONE: RGB = [150, 92, 104];
const FUR: RGB = [118, 70, 66];
const HEAD: RGB = [100, 58, 56];

/**
 * On paper a bat is a dark silhouette, the way night animals are drawn in ink: plum-black
 * membrane, a dark brown body, and the coral edges painted as a deep rose wash (paper can't glow,
 * so they're plain pigment instead of lit), with mauve bones between.
 */
const DARK = { coral: CORAL, rim: INK_LIT, membrane: MEMBRANE, bone: BONE, fur: FUR, head: HEAD };
const PAPER = {
  coral: [208, 74, 96] as RGB,
  rim: INK_SCALE,
  membrane: [50, 26, 40] as RGB,
  bone: [170, 118, 132] as RGB,
  fur: [88, 54, 48] as RGB,
  head: [66, 40, 38] as RGB,
};
const FLAP_HZ = 4.6;

// Right wing joints (v > 0), spread and folded: shoulder, wrist, the three finger tips, the foot.
type P = [number, number];
const SHOULDER: P = [0.04, 0.035];
const FOOT: P = [-0.15, 0.06];
const WRIST_OPEN: P = [0.11, 0.23];
const WRIST_FOLD: P = [0.05, 0.2];
/** Finger tips: the leading one (the wingtip), then two spreading back. */
const TIPS_OPEN: P[] = [[0.03, 0.52], [-0.13, 0.42], [-0.19, 0.25]];
const TIPS_FOLD: P[] = [[-0.08, 0.36], [-0.17, 0.3], [-0.21, 0.2]];
/** How deep the scallops between finger tips bite in, as a share of the way to the wrist. */
const SCALLOP = 0.36;

/**
 * One triangle of the wing fan, from the wrist W to the edge A → B, set up for barycentric tests:
 * P − W = a (A − W) + b (B − W). The outer edge A → B is where a + b = 1.
 */
interface Tri {
  wu: number; wv: number;
  e1u: number; e1v: number;
  e2u: number; e2v: number;
  inv: number;
  /** Distance from W to the line A → B, to turn a + b into a distance from the edge. */
  h: number;
  scallop: boolean;
}

const newTri = (): Tri => ({ wu: 0, wv: 0, e1u: 0, e1v: 0, e2u: 0, e2v: 0, inv: 0, h: 0, scallop: false });

function setTri(t: Tri, w: P, a: P, b: P, scallop: boolean) {
  t.wu = w[0];
  t.wv = w[1];
  t.e1u = a[0] - w[0];
  t.e1v = a[1] - w[1];
  t.e2u = b[0] - w[0];
  t.e2v = b[1] - w[1];
  const det = t.e1u * t.e2v - t.e1v * t.e2u;
  t.inv = det ? 1 / det : 0;
  const eu = b[0] - a[0];
  const ev = b[1] - a[1];
  t.h = Math.abs(t.e1u * ev - t.e1v * eu) / (Math.hypot(eu, ev) || 1);
  t.scallop = scallop;
}

/** Scratch: the wing joints and fan for the bat being drawn (the same for both sides, mirrored). */
const wrist: P = [0, 0];
const tips: P[] = [[0, 0], [0, 0], [0, 0]];
const fan: Tri[] = [newTri(), newTri(), newTri(), newTri()];
/** Line glyph for each bone (forearm, three fingers, leg) on each side: [side 0 = left, 1 = right][bone]. */
const boneGlyphs: string[][] = [["-", "-", "-", "-", "-"], ["-", "-", "-", "-", "-"]];

/** Distance from (u, v) to the wing's outer edge if inside the membrane, else -1. */
function inMembrane(u: number, v: number) {
  for (const t of fan) {
    const pu = u - t.wu;
    const pv = v - t.wv;
    const a = (pu * t.e2v - pv * t.e2u) * t.inv;
    const b = (t.e1u * pv - t.e1v * pu) * t.inv;
    if (a < 0 || b < 0) continue;
    const s = a + b;
    const lim = t.scallop && s > 0 ? 1 - SCALLOP * Math.sin((Math.PI * b) / s) : 1;
    if (s > lim) continue;
    // Only the scalloped edges are outer edges; the inner one runs along the body.
    return t.scallop ? (lim - s) * t.h : 1;
  }
  return -1;
}

const at = { x: 0, y: 0 };
const pose = { x: 0, y: 0, heading: 0, span: 1, depth: 1, id: 0 };

export const bats: Animal<Bat> = {
  key: "bats",
  label: "Bat",
  swatch: [255, 112, 128],
  defaults: DEFAULTS,
  hide: ["shimmer", "grip"],
  controls: [
    ["Flight", [
      { key: "jinking", label: "Jinking", min: 0, max: 3, step: 0.05, hint: "How sharply and how often they dart onto a new heading, like chasing insects. 0 flies straight." },
      { key: "flapRate", label: "Flap rate", min: 0.2, max: 3, step: 0.05, hint: "How fast their wings beat." },
      { key: "swoop", label: "Swoop", min: 0, max: 3, step: 0.05, hint: "How often they swoop off to one side in a quick dip and come back." },
      { key: "scatter", label: "Scatter", min: 0, max: 3, step: 0.05, hint: "How fast and far they scatter when you click near them." },
    ]],
  ],
  area: 72000,
  scale: 1.3,
  speed: 105,
  trail: { light: [196, 80, 102], dark: [255, 120, 140] },

  create: (c) => ({
    ...c, phase: rand(0, TAU), open: 1, fold: 0, jink: 0, jinkAt: 0, swoop: 1, swoopDur: 0.6, swoopSide: 1,
    dip: 1, bank: 0, fleeDir: 0, fleeSpeed: 0, fleeFrom: 0,
  }),

  enter(b) {
    b.jink = 0;
    b.jinkAt = 0;
    b.swoop = 1;
    b.dip = 1;
    b.bank = 0;
  },

  update(b, flock, dt) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = flock.time;
    const cruise = flock.cruise(b);
    const course = flock.heading + b.bias * k.spread;
    const fleeing = t < b.startledUntil;

    // Jinks: a new heading every fraction of a second. Scattering, quicker and wilder, around the escape.
    if (t >= b.jinkAt) {
      if (fleeing) {
        b.jink = rand(-0.9, 0.9);
        b.jinkAt = t + rand(0.06, 0.15);
      } else {
        const j = k.jinking;
        b.jink = rand(-1, 1) * Math.min(1.4, 0.75 * j);
        b.jinkAt = t + rand(0.12, 0.42) / Math.max(0.35, Math.sqrt(j));
      }
    }

    // Swoops: an S off to one side and back, faster, dipping away (smaller) at the bottom.
    if (b.swoop >= 1 && !fleeing && Math.random() < 0.3 * k.swoop * dt) {
      b.swoop = 0;
      b.swoopDur = rand(0.55, 0.9);
      b.swoopSide = Math.random() < 0.5 ? -1 : 1;
    }
    let swoopOff = 0;
    let surge = 0;
    if (b.swoop < 1) {
      b.swoop = Math.min(1, b.swoop + dt / b.swoopDur);
      const arc = Math.sin(Math.PI * b.swoop);
      swoopOff = b.swoopSide * 1.0 * Math.sin(TAU * b.swoop);
      surge = arc;
      b.dip = 1 - 0.16 * arc;
    } else {
      b.dip += (1 - b.dip) * Math.min(1, dt * 6);
    }

    let dir: number;
    let speed: number;
    if (fleeing) {
      const calm = (t - b.fleeFrom) / (b.startledUntil - b.fleeFrom);
      dir = b.fleeDir + b.jink;
      speed = Math.max(cruise, b.fleeSpeed * (1 - calm * calm));
    } else {
      dir = course + b.jink + swoopOff;
      speed = cruise * (1 + 0.5 * surge);
    }

    const acc = flock.begin();
    flock.steer(b, dir, speed, fleeing ? 10 : 8);
    // Every downstroke shoves it forward a little.
    const down = Math.max(0, Math.sin(b.phase));
    acc.x += Math.cos(b.heading) * down * cruise * 1.2;
    acc.y += Math.sin(b.heading) * down * cruise * 1.2;
    flock.separate(b);
    const sp = flock.move(b, dt, fleeing ? Math.max(cruise * 2.5, b.fleeSpeed) : cruise * 2.2);
    if (flock.passed(b)) flock.reenter(b);

    const before = b.heading;
    if (sp > 8) flock.face(b, dt, 16);
    b.bank += (angleDiff(before, b.heading) / Math.max(dt, 1e-4) - b.bank) * Math.min(1, dt * 8);

    // Fast wingbeats, frantic when scattering. Elevation is cos(phase): sin > 0 is the downstroke.
    b.phase += dt * TAU * FLAP_HZ * k.flapRate * (fleeing ? 1.5 : 1) * (0.9 + 0.2 * b.roll);
    b.open = Math.cos(1.0 * Math.cos(b.phase));
    b.fold = 0.75 * Math.max(0, -Math.sin(b.phase));
  },

  startle(b, dx, dy, strength, flock) {
    const k = flock.tuning as typeof DEFAULTS;
    if (k.scatter <= 0) return;
    // Away from the click, but each one picks its own random way out.
    b.fleeDir = Math.atan2(dy, dx) + rand(-1.3, 1.3);
    b.fleeSpeed = flock.cruise(b) * (2 + 2.5 * strength) * k.scatter;
    b.fleeFrom = flock.time;
    b.startledUntil = flock.time + (0.6 + 0.8 * strength) * Math.sqrt(k.scatter);
    b.vx = Math.cos(b.fleeDir) * b.fleeSpeed;
    b.vy = Math.sin(b.fleeDir) * b.fleeSpeed;
    b.jinkAt = 0;
    b.swoop = 1;
  },

  draw(b, pen) {
    const S = b.span * b.dip;
    const out = pen.ink;
    const pal = pen.theme === "light" ? PAPER : DARK;
    pose.x = b.x;
    pose.y = b.y;
    pose.heading = b.heading;
    pose.span = S;
    pose.depth = b.depth;
    pose.id = b.id;

    // Joints for this frame: the wrist folds and the finger tips sweep back on the upstroke.
    const f = b.fold;
    wrist[0] = lerp(WRIST_OPEN[0], WRIST_FOLD[0], f);
    wrist[1] = lerp(WRIST_OPEN[1], WRIST_FOLD[1], f);
    for (let i = 0; i < 3; i++) {
      tips[i][0] = lerp(TIPS_OPEN[i][0], TIPS_FOLD[i][0], f);
      tips[i][1] = lerp(TIPS_OPEN[i][1], TIPS_FOLD[i][1], f);
    }
    setTri(fan[0], wrist, tips[0], tips[1], true);
    setTri(fan[1], wrist, tips[1], tips[2], true);
    setTri(fan[2], wrist, tips[2], FOOT, true);
    setTri(fan[3], wrist, FOOT, SHOULDER, false);

    // Banking: the wing on the inside of a turn dips and foreshortens more.
    const tilt = clamp(b.bank * 0.06, -0.35, 0.35);
    const openR = Math.max(0.2, b.open * (1 + tilt));
    const openL = Math.max(0.2, b.open * (1 - tilt));

    // Bone glyphs, by each bone's angle on screen (foreshortening included).
    const cw = pen.cw;
    const bones = S > cw * 9;
    if (bones) {
      for (let s = 0; s < 2; s++) {
        const side = s ? 1 : -1;
        const open = s ? openR : openL;
        const g = boneGlyphs[s];
        const ang = (fu: number, fv: number, tu: number, tv: number) =>
          lineGlyph(b.heading + Math.atan2((tv - fv) * open * side, tu - fu));
        g[0] = ang(SHOULDER[0], SHOULDER[1], wrist[0], wrist[1]);
        for (let i = 0; i < 3; i++) g[i + 1] = ang(wrist[0], wrist[1], tips[i][0], tips[i][1]);
        g[4] = ang(-0.09, 0.03, FOOT[0], FOOT[1]);
      }
    }
    const boneW = clamp((0.26 * cw) / S, 0.006, 0.025);
    const rimW = clamp((0.55 * cw) / S, 0.012, 0.05);
    const minBody = (cw * 0.45) / S;

    pen.shape(pose, 0.56, (u, v) => {
      const av = Math.abs(v);
      const s = v < 0 ? 0 : 1;
      // Head and ears.
      if (inEllipse(u, v, 0.105, 0, 0.038, Math.max(0.034, minBody))) return ink(out, ...pal.head, INK_BODY);
      if (u > 0.12 && u < 0.175 && Math.abs(av - 0.026) < 0.016 * (1 - (u - 0.12) / 0.055) + 0.004) {
        return ink(out, ...pal.coral, pal.rim, "^");
      }
      // Furry body.
      if (inEllipse(u, v, -0.02, 0, 0.095, Math.max(0.042, minBody))) return ink(out, ...pal.fur, INK_BODY);
      // Tail membrane between the legs, its trailing edge curving in to the tail tip.
      if (u < -0.08 && u > -0.25) {
        const w = u > -0.15 ? 0.06 : 0.06 * Math.pow((u + 0.25) / 0.1, 1.4);
        if (av <= w) {
          if (bones && toSegment(u, av, -0.09, 0.03, FOOT[0], FOOT[1]) < boneW) return ink(out, ...pal.bone, INK_SCALE, boneGlyphs[s][4]);
          if (w - av < rimW || u < -0.25 + rimW) return ink(out, ...pal.coral, pal.rim);
          return ink(out, ...pal.membrane, INK_DARK, ".:");
        }
      }
      // Wings: unfold the foreshortening, then test the fan.
      const vw = av / (s ? openR : openL);
      // Leading edge: the forearm and the wingtip finger, lit coral (straddling the edge, so full width).
      if (toSegment(u, vw, SHOULDER[0], SHOULDER[1], wrist[0], wrist[1]) < rimW * 0.8) {
        return ink(out, ...pal.coral, pal.rim, bones ? boneGlyphs[s][0] : null);
      }
      if (toSegment(u, vw, wrist[0], wrist[1], tips[0][0], tips[0][1]) < rimW * 0.7) {
        return ink(out, ...pal.coral, pal.rim, bones ? boneGlyphs[s][1] : null);
      }
      const edge = inMembrane(u, vw);
      if (edge < 0) return false;
      if (edge < rimW) return ink(out, ...pal.coral, pal.rim);
      if (bones) {
        if (toSegment(u, vw, wrist[0], wrist[1], tips[1][0], tips[1][1]) < boneW) return ink(out, ...pal.bone, INK_SCALE, boneGlyphs[s][2]);
        if (toSegment(u, vw, wrist[0], wrist[1], tips[2][0], tips[2][1]) < boneW) return ink(out, ...pal.bone, INK_SCALE, boneGlyphs[s][3]);
      }
      return ink(out, ...pal.membrane, INK_DARK, ".:");
    }, { light: 0.8 + 0.2 * b.open });

    // A faint wake off the wingtips on each downstroke.
    const stroke = Math.max(0, Math.sin(b.phase));
    if (stroke > 0.2) {
      for (const side of [-1, 1]) {
        pen.toWorld(pose, tips[0][0], tips[0][1] * (side > 0 ? openR : openL) * side, at);
        pen.shed(at.x, at.y, 0.05 * stroke * b.depth);
      }
    }
  },
};
