/**
 * Red-crowned cranes, each flying its own way along the course.
 *
 * Like the butterflies, every crane holds the shared course (plus its own
 * small offset), keeps a little room from its neighbours, and always faces
 * where it's headed, so a nudge from a neighbour never turns it round. Each
 * one flaps at its own pace and breaks into glides on its own clock.
 *
 * Look, after the paintings: long neck (white at the base, black toward the
 * head) and pale bill ahead, long legs trailing behind, broad white wings
 * with six splayed fingers at the tips and a ragged black band of
 * secondaries, a white tail fan. The red crown is exactly one cell, drawn
 * last, so it never flickers out as the crane turns; bigger cranes get a
 * glossy black eye either side of it.
 *
 * On paper (the light theme) the white is the paper's own: bright white with
 * cool blue-grey shading along the outline of big cranes, true ink-black
 * secondaries, neck and head.
 *
 * The flap, by default: the wings open and close evenly, foreshortening toward
 * the body as they rise. With Folding flap on, after how cranes actually fly:
 * a slow, powerful downstroke and a quicker upstroke, with the hand folding at
 * the wrist. Seen from above, the
 * arm swings up and down (foreshortening a little), while on the upstroke the
 * hand sweeps back and in at the wrist and on the downstroke it reaches fully
 * out, tips a touch forward. Gliding, the wings hold flat with the fingers
 * spread. The body lifts a little on each downstroke.
 */
import { SHARED_TUNING, type Animal, type Creature } from "../flock";
import { INK_DARK, INK_SCALE, ink, type RGB } from "../ink";
import { clamp, frac, hash3, lerp, rand, TAU } from "../math";
import type { Pen, Pose } from "../renderer";
import { inEllipse } from "./shapes";

export interface Crane extends Creature {
  phase: number;
  /** This crane's own wingbeat pace, around 1. */
  pace: number;
  /** 0 flapping → 1 gliding. */
  glide: number;
  glideUntil: number;
}

const DEFAULTS = {
  ...SHARED_TUNING,
  detail: 1.7,
  density: 0.8,
  speed: 1.5,
  sway: 0,
  spread: 0,
  farthest: 0.35,
  farBias: 1.3,
  grip: 3,
  separation: 150,
  trail: 0,
  shimmer: 0.1,
  sparkle: 0.04,
  wingbeat: 1,
  glide: 1,
  foldFlap: false,
};

/** Where the wings join the body, the wrist, and the tip, as fractions of span from the middle. */
const ROOT = 0.045;
const WRIST = 0.25;
const TIP = 0.5;
const WHITE: RGB = [236, 238, 242];
const BLACK: RGB = [32, 32, 38];
/** Black, lifted just enough to read against the night: a true black neck vanishes and the head floats. */
const NECK: RGB = [78, 78, 92];
const CROWN: RGB = [226, 36, 36];
/** Glossy black eyes with a white glint. */
const EYE: RGB = [14, 12, 16];
const GLINT: RGB = [255, 252, 246];
const BILL: RGB = [196, 196, 150];
const LEGS: RGB = [60, 60, 66];

/**
 * On paper a white crane is the paper itself, drawn in ink: a bright white body and wings with a
 * cool grey-blue outline, true ink-black secondaries, neck and head, and a darker horn bill.
 */
const PAPER_WHITE: RGB = [250, 252, 255];
const PAPER_RIM: RGB = [170, 178, 204];
const PAPER_BLACK: RGB = [36, 36, 48];
const PAPER_NECK_BASE: RGB = [196, 202, 218];
const PAPER_BILL: RGB = [150, 140, 84];
const PAPER_LEGS: RGB = [74, 70, 70];

const at = { x: 0, y: 0 };

/** Where a point falls on a flat wing: s from root to tip, q from trailing to leading edge. */
const wing = { s: 0, q: 0, le: 0, te: 0 };
function onWing(u: number, vw: number) {
  if (vw < ROOT || vw > TIP) return false;
  const s = (vw - ROOT) / (TIP - ROOT);
  // Broad, the leading edge sweeping back toward the tip; the chord closes in over the primaries.
  const le = 0.12 + 0.03 * s - 0.09 * s * s;
  let te0 = (-0.075 + 0.03 * s) * 1.2;
  // A ragged trailing edge: the tips of the secondaries.
  if (s < 0.78) te0 += 0.012 * (0.5 + 0.5 * Math.cos(s * TAU * 9));
  const te = s > 0.72 ? lerp(te0, le - 0.015, Math.pow((s - 0.72) / 0.28, 1.4)) : te0;
  if (u > le || u < te) return false;
  const q = (u - te) / (le - te);
  // Six splayed primaries at the tip: gaps between the fingers.
  if (s > 0.78 && q < 0.92 && frac(q * 6) < 0.24) return false;
  wing.s = s;
  wing.q = q;
  wing.le = le;
  wing.te = te;
  return true;
}

/** The wing's pose this frame. */
const stroke = {
  /** Arm and hand foreshortening across the body (1 flat, smaller raised or lowered). */
  arm: 1,
  hand: 1,
  /** How far the hand sweeps back at the wrist, radians (negative reaches forward). */
  sweep: 0,
  /** Body lift (draws a touch bigger), 0–1. */
  lift: 0,
};

/** Slow downstroke (60% of the beat), quick upstroke with the hand folding back. */
const DOWN = 0.6;
const UP_ANGLE = 0.85;
const DOWN_ANGLE = -0.6;
/** The even flap: the whole wing foreshortens toward the body as it rises, from fully open down to a quarter. */
function evenStroke(c: Crane) {
  const beat = Math.pow(0.5 + 0.5 * Math.cos(c.phase), 0.8);
  const open = Math.max(0.12, 0.25 + 0.75 * (beat * (1 - c.glide) + c.glide));
  stroke.arm = open;
  stroke.hand = open;
  stroke.sweep = 0;
  stroke.lift = 0;
}

/** The folding flap. */
function foldingStroke(c: Crane) {
  const p = frac(c.phase / TAU);
  const ease = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * x);
  let elev: number;
  let sweep: number;
  let handRaise: number;
  if (p < DOWN) {
    const x = p / DOWN;
    elev = lerp(UP_ANGLE, DOWN_ANGLE, ease(x));
    sweep = -0.12 * Math.sin(Math.PI * x);
    handRaise = 0;
    stroke.lift = Math.sin(Math.PI * x);
  } else {
    const x = (p - DOWN) / (1 - DOWN);
    elev = lerp(DOWN_ANGLE, UP_ANGLE, ease(x));
    sweep = 1.05 * Math.sin(Math.PI * x);
    handRaise = 0.45 * Math.sin(Math.PI * x);
    stroke.lift = 0;
  }
  // Gliding: wings held flat (a touch raised), fingers spread.
  const g = c.glide;
  elev = lerp(elev, 0.1, g);
  stroke.sweep = lerp(sweep, 0, g);
  stroke.arm = Math.cos(elev);
  stroke.hand = Math.max(0.2, Math.cos(elev + Math.sign(elev || 1) * handRaise * (1 - g)));
  stroke.lift *= 1 - g;
}

/**
 * Unfold a point seen from above back onto the flat wing: the arm is
 * foreshortened across the body, the hand turned back about the wrist and
 * foreshortened too.
 */
const flat = { u: 0, v: 0 };
function unfold(u: number, av: number) {
  const wristV = ROOT + (WRIST - ROOT) * stroke.arm;
  // Turn back about the wrist (on the leading edge's line, near u = 0.03), then unfold the hand.
  const pu = 0.03;
  const du = u - pu;
  const dv = av - wristV;
  const cs = Math.cos(stroke.sweep);
  const sn = Math.sin(stroke.sweep);
  const dv0 = -du * sn + dv * cs;
  if (av <= wristV || dv0 < 0) {
    // The arm (or just inside the wrist after turning).
    flat.u = u;
    flat.v = ROOT + (av - ROOT) / stroke.arm;
  } else {
    flat.u = pu + du * cs + dv * sn;
    flat.v = WRIST + dv0 / stroke.hand;
  }
  return flat;
}

export const cranes: Animal<Crane> = {
  key: "cranes",
  label: "Crane",
  swatch: [214, 220, 238],
  defaults: DEFAULTS,
  controls: [
    ["Flight", [
      { key: "wingbeat", label: "Wingbeat", min: 0.3, max: 2.5, step: 0.05, hint: "How fast they flap." },
      { key: "glide", label: "Glide", min: 0, max: 4, step: 0.05, hint: "How often they stop flapping and glide." },
      { key: "foldFlap", label: "Folding flap", toggle: true, hint: "Off: the wings open and close evenly from the body. On: a slow downstroke and a quick upstroke that folds the wings back at the wrist." },
    ]],
  ],
  area: 55000,
  scale: 1.45,
  speed: 85,
  trail: { light: [124, 132, 160], dark: [200, 204, 226] },

  create: (c) => ({ ...c, phase: rand(0, TAU), pace: 0.8 + 0.4 * hash3(c.id, 5, 9), glide: 0, glideUntil: 0 }),

  update(c, flock, dt) {
    const k = flock.tuning as typeof DEFAULTS;
    const t = flock.time;
    const cruise = flock.cruise(c);
    const course = flock.heading + c.bias * k.spread;
    flock.begin();
    flock.steer(c, course, cruise, k.grip);
    flock.separate(c, k.separation, 0.45);
    flock.move(c, dt, cruise * 1.6);
    if (flock.passed(c)) flock.reenter(c);
    // Face the course, not the momentary velocity, so a nudge never turns it round.
    flock.face(c, dt, 2, course);

    // Its own rhythm: its own wingbeat pace, and glides on its own clock.
    if (c.glide < 0.5 && t > c.glideUntil && Math.random() < 0.25 * k.glide * dt) c.glideUntil = t + rand(1, 2.5);
    c.glide += ((t < c.glideUntil ? 1 : 0) - c.glide) * Math.min(1, dt * 3);
    c.phase += dt * TAU * 1.25 * k.wingbeat * c.pace * (1 - 0.92 * c.glide);
  },

  draw(c, pen, flock) {
    if (flock.tuning.foldFlap) foldingStroke(c);
    else evenStroke(c);
    const S = c.span * (1 + 0.025 * stroke.lift);
    const out = pen.ink;
    const pose = { x: c.x, y: c.y, heading: c.heading, span: S, depth: c.depth, id: c.id };
    // Never thinner than about a cell, so the neck and head don't flicker.
    const neckW = Math.max(0.018, (pen.cw * 0.45) / S);
    const headR = Math.max(0.032, (pen.cw * 0.6) / S);

    // Long legs trailing, bill ahead.
    const paper = pen.theme === "light";
    const legs = paper ? PAPER_LEGS : LEGS;
    for (const side of [-1, 1]) pen.lineBody(pose, -0.2, 0.014 * side, -0.62, 0.022 * side, legs);
    pen.lineBody(pose, 0.47, 0, 0.6, 0, paper ? PAPER_BILL : BILL);

    if (paper) drawOnPaper(pose, neckW, headR, pen);
    else pen.shape(pose, 0.66, (u, v) => {
      const av = Math.abs(v);
      // Head, then the long neck: white at the base, black toward the head.
      if (Math.hypot(u - 0.44, av) < headR) return ink(out, ...BLACK, INK_DARK);
      if (u > 0.12 && u < 0.43 && av < neckW) return u > 0.28 ? ink(out, ...NECK, INK_DARK) : ink(out, ...WHITE);
      // A white tail fan, widening behind.
      if (inEllipse(u, av, -0.19, 0, 0.08, 0.045 + 0.4 * Math.max(0, -0.12 - u) ** 1.2)) return ink(out, ...WHITE);
      if (inEllipse(u, av, 0, 0, 0.16, 0.055)) return ink(out, ...WHITE);
      // Wings: black secondaries, white elsewhere, a touch paler toward the leading edge.
      if (av <= ROOT) return false;
      const { u: fu, v: fv } = unfold(u, av);
      if (!onWing(fu, fv)) return false;
      if (wing.q < 0.42 && wing.s < 0.7) return ink(out, ...BLACK, INK_DARK);
      const k = 0.9 + 0.1 * wing.q;
      return ink(out, WHITE[0] * k, WHITE[1] * k, WHITE[2] * k, INK_SCALE);
    }, { light: 0.82 + 0.18 * stroke.arm });

    // The red crown: exactly one cell, so it's always there and never flickers.
    pen.toWorld(pose, 0.445, 0, at);
    pen.spot(at.x, at.y, "@", [255, 214, 200], CROWN, c.depth);

    // Eyes either side of the crown: one glossy black cell each with a white glint, never in the
    // crown's own cell. Only on cranes big enough for that to sit on the head; smaller ones go without.
    if (0.064 * S >= pen.cw * 1.2) {
      const eyeV = Math.max(0.032, pen.cw / S);
      for (const side of [-1, 1]) {
        pen.toWorld(pose, 0.44, eyeV * side, at);
        pen.spot(at.x, at.y, "●", GLINT, EYE, c.depth);
      }
    }
  },
};

/**
 * The light theme's crane: the same silhouette, but the white is bright paper-white with a grey-blue
 * ink outline round the body, tail and wings (the outline is what shows it on paper), and the blacks
 * are true ink.
 */
function drawOnPaper(pose: Pose, neckW: number, headR: number, pen: Pen) {
  const out = pen.ink;
  const S = pose.span;
  // About half a cell of outline, in body units (and in the wing's own unfolded units across the span).
  // Small cranes have no room for an outline: they go without, and their white reads by its cool tint.
  const rim = S > pen.cw * 16 ? clamp((pen.cw * 1.3) / S, 0.012, 0.04) : 0;
  const rimV = rim / Math.max(0.3, stroke.hand);
  pen.shape(pose, 0.66, (u, v) => {
    const av = Math.abs(v);
    if (Math.hypot(u - 0.44, av) < headR) return ink(out, ...PAPER_BLACK, INK_DARK);
    if (u > 0.12 && u < 0.43 && av < neckW) return u > 0.28 ? ink(out, ...PAPER_BLACK, INK_DARK) : ink(out, ...PAPER_NECK_BASE);
    const tailW = 0.045 + 0.4 * Math.max(0, -0.12 - u) ** 1.2;
    if (inEllipse(u, av, -0.19, 0, 0.08, tailW)) {
      return inEllipse(u, av, -0.19, 0, 0.08 - rim, tailW - rim) ? ink(out, ...PAPER_WHITE) : ink(out, ...PAPER_RIM);
    }
    if (inEllipse(u, av, 0, 0, 0.16, 0.055)) {
      return inEllipse(u, av, 0, 0, 0.16 - rim, 0.055 - rim) ? ink(out, ...PAPER_WHITE) : ink(out, ...PAPER_RIM);
    }
    if (av <= ROOT) return false;
    const { u: fu, v: fv } = unfold(u, av);
    if (!onWing(fu, fv)) return false;
    if (wing.q < 0.42 && wing.s < 0.7) return ink(out, ...PAPER_BLACK, INK_DARK);
    // The outline: the leading edge, the tip, and the trailing edge of the primaries.
    if (wing.le - fu < rim || fv > TIP - rimV || (wing.s >= 0.7 && fu - wing.te < rim)) return ink(out, ...PAPER_RIM);
    return ink(out, ...PAPER_WHITE);
  });
}
