/**
 * Garden snails, seen from above, crawling very slowly along the course.
 *
 * The crawl is a stretch-and-catch-up rhythm: the head end of the soft foot
 * pushes out ahead while the shell barely moves, then the shell and tail
 * glide up to catch it while the head holds its ground. The heading meanders
 * gently. Two long eye stalks (a dark eye dot on each tip) and two shorter
 * lower tentacles wave slowly at the front. Behind the foot they leave a
 * glistening, silvery slime trail that lingers a long time.
 *
 * A click makes the snails nearby pull back into their shells: body and
 * stalks shrink in over about 0.4s, stay hidden a few seconds, then ease back
 * out cautiously: the head peeks out, the stalks unroll, and only then does
 * the rest of the body follow and the crawl resume.
 *
 * The shell is a logarithmic spiral seen from its apex: whorls that widen as
 * they wind out to the aperture (where the outline steps in), each one
 * rounded and banded caramel, brown and cream with dark sutures between.
 *
 * On paper (light theme) the colours are deepened like watercolour, the
 * stalks are drawn in sepia, and the silvery slime becomes a blue-grey pencil
 * ribbon with blue glints, since white glints would vanish into the paper.
 */
import { SHARED_TUNING, type Animal, type Creature, type Flock } from "../flock";
import { INK_DARK, INK_SCALE, ink, type RGB } from "../ink";
import { angleDiff, clamp, frac, hash3, lerp, rand, smoothstep, TAU } from "../math";
import type { Pen, Pose } from "../renderer";
import { spotted } from "./shapes";

export interface Snail extends Creature {
  /** Crawl rhythm, in strides (the fraction is where it is in the current one). */
  stride: number;
  /** How far the head pushes out each stride, as a fraction of span. */
  stretch: number;
  /** 0 pulled into the shell → 1 fully out. */
  body: number;
  /** 0 stalks rolled in → 1 fully out. */
  stalk: number;
  /** Stays in its shell until then. */
  hideUntil: number;
  /** Slow meander off the course, radians. */
  wander: number;
  /** The slime ribbon behind it: a ring of (x, y, heading, time laid) per point. */
  slime: Float32Array;
  /** Next slot in the ring, and how many points are in it. */
  slimeAt: number;
  slimeCount: number;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  density: 1,
  sway: 0.05,
  spread: 0.25,
  size: 1,
  farthest: 0.4,
  farBias: 1.2,
  grip: 1,
  separation: 300,
  fog: 0.55,
  shimmer: 0,
  sparkle: 0.06,
  trail: 1,
  trailFade: 0.25,
  pace: 1,
  stalks: 1,
  hideTime: 1,
};

// Shell: caramel whorls with brown and cream bands, dark sutures.
const CARAMEL: RGB = [200, 150, 98];
const BROWN: RGB = [124, 78, 42];
const CREAM: RGB = [240, 218, 170];
const SUTURE: RGB = [70, 42, 22];
const APEX: RGB = [226, 196, 150];
// The soft body: a moist grey-tan, mottled, with darker lines toward the stalks.
const SKIN: RGB = [190, 170, 142];
const SKIN_DARK: RGB = [116, 98, 78];
const STALK: RGB = [196, 176, 150];
const EYE: RGB = [26, 18, 12];
/** The slime: silvery, with white glints. */
const SLIME: RGB = [176, 188, 206];
const GLINT: RGB = [244, 248, 255];

/** What each part is drawn with in one theme. */
interface SnailInks {
  caramel: RGB;
  brown: RGB;
  cream: RGB;
  suture: RGB;
  apex: RGB;
  skin: RGB;
  skinDark: RGB;
  stalk: RGB;
  eye: RGB;
  slime: RGB;
  glint: RGB;
}

const DARK_INKS: SnailInks = {
  caramel: CARAMEL, brown: BROWN, cream: CREAM, suture: SUTURE, apex: APEX,
  skin: SKIN, skinDark: SKIN_DARK, stalk: STALK, eye: EYE, slime: SLIME, glint: GLINT,
};

/**
 * On paper: a richer, warmer shell (burnt caramel, deep umber bands, sutures nearly black) so it
 * reads like watercolour, a darker, browner body and stalks drawn in sepia ink, and a slime ribbon
 * in blue-grey pencil whose glints are a cool blue sheen instead of white (white is the paper).
 */
const LIGHT_INKS: SnailInks = {
  caramel: [196, 132, 70], brown: [112, 60, 26], cream: [236, 204, 140], suture: [56, 30, 14], apex: [212, 168, 108],
  skin: [170, 142, 108], skinDark: [92, 70, 48], stalk: [112, 88, 64], eye: [16, 10, 6],
  slime: [92, 110, 150], glint: [40, 104, 196],
};

/** Points in each snail's slime ribbon, and how far apart they're laid, px. */
const SLIME_POINTS = 220;
const SLIME_STEP = 5;

/** Shell size: the outermost whorl's radius, as a fraction of span. */
const SHELL_R = 0.25;
/** How much each whorl widens per turn. */
const GROWTH = 3.2;
const LN_GROWTH = Math.log(GROWTH);
/** Which way (body angle) the aperture faces: forward and a little to the right. */
const APERTURE = 0.5;
/** Stride rhythm at Crawl pace 1, strides per second. */
const STRIDE_HZ = 0.33;
/** Clicks reach this far, px. */
const TAP_RADIUS = 240;

const at = { x: 0, y: 0 };
const bt = { x: 0, y: 0 };

/** How far through the stride the head is stretched: out over the first half, back over the second. */
const extension = (p: number) => (p < 0.5 ? smoothstep(0, 0.5, p) : 1 - smoothstep(0.5, 1, p));

export const snails: Animal<Snail> = {
  key: "snails",
  label: "Snail",
  swatch: [200, 158, 112],
  defaults: DEFAULTS,
  hide: ["shimmer"],
  controls: [
    ["Crawling", [
      { key: "pace", label: "Crawl pace", min: 0.3, max: 3, step: 0.05, hint: "How quickly each stretch-and-catch-up stride repeats. Quicker means shorter strides." },
      { key: "stalks", label: "Stalk length", min: 0.3, max: 2, step: 0.05, hint: "How long the eye stalks and feelers reach." },
      { key: "hideTime", label: "Hide time", min: 0.2, max: 4, step: 0.05, hint: "How long they stay tucked in their shells after you click near them." },
    ]],
  ],
  area: 150000,
  scale: 1.25,
  speed: 9,
  trail: { light: [112, 126, 156], dark: [200, 212, 230] },

  create: (c) => ({
    ...c,
    stride: rand(0, 1),
    stretch: 0.08,
    body: 1,
    stalk: 1,
    hideUntil: 0,
    wander: 0,
    slime: new Float32Array(SLIME_POINTS * 4),
    slimeAt: 0,
    slimeCount: 0,
  }),

  enter(s, flock) {
    s.body = 1;
    s.stalk = 1;
    s.hideUntil = 0;
    s.wander = rand(-0.2, 0.2);
    s.heading = flock.course + s.bias * (flock.tuning.spread as number);
    s.slimeCount = 0;
  },

  /** The pointer is taken through flock.lure() in update, so skip the generic pull. */
  nudge() {},
  update(s, flock, dt) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = flock.time;

    // Hiding: everything shrinks back in quickly. Coming out: head first, then the stalks, then the rest.
    if (t < s.hideUntil) {
      s.body = Math.max(0, s.body - dt * 2.5);
      s.stalk = Math.max(0, s.stalk - dt * 3.2);
    } else {
      const cap = s.stalk > 0.85 ? 1 : 0.3;
      if (s.body < cap) s.body = Math.min(cap, s.body + dt * (cap === 1 ? 0.7 : 0.5));
      if (s.body > 0.2) s.stalk = Math.min(1, s.stalk + dt * 0.8);
    }
    const moving = smoothstep(0.8, 1, s.body);

    // A slow, gentle meander, and a lazy turn toward it (steering clear of snails at the same depth).
    s.wander += -s.wander * 0.12 * dt + rand(-1, 1) * Math.sqrt(dt) * 0.25;
    s.wander = clamp(s.wander, -0.7, 0.7);
    let want = flock.lure(s, flock.heading + s.bias * k.spread + s.wander);
    const acc = flock.begin();
    flock.separate(s, k.separation, 0.5);
    if (acc.x || acc.y) {
      const push = 1.5 / Math.max(50, k.separation);
      want = Math.atan2(Math.sin(want) + acc.y * push, Math.cos(want) + acc.x * push);
    }
    const turn = 0.25 * k.grip * moving * dt;
    s.heading += clamp(angleDiff(s.heading, want), -turn, turn);

    // The crawl: the shell creeps while the head pushes out, then glides to catch up with it.
    const cruise = flock.cruise(s);
    const rate = STRIDE_HZ * k.pace * Math.sqrt(k.speed) * (0.9 + 0.2 * s.roll);
    s.stride += dt * rate * moving;
    // Stretch so the head end holds its ground while the shell catches up.
    s.stretch = Math.min(0.16, (0.53 * cruise) / rate / Math.max(1, s.span));
    const speed = cruise * moving * (1 - 0.6 * Math.cos(TAU * frac(s.stride)));
    s.vx = Math.cos(s.heading) * speed;
    s.vy = Math.sin(s.heading) * speed;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    if (moving > 0.5) laySlime(s, t);
    if (flock.passed(s, s.span * 0.8)) flock.reenter(s);
  },

  /** A click: snails nearby pull into their shells, the nearer the longer they stay in. */
  tap(x, y, flock) {
    const k = flock.tuning as typeof DEFAULTS;
    for (const s of flock.creatures) {
      const d = Math.hypot(s.x - x, s.y - y);
      if (d > TAP_RADIUS) continue;
      const strength = 1 - d / TAP_RADIUS;
      s.hideUntil = Math.max(s.hideUntil, flock.time + 0.4 + k.hideTime * rand(2.5, 4) * (0.6 + 0.4 * strength));
    }
  },

  drawAll(flock, pen) {
    // Slime first, so the snails crawl over it.
    for (const s of flock.creatures) drawSlime(s, pen, flock);
    for (const s of flock.creatures) drawSnail(s, pen, flock);
  },
};

/** Lay a point of slime under the tail each time it has crept a few px on. */
function laySlime(s: Snail, t: number) {
  const tail = 0.5 * s.span;
  const x = s.x - Math.cos(s.heading) * tail;
  const y = s.y - Math.sin(s.heading) * tail;
  const m = s.slime;
  if (s.slimeCount > 0) {
    const last = ((s.slimeAt + SLIME_POINTS - 1) % SLIME_POINTS) * 4;
    if (Math.hypot(x - m[last], y - m[last + 1]) < SLIME_STEP) return;
  }
  const i = s.slimeAt * 4;
  m[i] = x;
  m[i + 1] = y;
  m[i + 2] = s.heading;
  m[i + 3] = t;
  s.slimeAt = (s.slimeAt + 1) % SLIME_POINTS;
  s.slimeCount = Math.min(SLIME_POINTS, s.slimeCount + 1);
}

/** A glistening ribbon as wide as the foot, dimming as it dries, with glints that come and go. */
function drawSlime(s: Snail, pen: Pen, flock: Flock<Snail>) {
  const k = flock.tuning as typeof DEFAULTS;
  const t = pen.t;
  const life = 10 / Math.max(0.05, k.trailFade);
  const m = s.slime;
  const half = 0.06 * s.span;
  const base = pen.fogFor(s.depth);
  const { slime, glint: sheen } = pen.theme === "light" ? LIGHT_INKS : DARK_INKS;
  for (let n = 0; n < s.slimeCount; n++) {
    const i = ((s.slimeAt + SLIME_POINTS - 1 - n) % SLIME_POINTS) * 4;
    const age = (t - m[i + 3]) / life;
    if (age >= 1) break;
    const nx = -Math.sin(m[i + 2]) * half;
    const ny = Math.cos(m[i + 2]) * half;
    for (let side = -1; side <= 1; side++) {
      const x = m[i] + nx * side;
      const y = m[i + 1] + ny * side;
      // A glint now and then, each on its own clock.
      const glint = hash3(Math.floor(x / 4), Math.floor(y / 4), Math.floor(t * 1.5 + n * 0.37)) < 0.05 * (1 - age);
      const fog = Math.min(0.95, base * 0.6 + 0.12 + 0.75 * age + (side === 0 ? 0 : 0.1));
      if (glint) pen.dot(x, y, "'", sheen, s.depth, Math.min(0.9, fog - 0.3));
      else pen.dot(x, y, side === 0 ? ":" : ".", slime, s.depth, fog);
    }
  }
}

function drawSnail(s: Snail, pen: Pen, flock: Flock<Snail>) {
  const k = flock.tuning as typeof DEFAULTS;
  const S = s.span;
  const t = pen.t;
  const out = pen.ink;
  const pose: Pose = { x: s.x, y: s.y, heading: s.heading, span: S, depth: s.depth, id: s.id };
  const ext = extension(frac(s.stride));
  const body = s.body;

  // The foot: head end pushed out by the stride, tail tapering behind; both pull in under the shell to hide.
  const headU = lerp(0.06, 0.36 + s.stretch * ext, body);
  const tailU = lerp(-0.06, -0.58 - 0.02 * ext, body);
  const W = 0.085 * (0.8 + 0.2 * body) * (1 - 0.12 * ext);
  // The shell lags a touch as the head reaches.
  const shellU = -0.04 - 0.015 * ext;
  // The apex sits back and to the left of the shell's middle, so the whorls centre on it.
  const apexU = shellU - 0.2 * SHELL_R;
  const apexV = 0.09 * SHELL_R;
  const { caramel, brown, cream, suture, apex, skin, skinDark, stalk, eye } = pen.theme === "light" ? LIGHT_INKS : DARK_INKS;

  pen.shape(pose, 0.66, (u, v) => {
    // Shell, in polar coordinates around the apex, with angle measured from the aperture.
    const x = (u - apexU) / SHELL_R;
    const y = (v - apexV) / SHELL_R;
    const r = Math.hypot(x, y);
    if (r < 1) {
      let th = Math.atan2(y, x) - APERTURE - Math.PI;
      th -= TAU * Math.round(th / TAU);
      // Distance out along the spiral in whorls: 0 at the outer edge, -1 a whorl in, ...
      const w = Math.log(Math.max(r, 1e-4)) / LN_GROWTH - th / TAU - 0.5;
      if (w < 0) {
        if (r < 0.12) return ink(out, ...apex, INK_SCALE, "o");
        const f = frac(w);
        if (f < 0.1 || f > 0.94) return ink(out, ...suture, INK_DARK, "@");
        if (f > 0.5 && f < 0.64) return ink(out, ...cream, INK_SCALE, "~");
        // Each whorl is rounded: brighter across its crown, a brown band toward its inner edge.
        const g = 0.75 + 0.35 * Math.sin(Math.PI * f);
        if (f > 0.2 && f < 0.3) return ink(out, brown[0] * g, brown[1] * g, brown[2] * g, INK_SCALE, "=");
        return ink(out, caramel[0] * g, caramel[1] * g, caramel[2] * g, INK_SCALE, g > 1 ? ".:" : ":;");
      }
    }

    // The soft foot and head.
    if (u < tailU || u > headU) return false;
    // A tail tapering to a point over its last fifth of a span (less while it's pulled in).
    let hw = W * Math.pow(Math.min(1, (u - tailU) / (0.04 + 0.18 * body)), 0.8);
    const front = headU - W;
    if (u > front) hw = Math.min(hw, W * Math.sqrt(Math.max(0, 1 - ((u - front) / W) ** 2)));
    const av = Math.abs(v);
    if (av > hw) return false;
    // Two dark lines running back from the stalks along the head.
    if (u > headU - 0.13 && u < headU - 0.03 && Math.abs(av - 0.032) < 0.008) return ink(out, ...skinDark, INK_DARK);
    if (spotted(u, v, 0.034, 0.008, s.id)) return ink(out, ...skinDark, INK_SCALE);
    const g = 0.82 + 0.28 * (1 - av / Math.max(hw, 1e-3));
    return ink(out, skin[0] * g, skin[1] * g, skin[2] * g, INK_SCALE);
  });

  // Feelers: two short lower tentacles and two long eye stalks, waving slowly, rolled in when hiding.
  const reach = s.stalk * k.stalks;
  if (reach > 0.02) {
    for (const side of [-1, 1]) {
      const wave = Math.sin(t * 0.8 + s.id * 1.3 + side * 1.1);
      // Lower tentacles: short, low, splayed out.
      const la = side * (0.75 + 0.15 * wave);
      pen.toWorld(pose, headU - 0.01, 0.03 * side, at);
      pen.toWorld(pose, headU - 0.01 + Math.cos(la) * 0.06 * reach, 0.03 * side + Math.sin(la) * 0.06 * reach, bt);
      pen.line(at.x, at.y, bt.x, bt.y, stalk, s.depth);
      // Eye stalks: long, reaching forward and out, with an eye on each tip.
      const ea = side * (0.36 + 0.14 * wave);
      const L = 0.16 * reach;
      const bu = headU - 0.035;
      const bv = 0.035 * side;
      const tu = bu + Math.cos(ea) * L;
      // Kept about a cell apart so small snails still get two eyes.
      const tv = side * Math.max(Math.abs(bv + Math.sin(ea) * L), (pen.cw * 0.6) / S);
      pen.toWorld(pose, bu, bv, at);
      pen.toWorld(pose, tu, tv, bt);
      pen.line(at.x, at.y, bt.x, bt.y, stalk, s.depth);
      if (s.stalk > 0.5) pen.spot(bt.x, bt.y, "•", eye, stalk, s.depth);
    }
  }

  // A faint sheen in the trail under the tail as it crawls (the ribbon itself is drawSlime's).
  const moving = smoothstep(0.8, 1, body);
  if (moving > 0) {
    for (const v of [-0.04, 0, 0.04]) {
      pen.toWorld(pose, tailU + 0.05, v, at);
      pen.shed(at.x, at.y, 0.015 * moving * (0.4 + 0.6 * s.depth));
    }
  }
}
