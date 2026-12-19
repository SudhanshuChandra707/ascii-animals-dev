/**
 * Auto quality: watches the smoothed frame rate and, when it stays low, trades detail (bigger
 * cells) and then population for speed; when there is headroom again it gives them back, in the
 * opposite order. Pure logic, no DOM: the engine feeds it a sample per frame and applies the
 * result (a cap on the detail knob, a multiplier on density).
 *
 * It never fights the user: a manual change to detail or density pins that knob (its cut is
 * dropped and it isn't touched again) until auto quality is switched off and on.
 */

export interface QualityOptions {
  /** Below this fps for lowFor seconds: cut. */
  low: number;
  lowFor: number;
  /** At or above this fps, with frames costing under budgetMs, for highFor seconds: restore. */
  high: number;
  highFor: number;
  /** Work per frame (ms) below which a restore is safe. */
  budgetMs: number;
  /** Detail is never cut below this. */
  floor: number;
  detailStep: number;
  /** Density is never cut below this multiplier. */
  minDensity: number;
  densityStep: number;
  /** After a change, wait this long (s) for the frame rate to settle before judging again. */
  settle: number;
  /** Longest wait before a restore after cuts and restores keep undoing each other, s. */
  maxHighFor: number;
}

export const QUALITY_DEFAULTS: QualityOptions = {
  low: 45,
  lowFor: 2,
  high: 56,
  highFor: 3,
  budgetMs: 12,
  floor: 0.7,
  detailStep: 0.1,
  minDensity: 0.5,
  densityStep: 0.1,
  settle: 1,
  maxHighFor: 48,
};

export class QualityGovernor {
  readonly options: QualityOptions;
  /** The thresholds as given, before setTarget() scaled them to a capped frame rate. */
  private readonly base: QualityOptions;
  /** Cap on the detail knob (Infinity: no cap). */
  detailCap = Infinity;
  /** Multiplier on density (1: as tuned). */
  density = 1;
  private on = false;
  private lowSince = -1;
  private highSince = -1;
  private holdUntil = -Infinity;
  private highFor: number;
  private lastWasRaise = false;
  private pinned = { detail: false, density: false };

  constructor(options: Partial<QualityOptions> = {}) {
    this.options = { ...QUALITY_DEFAULTS, ...options };
    this.base = { ...this.options };
    this.highFor = this.options.highFor;
  }

  /**
   * The frame rate the page is aiming for (e.g. 30 when it's capped to save battery; 0 or
   * Infinity: as fast as the display allows). The slow and headroom thresholds scale down with it,
   * so a deliberate 30 fps isn't taken for a slow machine.
   */
  setTarget(fps: number) {
    const o = this.options;
    const capped = fps > 0 && fps < Infinity;
    o.low = capped ? Math.min(this.base.low, fps * 0.75) : this.base.low;
    o.high = capped ? Math.min(this.base.high, fps * 0.93) : this.base.high;
    o.budgetMs = capped ? Math.max(this.base.budgetMs, (1000 / fps) * 0.7) : this.base.budgetMs;
    this.reset();
  }

  get enabled() {
    return this.on;
  }

  /** Switching off gives back everything it cut; switching on starts fresh, nothing pinned. */
  setEnabled(on: boolean) {
    this.on = on;
    this.detailCap = Infinity;
    this.density = 1;
    this.pinned = { detail: false, density: false };
    this.reset();
  }

  /** The user changed this knob: drop any cut to it and leave it alone from now on. */
  manual(knob: "detail" | "density") {
    if (!this.on) return;
    this.pinned[knob] = true;
    if (knob === "detail") this.detailCap = Infinity;
    else this.density = 1;
    this.reset();
  }

  /** Start judging afresh (e.g. after a pause, when the frame rate says nothing about the load). */
  reset() {
    this.lowSince = -1;
    this.highSince = -1;
    this.holdUntil = -Infinity;
  }

  /**
   * One sample: time (s), smoothed fps, smoothed work per frame (ms) and the detail knob's value.
   * Returns true when the cap or the density changed.
   */
  update(time: number, fps: number, frameMs: number, detail: number) {
    if (!this.on) return false;
    if (this.holdUntil === -Infinity) this.holdUntil = time + this.options.settle;
    if (time < this.holdUntil) return false;
    const o = this.options;
    if (fps < o.low) {
      this.highSince = -1;
      if (this.lowSince < 0) this.lowSince = time;
      if (time - this.lowSince >= o.lowFor && this.lower(detail)) {
        // Cut straight after a restore: the restore was too eager, so wait longer next time.
        if (this.lastWasRaise) this.highFor = Math.min(o.maxHighFor, this.highFor * 2);
        this.lastWasRaise = false;
        return this.changed(time);
      }
    } else if (fps >= o.high && frameMs < o.budgetMs) {
      this.lowSince = -1;
      if (this.highSince < 0) this.highSince = time;
      if (time - this.highSince >= this.highFor && this.raise(detail)) {
        this.lastWasRaise = true;
        return this.changed(time);
      }
    } else {
      this.lowSince = -1;
      this.highSince = -1;
    }
    return false;
  }

  private changed(time: number) {
    this.lowSince = -1;
    this.highSince = -1;
    this.holdUntil = time + this.options.settle;
    return true;
  }

  /** Detail first (down to the floor), then density. */
  private lower(detail: number) {
    const o = this.options;
    const current = Math.min(detail, this.detailCap);
    if (!this.pinned.detail && current > o.floor + 1e-9) {
      this.detailCap = Math.max(o.floor, round(current - o.detailStep));
      return true;
    }
    if (!this.pinned.density && this.density > o.minDensity + 1e-9) {
      this.density = Math.max(o.minDensity, round(this.density - o.densityStep));
      return true;
    }
    return false;
  }

  /** Density first, then detail, back up to what the user chose. */
  private raise(detail: number) {
    const o = this.options;
    if (this.density < 1) {
      this.density = Math.min(1, round(this.density + o.densityStep));
      return true;
    }
    if (this.detailCap < Infinity) {
      const next = round(this.detailCap + o.detailStep);
      this.detailCap = next >= detail - 1e-9 ? Infinity : next;
      return true;
    }
    return false;
  }
}

/** Keep the steps on round numbers (0.1 + 0.2 drift). */
const round = (v: number) => Math.round(v * 1000) / 1000;

/**
 * Which way of drawing glyphs is faster on this device, from frame times measured with each:
 * the atlas only when its median is clearly (10%) under the text's, since text is the reference
 * look. Too few samples of either: text.
 */
export function pickGlyphMode(text: readonly number[], atlas: readonly number[]): "text" | "atlas" {
  if (text.length < 10 || atlas.length < 10) return "text";
  return median(atlas) < median(text) * 0.9 ? "atlas" : "text";
}

function median(values: readonly number[]) {
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
