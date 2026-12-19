/**
 * Touch and hold: the gesture that opens the phone app's menu. Pure (times are passed in), so it's
 * tested without a screen; phone.ts feeds it pointer events and animation frames.
 *
 * Down starts it; it completes once held for `ms` without moving more than `slop` px; moving
 * further, lifting or cancelling before then drops it. progress() runs 0 → 1 for a ring to show.
 */
export type HoldState = "idle" | "holding" | "done";

export class Hold {
  state: HoldState = "idle";
  private x = 0;
  private y = 0;
  private since = 0;

  constructor(readonly ms = 2000, readonly slop = 24) {}

  down(x: number, y: number, t: number) {
    this.state = "holding";
    this.x = x;
    this.y = y;
    this.since = t;
  }

  /** A move while holding: too far and it's dropped. */
  move(x: number, y: number) {
    if (this.state === "holding" && Math.hypot(x - this.x, y - this.y) > this.slop) this.state = "idle";
  }

  /** Lifted or cancelled: dropped unless it already completed. */
  up() {
    if (this.state === "holding") this.state = "idle";
  }

  /** Check the clock: completes once held long enough. Returns true on the call that completes it. */
  tick(t: number) {
    if (this.state !== "holding" || t - this.since < this.ms) return false;
    this.state = "done";
    return true;
  }

  /** 0 → 1 while holding (for the ring), 1 once done, 0 otherwise. */
  progress(t: number) {
    if (this.state === "done") return 1;
    if (this.state !== "holding") return 0;
    return Math.min(1, Math.max(0, (t - this.since) / this.ms));
  }

  /** Back to idle after the gesture has done its job. */
  reset() {
    this.state = "idle";
  }
}
