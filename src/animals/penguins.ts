/**
 * King penguins, waddling along the course in loose lines.
 *
 * Seen from above, like the frogs and crabs. Each penguin looks for another
 * a little ahead of it along the course (at about the same depth, and not
 * already followed) and tags along behind it with a gap, easing off when it
 * gets close and hurrying when it falls behind, so they string out into
 * loose single-file columns; whoever has no one ahead just leads.
 *
 * Walking is a waddle: short steps, each one a little surge forward, with the
 * whole body rocking side to side (the heading swings and the body sways over
 * the planted foot), flippers held out a touch and swinging, and the orange
 * feet stepping out from under the tail in turn. Every step leaves a
 * footprint in the trail. Now and then one flops onto its belly and
 * toboggans: stretched out flat, flippers pushing, gliding fast and smooth
 * and leaving a long slide streak, then it slows, stands back up and waddles
 * on. A click startles the ones nearby into a little hop away from it, and
 * the nearer ones then drop onto their bellies and slide off fast.
 *
 * Look: black back and head, white belly showing along the flanks (blushing
 * yellow toward the neck), a tangerine patch on each side of the head that
 * runs down the neck, a long orange beak with a dark tip, black flippers,
 * orange feet. Each eye is exactly one cell, so the pair always matches.
 * On paper (light theme) the white belly is a cool snow-shadow grey, so it
 * still reads as white beside the black back, and the orange parts are flat,
 * saturated colour instead of lit from within.
 */
import { SHARED_TUNING, type Animal, type Creature, type Flock } from "../flock";
import { INK_DARK, INK_LIT, INK_SCALE, ink, type RGB } from "../ink";
import { clamp, lerp, rand, TAU } from "../math";
import { inEllipse, seg, toSegment } from "./shapes";

export interface Penguin extends Creature {
  /** Step phase, radians: every π is one step, alternating feet. */
  step: number;
  /** Which step (floor(step / π)) last left a footprint. */
  lastStep: number;
  /** A footprint for the draw to leave: -1 none, 0 left foot, 1 right foot. */
  printDue: number;
  /** Who it walks behind, and who walks behind it. */
  leader: Penguin | null;
  follower: Penguin | null;
  /** When to look for someone to follow again. */
  lookAt: number;
  /** On its belly (or going down), and until when. */
  sliding: boolean;
  slideUntil: number;
  slideDir: number;
  /** How much faster than a normal slide: startled ones shoot off. */
  slideBoost: number;
  /** 0 standing → 1 flat on its belly. */
  slide: number;
  /** Flipper push phase while sliding. */
  push: number;
  /** Startled hop progress 0 → 1 (1 when not hopping). */
  hop: number;
  fleeDir: number;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  detail: 1.6,
  fog: 0.35,
  density: 1,
  speed: 1,
  sway: 0.03,
  spread: 0.12,
  size: 1.15,
  farthest: 0.4,
  farBias: 1.2,
  grip: 2.5,
  separation: 300,
  trail: 1.4,
  trailFade: 0.3,
  sparkle: 0.04,
  waddle: 1,
  stepRate: 1,
  slides: 1,
  scare: 1,
};

const BACK: RGB = [50, 54, 70];
const HEAD: RGB = [36, 38, 50];
const BELLY: RGB = [234, 238, 246];
const BLUSH: RGB = [255, 206, 120];
const PATCH: RGB = [255, 140, 40];
const BEAK: RGB = [255, 124, 44];
const BEAK_TIP: RGB = [46, 34, 34];
const FLIPPER: RGB = [46, 50, 66];
const FLIPPER_EDGE: RGB = [150, 158, 178];
const FEET: RGB = [240, 118, 52];
const EYE: RGB = [246, 246, 250];

/** What each part is drawn with in one theme. */
interface PenguinInks {
  belly: RGB;
  blush: RGB;
  patch: RGB;
  beak: RGB;
  feet: RGB;
  flipperEdge: RGB;
  /** How the orange parts are drawn: lit from within in the dark, flat colour on paper. */
  warm: number;
  /** Glyphs on the black back and head (null: the dark ink's own dense ones). */
  coat: string | null;
}

const DARK_INKS: PenguinInks = {
  belly: BELLY, blush: BLUSH, patch: PATCH, beak: BEAK, feet: FEET, flipperEdge: FLIPPER_EDGE, warm: INK_LIT, coat: null,
};

/**
 * On paper: a white belly would be the paper itself, so it's a cool snow-shadow grey that still
 * reads as white beside the black back, blushing a deeper yolk yellow; the tangerine patches, beak
 * and feet are flat, saturated blocks of colour (lit ink turns muddy on paper); the black coat has
 * sparse glyphs so it reads as solid ink rather than grey hatching; the flippers' pale edge is a
 * shade darker so it doesn't vanish.
 */
const LIGHT_INKS: PenguinInks = {
  belly: [204, 210, 224], blush: [246, 192, 84], patch: [242, 124, 24], beak: [236, 112, 32], feet: [226, 100, 40],
  flipperEdge: [128, 136, 160], warm: INK_SCALE, coat: ".:'",
};
const STEPS_HZ = 2.4;
const HOP_DUR = 0.34;

const at = { x: 0, y: 0 };
const pose = { x: 0, y: 0, heading: 0, span: 1, depth: 1, id: 0 };
const mix = (a: RGB, b: RGB, f: number): RGB => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];

/** Body half-width at u: an oval from the tail to the shoulders. */
function halfWidth(u: number) {
  const x = (u + 0.04) / 0.23;
  return x <= -1 || x >= 1 ? 0 : 0.155 * Math.sqrt(1 - x * x);
}

/** Look for someone a little ahead along the course, at about the same depth, to walk behind. */
function pickLeader(p: Penguin, flock: Flock<Penguin>) {
  const cos = Math.cos(flock.course);
  const sin = Math.sin(flock.course);
  let best: Penguin | null = null;
  let bestD = p.span * 6;
  for (const o of flock.creatures) {
    if (o === p || o.sliding || o.hop < 1 || Math.abs(o.depth - p.depth) > 0.2) continue;
    const taken = o.follower && o.follower !== p && !o.follower.gone && o.follower.leader === o;
    if (taken) continue;
    const dx = o.x - p.x;
    const dy = o.y - p.y;
    const along = dx * cos + dy * sin;
    if (along < p.span * 0.4) continue;
    const d = along + 2 * Math.abs(dy * cos - dx * sin);
    if (d < bestD) {
      bestD = d;
      best = o;
    }
  }
  p.leader = best;
  if (best) best.follower = p;
}

function startSlide(p: Penguin, dir: number, until: number, boost: number) {
  p.sliding = true;
  p.slideDir = dir;
  p.slideUntil = until;
  p.slideBoost = boost;
  p.leader = null;
}

export const penguins: Animal<Penguin> = {
  key: "penguins",
  label: "Penguin",
  swatch: [255, 140, 40],
  defaults: DEFAULTS,
  hide: ["shimmer"],
  controls: [
    ["Waddling", [
      { key: "waddle", label: "Waddle", min: 0, max: 2.5, step: 0.05, hint: "How much they rock side to side as they walk." },
      { key: "stepRate", label: "Step rate", min: 0.3, max: 3, step: 0.05, hint: "How quickly their little feet step." },
      { key: "slides", label: "Belly slides", min: 0, max: 5, step: 0.05, hint: "How often one flops onto its belly and toboggans along. 0 means they always walk." },
      { key: "scare", label: "Scare", min: 0, max: 3, step: 0.05, hint: "How hard they hop and slide away when you click near them." },
    ]],
  ],
  area: 52000,
  scale: 0.8,
  speed: 40,
  trail: { light: [100, 116, 150], dark: [176, 198, 236] },

  create: (c) => ({
    ...c, step: rand(0, TAU), lastStep: 0, printDue: -1, leader: null, follower: null, lookAt: 0,
    sliding: false, slideUntil: 0, slideDir: 0, slideBoost: 1, slide: 0, push: 0, hop: 1, fleeDir: 0,
  }),

  enter(p, flock) {
    p.leader = null;
    p.follower = null;
    p.lookAt = flock.time + rand(0, 0.5);
    p.sliding = false;
    p.slide = 0;
    p.hop = 1;
    p.printDue = -1;
    p.heading = flock.course;
    // Coming in from off screen: usually fall in behind the last one to come in, so columns form.
    const { width: W, height: H } = flock;
    if ((p.x < 0 || p.x > W || p.y < 0 || p.y > H) && Math.random() < 0.7) {
      const cos = Math.cos(flock.course);
      const sin = Math.sin(flock.course);
      let best: Penguin | null = null;
      let bestAlong = Infinity;
      for (const o of flock.creatures) {
        if (o === p || o.gone || o.sliding || Math.abs(o.depth - p.depth) > 0.2) continue;
        const along = (o.x - p.x) * cos + (o.y - p.y) * sin;
        if (along > 0 && along < bestAlong && !(o.follower && !o.follower.gone && o.follower.leader === o)) {
          bestAlong = along;
          best = o;
        }
      }
      if (best && bestAlong < Math.min(W, H) * 0.5) {
        const gap = 1.25 * Math.max(p.span, best.span) * rand(0.9, 1.2);
        p.x = best.x - cos * gap + rand(-0.1, 0.1) * p.span;
        p.y = best.y - sin * gap + rand(-0.1, 0.1) * p.span;
        p.leader = best;
        best.follower = p;
      }
    }
  },

  update(p, flock, dt) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = flock.time;
    const cruise = flock.cruise(p);
    const course = flock.heading + p.bias * k.spread;
    const fleeing = t < p.startledUntil;

    if (p.hop < 1) {
      p.hop = Math.min(1, p.hop + dt / HOP_DUR);
      if (p.hop >= 1) flock.events.push({ x: p.x, y: p.y, radius: 1, amount: 0.5 * p.depth * k.trail });
    }

    // Now and then, flop down for a toboggan.
    if (!p.sliding && p.slide < 0.05 && p.hop >= 1 && !fleeing && Math.random() < 0.035 * k.slides * dt) {
      startSlide(p, course + rand(-0.12, 0.12), t + rand(1.5, 3), 1);
    }
    if (p.sliding && t >= p.slideUntil) p.sliding = false;
    const down = p.sliding && p.hop >= 1;
    p.slide += ((down ? 1 : 0) - p.slide) * Math.min(1, dt * (down ? 7 : 3.5));

    // Walk behind someone, if there's anyone to walk behind.
    const leader = p.leader;
    if (leader && (leader.gone || leader.sliding || leader.hop < 1)) p.leader = null;
    if (!p.sliding && t >= p.lookAt) {
      pickLeader(p, flock);
      p.lookAt = t + rand(0.8, 1.6);
    }

    let dir = course;
    let speed = cruise;
    let grip = k.grip * 2;
    if (p.slide > 0.05 || p.sliding) {
      // Tobogganing: smooth and fast once flat, slowing toward the end; standing back up, barely moving.
      if (p.sliding) {
        const ease = clamp((p.slideUntil - t) / 0.8, 0, 1);
        dir = p.slideDir;
        speed = p.slide < 0.6 ? cruise * 1.2 : cruise * 2.4 * p.slideBoost * (0.35 + 0.65 * ease);
        grip = 2.5;
      } else {
        speed = cruise * 0.3 * (1 - p.slide);
        grip = 4;
      }
    } else if (p.hop < 1) {
      // The startled hop: a quick little jump away.
      dir = p.fleeDir;
      speed = cruise * 3.2 * k.scare;
      grip = 12;
    } else {
      if (p.leader) {
        const o = p.leader;
        const cos = Math.cos(flock.course);
        const sin = Math.sin(flock.course);
        const dx = o.x - p.x;
        const dy = o.y - p.y;
        const along = dx * cos + dy * sin;
        const cross = dy * cos - dx * sin;
        const gap = 1.25 * Math.max(p.span, o.span);
        if (along < 0) p.leader = null;
        else {
          speed = cruise * clamp(0.55 + 0.45 * (along / gap), 0.25, 1.4);
          dir = course + clamp(cross / (gap * 2), -0.45, 0.45);
        }
      }
      // Each step is a little surge forward.
      speed *= 0.6 + 0.8 * Math.sin(p.step) ** 2;
    }

    flock.begin();
    flock.steer(p, dir, speed, grip);
    flock.separate(p, p.slide < 0.5 ? k.separation : k.separation * 0.4);
    const sp = flock.move(p, dt, fleeing || p.sliding ? Math.max(cruise * 2, speed * 1.2) : cruise * 1.8);
    if (flock.passed(p)) flock.reenter(p);
    if (sp > 2) flock.face(p, dt, p.sliding ? 6 : p.hop < 1 ? 10 : 3.5);

    if (p.slide < 0.1 && p.hop >= 1) {
      // Short steps; cadence follows how fast it's actually going.
      p.step += dt * Math.PI * STEPS_HZ * k.stepRate * clamp(sp / (cruise || 1), 0.35, 1.6);
      const n = Math.floor(p.step / Math.PI);
      if (n !== p.lastStep) {
        p.lastStep = n;
        p.printDue = n & 1;
      }
    } else {
      p.push += dt * TAU * 1.1;
    }
  },

  startle(p, dx, dy, strength, flock) {
    const k = flock.tuning as typeof DEFAULTS;
    if (k.scare <= 0) return;
    const t = flock.time;
    p.fleeDir = Math.atan2(dy, dx) + rand(-0.4, 0.4);
    p.leader = null;
    if (!p.sliding) p.hop = 0;
    // The nearer ones (and any already sliding) drop onto their bellies and shoot off.
    if (p.sliding || Math.random() < 0.25 + 0.6 * strength) {
      startSlide(p, p.fleeDir, t + (p.sliding ? 0 : HOP_DUR) + rand(1, 1.6) * (0.7 + strength), 1.2 + 0.8 * strength * k.scare);
      p.startledUntil = p.slideUntil;
    } else {
      p.startledUntil = t + HOP_DUR + 0.2;
    }
    const kick = flock.cruise(p) * (2 + 2 * strength) * k.scare;
    p.vx = Math.cos(p.fleeDir) * kick;
    p.vy = Math.sin(p.fleeDir) * kick;
  },

  draw(p, pen, flock) {
    const k = flock.tuning as typeof DEFAULTS;
    const s = p.slide;
    const stand = 1 - s;
    const lift = p.hop < 1 ? Math.sin(Math.PI * p.hop) : 0;
    const S = p.span * (1 + 0.22 * lift);
    const out = pen.ink;
    // Waddle: the heading rocks and the body sways over the planted foot.
    const rock = stand * Math.sin(p.step) * 0.2 * k.waddle;
    const sway = stand * Math.cos(p.step) * 0.035 * k.waddle * S;
    const h = p.heading + rock;
    pose.x = p.x - Math.sin(p.heading) * sway;
    pose.y = p.y + Math.cos(p.heading) * sway;
    pose.heading = h;
    pose.span = S;
    pose.depth = p.depth;
    pose.id = p.id;
    // Flat on its belly: stretched out long and a little narrower.
    const stretch = 1 + 0.25 * s;
    const narrow = 1 - 0.1 * s;

    // Flippers: held out a little and swinging with the steps; sliding, out wide and pushing.
    const pushing = Math.max(0, Math.sin(p.push));
    const flip = (side: number) =>
      lerp(0.42 + 0.18 * Math.sin(p.step + side * 1.2) * k.waddle, 1.05 + 0.45 * pushing, s);
    const fr = flip(1);
    const fl = flip(-1);
    // Feet: stepping out from under the tail in turn; sliding, together and trailing behind.
    const footU = (side: number) => lerp(-0.27 + 0.055 * Math.sin(p.step + (side > 0 ? 0 : Math.PI)), -0.36, s);
    const fuR = footU(1);
    const fuL = footU(-1);
    const footV = lerp(0.07, 0.035, s);
    const cw = pen.cw;
    const edgeW = clamp((0.45 * cw) / S, 0.02, 0.06);
    const C = pen.theme === "light" ? LIGHT_INKS : DARK_INKS;
    const { belly, blush, patch, beak, feet, flipperEdge, warm, coat } = C;

    pen.shape(pose, 0.48 * stretch, (u0, v0) => {
      const u = u0 / stretch;
      const v = v0 / narrow;
      const av = Math.abs(v);
      // Beak: long and tapering, the tip dark.
      if (u > 0.22 && u < 0.37 && av < 0.03 * (1 - (u - 0.22) / 0.15) + 0.006) {
        return u > 0.32 ? ink(out, ...BEAK_TIP, INK_DARK) : ink(out, ...beak, warm);
      }
      // Head, with a tangerine patch on each side.
      if (inEllipse(u, v, 0.15, 0, 0.095, 0.092)) {
        if (inEllipse(u, av, 0.12, 0.068, 0.055, 0.032)) return ink(out, ...patch, warm);
        return ink(out, ...HEAD, INK_DARK, coat);
      }
      const hw = halfWidth(u);
      if (av <= hw) {
        // The patch runs on down the side of the neck.
        if (toSegment(u, av, 0.11, 0.08, 0.04, 0.12) < 0.022) return ink(out, ...patch, warm);
        // White belly along the flanks, blushing yellow up toward the neck.
        if (av > hw - edgeW - 0.02 && u < 0.15 && u > -0.25) {
          const c = mix(belly, blush, clamp((u - 0.0) / 0.13, 0, 1));
          return ink(out, ...c, INK_SCALE);
        }
        const g = 0.9 + 0.25 * (1 - av / hw);
        return ink(out, BACK[0] * g, BACK[1] * g, BACK[2] * g, INK_DARK, coat);
      }
      // Tail: a short black wedge.
      if (u < -0.24 && u > -0.33 && av < 0.035 * (u + 0.33) / 0.09 + 0.008) return ink(out, ...HEAD, INK_DARK, coat);
      // Flippers: black, with a pale trailing edge.
      const a = v >= 0 ? fr : fl;
      const tu = 0.05 - Math.cos(a) * 0.22;
      const tv = 0.13 + Math.sin(a) * 0.22;
      const d = toSegment(u, av, 0.05, 0.13, tu, tv);
      if (d < 0.034 * (1 - 0.55 * seg.t)) {
        return seg.t > 0.3 && d > 0.034 * (1 - 0.55 * seg.t) - edgeW * 0.6
          ? ink(out, ...flipperEdge, INK_SCALE)
          : ink(out, ...FLIPPER, INK_DARK, coat);
      }
      // Orange feet.
      if (inEllipse(u, av, v >= 0 ? fuR : fuL, footV, 0.05, 0.032)) return ink(out, ...feet, warm);
      return false;
    }, { light: 1 + 0.12 * lift });

    // Eyes: exactly one cell each, a pale glint on the black head.
    const eyeV = Math.min(0.085, Math.max(0.05, (cw * 0.55) / S)) * narrow;
    for (const side of [-1, 1]) {
      pen.toWorld(pose, 0.19 * stretch, eyeV * side, at);
      pen.spot(at.x, at.y, "•", EYE, HEAD, p.depth);
    }

    // Footprints, one per step; a slide streak (and flipper pushes) while tobogganing.
    if (p.printDue >= 0) {
      const side = p.printDue ? 1 : -1;
      pen.toWorld(pose, (side > 0 ? fuR : fuL) * stretch, footV * side * narrow, at);
      pen.shed(at.x, at.y, 0.6 * p.depth);
      p.printDue = -1;
    }
    if (s > 0.6) {
      pen.toWorld(pose, -0.3 * stretch, 0, at);
      pen.shed(at.x, at.y, 0.14 * p.depth * s);
      if (pushing > 0.85) {
        for (const side of [-1, 1]) {
          const a = side > 0 ? fr : fl;
          pen.toWorld(pose, (0.05 - Math.cos(a) * 0.22) * stretch, (0.13 + Math.sin(a) * 0.22) * side * narrow, at);
          pen.shed(at.x, at.y, 0.06 * p.depth);
        }
      }
    }
  },
};
