import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ANIMAL_KEYS } from "../src/animals";
import {
  clampVolume,
  glide,
  jitter,
  measure,
  mixScale,
  perceptualGain,
  SOUND_ANIMALS,
  soundKeys,
  Soundscape,
  toDbfs,
  type VisibilitySource,
} from "../src/sound";

// ---------------------------------------------------------------------------
// A small fake of the Web Audio API: enough to record the graph, every
// automation call and every abrupt `.value =` write.

type ParamEvent = { kind: string; value?: number; time: number };

class FakeParam {
  events: ParamEvent[] = [];
  /** Abrupt `.value =` writes. */
  writes = 0;
  private v: number;

  constructor(value = 0) {
    this.v = value;
  }
  get value() {
    return this.v;
  }
  set value(v: number) {
    this.writes++;
    this.v = v;
  }
  setValueAtTime(value: number, time: number) {
    this.events.push({ kind: "set", value, time });
    this.v = value;
    return this;
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.events.push({ kind: "linear", value, time });
    this.v = value;
    return this;
  }
  exponentialRampToValueAtTime(value: number, time: number) {
    this.events.push({ kind: "exp", value, time });
    this.v = value;
    return this;
  }
  setTargetAtTime(value: number, time: number) {
    this.events.push({ kind: "target", value, time });
    this.v = value;
    return this;
  }
  cancelScheduledValues(time: number) {
    this.events.push({ kind: "cancel", time });
    return this;
  }
  /** The value the last ramp heads to. */
  get target() {
    const ramps = this.events.filter((e) => e.kind === "linear" || e.kind === "target");
    return ramps.length ? ramps[ramps.length - 1].value : undefined;
  }
}

let nextId = 0;

class FakeNode {
  readonly id = nextId++;
  outputs = new Set<FakeNode | FakeParam>();
  disconnected = false;
  started?: number;
  stopped?: number;
  onended: (() => void) | null = null;
  type = "";
  buffer: unknown = null;
  loop = false;
  fftSize = 2048;
  gain = new FakeParam(1);
  frequency = new FakeParam(440);
  Q = new FakeParam(1);
  pan = new FakeParam(0);
  delayTime = new FakeParam(0);
  threshold = new FakeParam(-24);
  knee = new FakeParam(30);
  ratio = new FakeParam(12);
  attack = new FakeParam(0.003);
  release = new FakeParam(0.25);

  constructor(
    readonly kind: string,
    private ctx: FakeContext,
  ) {}

  connect<T extends FakeNode | FakeParam>(dest: T): T {
    this.outputs.add(dest);
    this.disconnected = false;
    return dest;
  }
  disconnect() {
    this.outputs.clear();
    this.disconnected = true;
  }
  start(when = 0) {
    if (this.started !== undefined) throw new Error("started twice");
    this.started = when;
  }
  stop(when = this.ctx.currentTime) {
    if (this.started === undefined) throw new Error("stopped before start");
    this.stopped = when;
  }
  getFloatTimeDomainData(out: Float32Array) {
    out.fill(0);
  }
  /** Every AudioParam on this node. */
  params() {
    return [this.gain, this.frequency, this.Q, this.pan, this.delayTime, this.threshold, this.knee, this.ratio, this.attack, this.release];
  }
}

class FakeContext {
  currentTime = 0;
  sampleRate = 4000;
  state: "running" | "suspended" | "closed" = "running";
  nodes: FakeNode[] = [];
  destination = new FakeNode("destination", this);
  calls = { resume: 0, suspend: 0, close: 0 };

  private make(kind: string) {
    const n = new FakeNode(kind, this);
    this.nodes.push(n);
    return n;
  }
  createGain() {
    return this.make("gain");
  }
  createBiquadFilter() {
    return this.make("filter");
  }
  createOscillator() {
    return this.make("osc");
  }
  createBufferSource() {
    return this.make("buffer");
  }
  createStereoPanner() {
    return this.make("panner");
  }
  createDelay() {
    return this.make("delay");
  }
  createDynamicsCompressor() {
    return this.make("compressor");
  }
  createAnalyser() {
    return this.make("analyser");
  }
  createBuffer(_channels: number, length: number, sampleRate: number) {
    const data = new Float32Array(length);
    return { length, sampleRate, getChannelData: () => data };
  }
  resume() {
    this.calls.resume++;
    this.state = "running";
    return Promise.resolve();
  }
  suspend() {
    this.calls.suspend++;
    this.state = "suspended";
    return Promise.resolve();
  }
  close() {
    this.calls.close++;
    this.state = "closed";
    return Promise.resolve();
  }

  /** Moves audio time on and fires onended for sources that have stopped. */
  advance(seconds: number) {
    this.currentTime += seconds;
    for (const n of this.nodes) {
      if (n.stopped !== undefined && n.stopped <= this.currentTime && n.onended) {
        const done = n.onended;
        n.onended = null;
        done();
      }
    }
  }

  of(kind: string) {
    return this.nodes.filter((n) => n.kind === kind);
  }
  allParams() {
    return this.nodes.flatMap((n) => n.params());
  }
}

class FakeDocument extends EventTarget {
  hidden = false;
  setHidden(hidden: boolean) {
    this.hidden = hidden;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

// ---------------------------------------------------------------------------

let ctx: FakeContext;
let doc: FakeDocument;
let made: number;

/** A soundscape on the fake context, with the factory call counted. */
function scape(opts: { volume?: number; animals?: string[] } = {}) {
  return new Soundscape({
    ...opts,
    visibility: doc as unknown as VisibilitySource,
    context: () => {
      made++;
      return ctx as unknown as BaseAudioContext;
    },
  });
}

/** Runs timers and audio time forward together, in 50 ms steps. */
function tick(ms: number) {
  for (let t = 0; t < ms; t += 50) {
    ctx.advance(0.05);
    vi.advanceTimersByTime(50);
  }
}

/** The master gain: the gain node wired straight into the limiter. */
const masterOf = () => ctx.of("gain").find((g) => [...g.outputs].some((o) => o instanceof FakeNode && o.kind === "compressor"))!;
/** The layer faders: gains wired straight into the master. */
const layersOf = () => {
  const master = masterOf();
  return ctx.of("gain").filter((g) => g.outputs.has(master));
};

beforeEach(() => {
  vi.useFakeTimers();
  ctx = new FakeContext();
  doc = new FakeDocument();
  made = 0;
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("pure helpers", () => {
  it("clamps volume and maps it on a perceptual curve", () => {
    expect(clampVolume(0.5)).toBe(0.5);
    expect(clampVolume(2)).toBe(1);
    expect(clampVolume(-1)).toBe(0);
    expect(clampVolume(NaN)).toBe(0);
    expect(perceptualGain(1)).toBe(1);
    expect(perceptualGain(0.5)).toBeCloseTo(0.25);
    expect(perceptualGain(5)).toBe(1);
  });

  it("scales layers in a mix so the total stays about the same", () => {
    expect(mixScale(0)).toBe(1);
    expect(mixScale(1)).toBe(1);
    expect(mixScale(4)).toBeCloseTo(0.5);
    // n uncorrelated layers at 1/sqrt(n) sum to unit power.
    for (const n of [2, 3, 6]) expect(n * mixScale(n) ** 2).toBeCloseTo(1);
  });

  it("jitters within the range", () => {
    expect(jitter(2, 4, () => 0)).toBe(2);
    expect(jitter(2, 4, () => 0.5)).toBe(3);
    for (let i = 0; i < 200; i++) {
      const d = jitter(0.5, 1.5);
      expect(d).toBeGreaterThanOrEqual(0.5);
      expect(d).toBeLessThanOrEqual(1.5);
    }
  });

  it("measures RMS and peak, and converts to dBFS", () => {
    expect(measure([])).toEqual({ rms: 0, peak: 0 });
    const square = measure([0.5, -0.5, 0.5, -0.5]);
    expect(square.rms).toBeCloseTo(0.5);
    expect(square.peak).toBe(0.5);
    expect(measure([0, -0.9, 0.1]).peak).toBe(0.9);
    expect(toDbfs(1)).toBe(0);
    expect(toDbfs(0.1)).toBeCloseTo(-20);
    expect(toDbfs(0)).toBe(-Infinity);
  });

  it("keeps known, distinct animal keys in order", () => {
    expect(soundKeys(["koi", "unicorns", "frogs", "koi"])).toEqual(["koi", "frogs"]);
    expect(soundKeys([])).toEqual([]);
  });

  it("glides from the current value without a step", () => {
    const p = new FakeParam(0.3);
    glide(p as unknown as AudioParam, 1, 2, 0.5);
    expect(p.events).toEqual([
      { kind: "cancel", time: 2 },
      { kind: "set", value: 0.3, time: 2 },
      { kind: "linear", value: 1, time: 2.5 },
    ]);
    expect(p.writes).toBe(0);

    // With cancelAndHoldAtTime, that holds the current value instead.
    const held: number[] = [];
    const q = Object.assign(new FakeParam(0.3), { cancelAndHoldAtTime: (t: number) => held.push(t) });
    glide(q as unknown as AudioParam, 0, 1, 0.25);
    expect(held).toEqual([1]);
    expect(q.events).toEqual([{ kind: "linear", value: 0, time: 1.25 }]);
  });
});

describe("SOUND_ANIMALS", () => {
  it("covers exactly the 14 animals, each with a description", () => {
    expect(Object.keys(SOUND_ANIMALS).sort()).toEqual([...ANIMAL_KEYS].sort());
    expect(ANIMAL_KEYS).toHaveLength(14);
    for (const info of Object.values(SOUND_ANIMALS)) expect(info.description.length).toBeGreaterThan(10);
  });
});

describe("without Web Audio", () => {
  it("constructs and runs every method as a no-op", () => {
    // Node has neither AudioContext nor document.
    expect(globalThis.AudioContext).toBeUndefined();
    const s = new Soundscape({ animals: ["koi"] });
    expect(s.supported).toBe(false);
    s.setEnabled(true);
    expect(s.enabled).toBe(true);
    s.setAnimals(["frogs", "bats"]);
    s.setVolume(0.3);
    s.poke(1, 0.5);
    expect(s.level()).toBe(0);
    expect(s.meter()).toEqual({ rms: 0, peak: 0 });
    s.setEnabled(false);
    s.destroy();
    s.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stays silent when the context factory returns null or throws", () => {
    for (const context of [() => null, () => { throw new Error("no audio"); }]) {
      const s = new Soundscape({ context, visibility: null, animals: ["koi"] });
      s.setEnabled(true);
      s.poke();
      tick(500);
      expect(s.supported).toBe(false);
      s.destroy();
    }
  });
});

describe("Soundscape", () => {
  it("is off by default and creates nothing until enabled", () => {
    const s = scape({ animals: ["koi"] });
    expect(s.enabled).toBe(false);
    expect(s.supported).toBe(true);
    s.setAnimals(["frogs"]);
    s.setVolume(0.4);
    s.poke();
    tick(1000);
    expect(made).toBe(0);
    expect(ctx.nodes).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    s.destroy();
  });

  it("creates one context on enable and fades the master in", () => {
    const s = scape({ animals: ["koi"], volume: 0.5 });
    ctx.state = "suspended"; // as browsers create it before the gesture counts
    s.setEnabled(true);
    expect(made).toBe(1);
    expect(ctx.calls.resume).toBe(1);
    const master = masterOf().gain;
    expect(master.events[0]).toEqual({ kind: "set", value: 0, time: 0 });
    expect(master.target).toBeCloseTo(perceptualGain(0.5));
    expect(master.events.at(-1)!.time).toBeGreaterThan(0.5); // a fade, not a jump

    // Toggling off and on again reuses the same context.
    s.setEnabled(false);
    expect(master.target).toBe(0);
    tick(1000);
    s.setEnabled(true);
    expect(made).toBe(1);
    s.destroy();
  });

  it("never writes .value on any AudioParam, across every ambience", () => {
    const s = scape({ volume: 1 });
    s.setEnabled(true);
    for (const key of ANIMAL_KEYS) {
      s.setAnimals([key]);
      tick(6000);
      s.poke(1, -0.5);
    }
    s.setVolume(0.2);
    s.setAnimals(["koi", "frogs", "dragonflies"]);
    tick(4000);
    expect(ctx.of("osc").some((o) => o.started !== undefined)).toBe(true);
    expect(ctx.allParams().reduce((sum, p) => sum + p.writes, 0)).toBe(0);
    s.destroy();
  });

  it("gives every ambience a sounding bed and some events", () => {
    for (const key of ANIMAL_KEYS) {
      ctx = new FakeContext();
      const s = scape({ animals: [key] });
      s.setEnabled(true);
      const beds = ctx.of("buffer").filter((b) => b.loop && b.started !== undefined && b.stopped === undefined);
      expect(beds.length, key).toBeGreaterThan(0);
      const before = ctx.nodes.length;
      tick(12000);
      expect(ctx.nodes.length, `${key} schedules events`).toBeGreaterThan(before);
      // Every finished voice has been disconnected.
      const done = ctx.nodes.filter((n) => n.stopped !== undefined && n.stopped < ctx.currentTime - 0.1);
      for (const n of done) expect(n.disconnected, key).toBe(true);
      s.destroy();
    }
  });

  it("crossfades: old layers ramp down and go after the fade, new ones ramp up", () => {
    const s = scape({ animals: ["koi"] });
    s.setEnabled(true);
    const [koi] = layersOf();
    const koiLevel = koi.gain.target!;
    expect(koiLevel).toBeGreaterThan(0);
    const koiSources = ctx.of("buffer").filter((b) => b.loop);

    s.setAnimals(["frogs"]);
    expect(koi.gain.target).toBe(0);
    expect(koi.gain.writes).toBe(0);
    expect(koi.disconnected).toBe(false); // still fading
    const frogs = layersOf().find((g) => g !== koi)!;
    expect(frogs.gain.events[0]).toMatchObject({ kind: "set", value: 0 });
    expect(frogs.gain.target).toBeGreaterThan(0);

    tick(3000);
    expect(koi.disconnected).toBe(true);
    for (const src of koiSources) expect(src.stopped).toBeDefined();
    expect(layersOf()).toEqual([frogs]);

    // The same set again is a no-op; a mix turns each layer down by 1/sqrt(n).
    const frogsLevel = frogs.gain.target!;
    const events = frogs.gain.events.length;
    s.setAnimals(["frogs"]);
    expect(frogs.gain.target).toBeCloseTo(frogsLevel);
    s.setAnimals(["frogs", "koi", "unicorns", "dragonflies"]);
    expect(frogs.gain.events.length).toBeGreaterThan(events);
    expect(frogs.gain.target).toBeCloseTo(frogsLevel * mixScale(3));
    expect(layersOf()).toHaveLength(3);
    expect(s.animals).toEqual(["frogs", "koi", "dragonflies"]);
    s.destroy();
  });

  it("clamps and ramps the volume", () => {
    const s = scape({ animals: ["bats"], volume: 3 });
    expect(s.currentVolume).toBe(1);
    s.setEnabled(true);
    const master = masterOf().gain;
    expect(master.target).toBe(1);
    s.setVolume(0.5);
    expect(master.target).toBeCloseTo(0.25);
    const last = master.events.at(-1)!;
    expect(last.kind).toBe("linear");
    expect(last.time).toBeGreaterThan(ctx.currentTime);
    s.setVolume(-2);
    expect(s.currentVolume).toBe(0);
    expect(master.target).toBe(0);
    s.setVolume(NaN);
    expect(s.currentVolume).toBe(0);
    expect(master.writes).toBe(0);
    s.destroy();
  });

  it("schedules with jittered timeouts, never setInterval", () => {
    const interval = vi.spyOn(globalThis, "setInterval");
    const timeout = vi.spyOn(globalThis, "setTimeout");
    const s = scape({ animals: ["koi", "fireflies", "snails"] });
    s.setEnabled(true);
    tick(10000);
    const delays = timeout.mock.calls.map((c) => c[1] as number);
    expect(new Set(delays.map((d) => Math.round(d))).size).toBeGreaterThan(10);
    expect(interval).not.toHaveBeenCalled();
    s.destroy();
  });

  it("switching off fades out, then stops the layers and their timers", () => {
    const s = scape({ animals: ["koi", "frogs"] });
    s.setEnabled(true);
    tick(2000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    s.setEnabled(false);
    expect(masterOf().gain.target).toBe(0);
    expect(ctx.calls.suspend).toBe(0); // not until the fade is done
    tick(1000);
    expect(ctx.calls.suspend).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    for (const layer of ctx.of("gain").slice(1)) if (layer.outputs.has(masterOf())) expect(layer.disconnected).toBe(true);

    // Switching back on within the fade cancels the pending suspend.
    s.setEnabled(true);
    s.setEnabled(false);
    s.setEnabled(true);
    tick(1000);
    expect(ctx.calls.suspend).toBe(1);
    expect(layersOf()).toHaveLength(2);
    s.destroy();
  });

  it("pauses while the page is hidden and resumes when it is visible", () => {
    const s = scape({ animals: ["crabs"] });
    s.setEnabled(true);
    const master = masterOf().gain;
    tick(1500);

    doc.setHidden(true);
    expect(master.target).toBe(0);
    tick(1000);
    expect(ctx.calls.suspend).toBe(1);
    expect(s.awake).toBe(false);
    expect(s.enabled).toBe(true);
    // No new voices while hidden.
    const count = ctx.nodes.length;
    tick(10000);
    expect(ctx.nodes.length).toBe(count);

    doc.setHidden(false);
    expect(ctx.calls.resume).toBe(1);
    expect(master.target).toBeCloseTo(perceptualGain(0.7));
    tick(10000);
    expect(ctx.nodes.length).toBeGreaterThan(count);
    s.destroy();
  });

  it("waits for the page to be visible when enabled while hidden", () => {
    doc.hidden = true;
    const s = scape({ animals: ["whales"] });
    s.setEnabled(true);
    expect(made).toBe(1);
    expect(layersOf()).toHaveLength(0);
    doc.setHidden(false);
    expect(layersOf()).toHaveLength(1);
    s.destroy();
  });

  it("pokes only while awake, and not too often", () => {
    const s = scape({ animals: ["crabs"] });
    s.poke();
    expect(ctx.nodes).toHaveLength(0);
    s.setEnabled(true);
    tick(100);
    const before = ctx.nodes.length;
    s.poke(1, 2); // pan is clamped
    const after = ctx.nodes.length;
    expect(after).toBeGreaterThan(before);
    for (const p of ctx.nodes.slice(before).filter((n) => n.kind === "panner")) expect(Math.abs(p.pan.events[0].value!)).toBeLessThanOrEqual(1);
    s.poke(); // too soon
    expect(ctx.nodes.length).toBe(after);
    tick(100);
    // Ambience events may have fired during the tick: count from here.
    const settled = ctx.nodes.length;
    s.poke(0); // zero strength makes nothing
    expect(ctx.nodes.length).toBe(settled);
    s.setAnimals([]);
    tick(100);
    const quiet = ctx.nodes.length;
    s.poke(); // a plain chime when no animals are set
    expect(ctx.nodes.length).toBeGreaterThan(quiet);
    s.destroy();
  });

  it("destroy clears timers, removes the listener, stops sources and closes the context", () => {
    const remove = vi.spyOn(doc, "removeEventListener");
    const s = scape({ animals: ["starlings", "whales"] });
    s.setEnabled(true);
    tick(5000);
    s.setAnimals(["koi"]); // leaves layers mid-fade
    const master = masterOf();
    const faders = layersOf();
    expect(faders).toHaveLength(3);
    s.destroy();

    expect(vi.getTimerCount()).toBe(0);
    expect(remove).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    expect(ctx.calls.close).toBe(1);
    expect(s.enabled).toBe(false);
    for (const src of ctx.nodes.filter((n) => n.started !== undefined)) expect(src.stopped).toBeDefined();
    for (const node of [master, ...faders, ...ctx.of("compressor"), ...ctx.of("analyser")]) expect(node.disconnected).toBe(true);

    // Visibility changes and calls after destroy do nothing.
    doc.setHidden(true);
    doc.setHidden(false);
    s.setEnabled(true);
    s.setAnimals(["frogs"]);
    s.setVolume(1);
    s.poke();
    expect(ctx.calls.resume).toBe(0);
    expect(made).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    s.destroy();
    expect(ctx.calls.close).toBe(1);
  });
});
