import type { AnimalKey } from "./animals";

/**
 * A quiet, synthesised ambience for each animal, on the Web Audio API.
 *
 * Nothing here loads a file: every sound is built in code from oscillators,
 * a few noise buffers generated once per context, biquad filters and gain
 * envelopes. Each animal is an "ambience" of one or two continuous beds
 * (filtered noise, slowly breathing through an LFO) plus sparse events
 * (plinks, croaks, calls, chirps) fired by jittered timeouts.
 *
 * Signal flow:
 *
 *   ambience beds + events → layer gain ┐
 *   ambience beds + events → layer gain ┼→ master gain → limiter → analyser → speakers
 *                    poke reactions ────┘
 *
 * Off by default. Browsers only let audio start from a user gesture, so call
 * setEnabled(true) from a click or key handler; the AudioContext is created
 * then, not before. Without Web Audio (node, SSR, very old browsers) every
 * method still works and does nothing.
 */

/** What each animal sounds like, for UI hints and docs. */
export interface SoundAnimalInfo {
  /** A short description of the ambience. */
  description: string;
}

/** Everything the soundscape can play, one gentle ambience per animal. */
export const SOUND_ANIMALS = {
  butterflies: { description: "a soft, airy shimmer with scattered glassy chimes" },
  koi: { description: "a water trickle with small bubble plinks" },
  jellyfish: { description: "deep, slow swells and a low drifting pad" },
  dragonflies: { description: "warm summer air and flickering wing buzzes passing by" },
  frogs: { description: "a still pond at night with croaks and the odd chorus" },
  cranes: { description: "open wind with distant bugling calls" },
  crabs: { description: "rolling surf with little clicking scuttles" },
  fireflies: { description: "summer night air and a pair of crickets" },
  bats: { description: "night air with faint, high chirps" },
  minnows: { description: "a babbling stream" },
  whales: { description: "the deep ocean and a distant, echoing song" },
  snails: { description: "soft garden rain and drips off leaves" },
  penguins: { description: "polar wind with far-off colony chatter" },
  starlings: { description: "murmuration whooshes and bright twitters" },
} as const satisfies Record<AnimalKey, SoundAnimalInfo>;

export type SoundAnimalKey = keyof typeof SOUND_ANIMALS;

/** The parts of `document` the soundscape listens to (injectable for tests). */
export type VisibilitySource = Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;

export interface SoundscapeOptions {
  /** Master volume, 0–1 (default 0.7). */
  volume?: number;
  /** Animals to play once enabled (default none). */
  animals?: readonly string[];
  /**
   * Builds the audio context on the first setEnabled(true). Defaults to
   * `new AudioContext()` when the browser has one; return null to stay silent.
   */
  context?: () => BaseAudioContext | null;
  /** Where to watch for the page being hidden (default `document`, when there is one). */
  visibility?: VisibilitySource | null;
}

// ---------------------------------------------------------------------------
// Timing and levels

/** Master fade when the sound is switched on, and when it comes back after a hidden page. */
const FADE_IN = 1.2;
/** Master fade when the sound is switched off or the page is hidden. */
const FADE_OUT = 0.6;
/** Crossfade between ambiences when the animals change. */
const CROSSFADE = 2.5;
/** Volume changes are short ramps, so dragging a slider never zips. */
const VOLUME_RAMP = 0.12;
/** At most this many short event voices at once, across all layers. */
const MAX_VOICES = 32;
/** Pokes closer together than this (ms) are dropped. */
const POKE_GAP = 60;
/** Every noise buffer is normalised to this RMS so bed gains are comparable. */
const NOISE_RMS = 0.2;
/** Seconds of noise per buffer; it loops, and the filters hide the seam. */
const NOISE_SECONDS = 3;

/** A perceptual volume curve: the slider's middle sounds like the middle. */
export function perceptualGain(volume: number): number {
  const v = clampVolume(volume);
  return v * v;
}

/** Clamps a volume to 0–1; anything that is not a finite number becomes 0. */
export function clampVolume(volume: number): number {
  return Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0;
}

/**
 * How much each layer is turned down in a mix of `count` ambiences, so a
 * mixed scene is about as loud as a single animal (uncorrelated layers add
 * up by the square root of their number).
 */
export function mixScale(count: number): number {
  return count > 1 ? 1 / Math.sqrt(count) : 1;
}

/** A uniformly random delay in [min, max] (any units), for jittered scheduling. */
export function jitter(min: number, max: number, random: () => number = Math.random): number {
  return min + (max - min) * random();
}

/** RMS and peak absolute value of a block of samples. */
export function measure(samples: ArrayLike<number>): { rms: number; peak: number } {
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    sum += s * s;
    const a = Math.abs(s);
    if (a > peak) peak = a;
  }
  return { rms: samples.length ? Math.sqrt(sum / samples.length) : 0, peak };
}

/** Linear amplitude to dBFS (-Infinity for silence). */
export function toDbfs(amplitude: number): number {
  return amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity;
}

/** Keeps the known, distinct animal keys from a list, in order. */
export function soundKeys(keys: readonly string[]): SoundAnimalKey[] {
  const out: SoundAnimalKey[] = [];
  for (const k of keys) if (k in SOUND_ANIMALS && !out.includes(k as SoundAnimalKey)) out.push(k as SoundAnimalKey);
  return out;
}

/**
 * Moves an AudioParam to `value` over `seconds` from wherever it is now,
 * without a step. Every audible gain change in this file goes through here.
 */
export function glide(param: AudioParam, value: number, now: number, seconds: number): void {
  const p = param as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (typeof p.cancelAndHoldAtTime === "function") {
    p.cancelAndHoldAtTime(now);
  } else {
    const current = param.value;
    param.cancelScheduledValues(now);
    param.setValueAtTime(current, now);
  }
  param.linearRampToValueAtTime(value, now + Math.max(0.005, seconds));
}

const rand = (a: number, b: number) => a + (b - a) * Math.random();
const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];
const chance = (p: number) => Math.random() < p;
const noop = () => {};

// ---------------------------------------------------------------------------
// Timers

/** setTimeout with bookkeeping, so everything pending can be cleared at once. */
class Timers {
  private ids = new Set<ReturnType<typeof setTimeout>>();

  after(ms: number, fn: () => void): ReturnType<typeof setTimeout> {
    const id = setTimeout(() => {
      this.ids.delete(id);
      fn();
    }, ms);
    this.ids.add(id);
    return id;
  }

  cancel(id: ReturnType<typeof setTimeout> | undefined): void {
    if (id === undefined) return;
    clearTimeout(id);
    this.ids.delete(id);
  }

  clear(): void {
    for (const id of this.ids) clearTimeout(id);
    this.ids.clear();
  }

  get size(): number {
    return this.ids.size;
  }
}

// ---------------------------------------------------------------------------
// Noise

type NoiseKind = "white" | "pink" | "brown";

/**
 * Fills a loopable noise buffer: white, pink (Paul Kellet's filter) or brown
 * (leaky integration). Drift is removed so the loop point does not click,
 * and the result is scaled to NOISE_RMS.
 */
function makeNoise(ctx: BaseAudioContext, kind: NoiseKind): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * NOISE_SECONDS);
  const buffer = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buffer.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  let last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === "white") {
      d[i] = w;
    } else if (kind === "pink") {
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
      b6 = w * 0.115926;
    } else {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last;
    }
  }
  // Remove the start-to-end drift and the DC offset so the loop is seamless.
  const drift = d[n - 1] - d[0];
  let mean = 0;
  for (let i = 0; i < n; i++) mean += d[i] -= (drift * i) / (n - 1);
  mean /= n;
  for (let i = 0; i < n; i++) d[i] -= mean;
  const { rms } = measure(d);
  const k = rms > 0 ? NOISE_RMS / rms : 0;
  for (let i = 0; i < n; i++) d[i] *= k;
  return buffer;
}

// ---------------------------------------------------------------------------
// The kit each ambience is built from

interface FilterSpec {
  type: BiquadFilterType;
  freq: number;
  Q?: number;
  /** Sweep: reaches `to` at the end of the attack if `back` is given, else at the end. */
  to?: number;
  /** Then returns to this by the end. */
  back?: number;
}

/** Slow modulation of a bed: its gain (depth as a fraction) or filter frequency (depth in Hz). */
interface LfoSpec {
  target: "gain" | "freq";
  rate: number;
  depth: number;
}

interface BedSpec {
  noise: NoiseKind;
  filter: FilterSpec;
  gain: number;
  lfo?: LfoSpec[];
}

/** Envelope and placement shared by tones and noise bursts. */
interface Envelope {
  /** Audio time to start at (default: now). */
  at?: number;
  attack: number;
  hold?: number;
  release: number;
  gain: number;
  pan?: number;
  /** Pan reached by the end, for things passing by. */
  panTo?: number;
  filter?: FilterSpec;
  /** Tremolo (wing flutter, cricket pulses, croak rattle): depth 0–1. */
  am?: { rate: number; depth: number };
  /** Send to this node instead of the layer (e.g. an echo). */
  dest?: AudioNode;
}

interface ToneSpec extends Envelope {
  type?: OscillatorType;
  freq: number;
  /** Glide to this frequency... */
  to?: number;
  /** ...over this long (default: the attack), exponentially. */
  glide?: number;
  /** Then on to this by the end. */
  then?: number;
  vibrato?: { rate: number; depth: number };
}

interface BurstSpec extends Envelope {
  noise: NoiseKind;
}

/**
 * The building blocks handed to each ambience: continuous beds, one-shot
 * tones and noise bursts with envelopes, jittered repeating events and an
 * echo. Everything it makes is tracked by the layer that owns it.
 */
class Kit {
  constructor(
    readonly ctx: BaseAudioContext,
    /** The layer's input. */
    readonly out: AudioNode,
    private scape: Soundscape,
    private layer: Layer | null,
  ) {}

  get now(): number {
    return this.ctx.currentTime;
  }

  /** A continuous filtered-noise bed, breathing through optional LFOs. */
  bed(spec: BedSpec): void {
    const { ctx } = this;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.scape.noise(spec.noise);
    src.loop = true;
    const filter = this.filter(spec.filter, t);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(spec.gain, t);
    src.connect(filter).connect(gain).connect(this.out);
    const nodes: AudioNode[] = [src, filter, gain];
    const sources: AudioScheduledSourceNode[] = [src];
    for (const lfo of spec.lfo ?? []) {
      const osc = ctx.createOscillator();
      osc.frequency.setValueAtTime(lfo.rate, t);
      const depth = ctx.createGain();
      depth.gain.setValueAtTime(lfo.target === "gain" ? spec.gain * lfo.depth : lfo.depth, t);
      osc.connect(depth).connect(lfo.target === "gain" ? gain.gain : filter.frequency);
      // A random phase, so two beds on the same rate do not breathe in lockstep.
      osc.start(t + Math.random() / lfo.rate);
      nodes.push(osc, depth);
      sources.push(osc);
    }
    src.start(t, Math.random() * NOISE_SECONDS);
    this.layer?.own(nodes, sources);
  }

  /** A one-shot oscillator voice. */
  tone(spec: ToneSpec): void {
    const voice = this.voice(spec);
    if (!voice) return;
    const { ctx } = this;
    const { t, end } = voice;
    const osc = ctx.createOscillator();
    osc.type = spec.type ?? "sine";
    osc.frequency.setValueAtTime(spec.freq, t);
    if (spec.to !== undefined) {
      const glideEnd = t + (spec.glide ?? spec.attack);
      osc.frequency.exponentialRampToValueAtTime(spec.to, glideEnd);
      if (spec.then !== undefined) osc.frequency.exponentialRampToValueAtTime(spec.then, Math.max(end, glideEnd + 0.01));
    }
    if (spec.vibrato) {
      const lfo = ctx.createOscillator();
      lfo.frequency.setValueAtTime(spec.vibrato.rate, t);
      const depth = ctx.createGain();
      depth.gain.setValueAtTime(spec.vibrato.depth, t);
      lfo.connect(depth).connect(osc.frequency);
      voice.nodes.push(lfo, depth);
      voice.helpers.push(lfo);
    }
    osc.connect(voice.input);
    voice.nodes.push(osc);
    this.play(osc, voice);
  }

  /** A one-shot burst of filtered noise. */
  burst(spec: BurstSpec): void {
    const voice = this.voice(spec);
    if (!voice) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.scape.noise(spec.noise);
    src.loop = true;
    src.connect(voice.input);
    voice.nodes.push(src);
    this.play(src, voice, Math.random() * NOISE_SECONDS);
  }

  /**
   * Calls `fn(time)` again and again, waiting a random min–max seconds
   * between calls (the first after a random `first` range). Skipped while
   * the soundscape is asleep; cleared with the layer.
   */
  every(min: number, max: number, fn: (t: number) => void, first: [number, number] = [0.2, Math.min(max, 2)]): void {
    const timers = this.layer?.timers;
    if (!timers) return;
    const loop = () => {
      if (this.scape.awake) fn(this.ctx.currentTime + 0.03);
      timers.after(jitter(min, max) * 1000, loop);
    };
    timers.after(jitter(first[0], first[1]) * 1000, loop);
  }

  /** A feedback echo into the layer; send voices to the returned node. */
  echo(delay: number, feedback: number, lowpass: number, wet: number): AudioNode {
    const { ctx } = this;
    const t = ctx.currentTime;
    const input = ctx.createGain();
    input.gain.setValueAtTime(wet, t);
    const d = ctx.createDelay(2);
    d.delayTime.setValueAtTime(delay, t);
    const fb = ctx.createGain();
    fb.gain.setValueAtTime(feedback, t);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.setValueAtTime(lowpass, t);
    input.connect(d).connect(lp).connect(fb).connect(d);
    lp.connect(this.out);
    this.layer?.own([input, d, fb, lp], []);
    return input;
  }

  private filter(spec: FilterSpec, t: number, attackEnd = t, end = t): BiquadFilterNode {
    const f = this.ctx.createBiquadFilter();
    f.type = spec.type;
    f.frequency.setValueAtTime(spec.freq, t);
    if (spec.Q !== undefined) f.Q.setValueAtTime(spec.Q, t);
    if (spec.to !== undefined && end > t) {
      if (spec.back !== undefined) {
        f.frequency.exponentialRampToValueAtTime(spec.to, attackEnd);
        f.frequency.exponentialRampToValueAtTime(spec.back, end);
      } else {
        f.frequency.exponentialRampToValueAtTime(spec.to, end);
      }
    }
    return f;
  }

  /**
   * The shared tail of a one-shot voice, built back to front:
   * input → [filter] → [tremolo] → envelope → [panner] → layer (and `dest`).
   * Returns null when too many voices are already sounding.
   */
  private voice(spec: Envelope): Voice | null {
    if (!this.scape.claimVoice()) return null;
    const { ctx } = this;
    const t = Math.max(spec.at ?? ctx.currentTime, ctx.currentTime);
    const hold = spec.hold ?? 0;
    const attackEnd = t + spec.attack;
    const end = attackEnd + hold + spec.release;
    const voice: Voice = { t, end, input: null!, nodes: [], helpers: [] };

    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(spec.gain, attackEnd);
    if (hold > 0) env.gain.setValueAtTime(spec.gain, attackEnd + hold);
    env.gain.exponentialRampToValueAtTime(0.0001, end);
    voice.nodes.push(env);

    let tail: AudioNode = env;
    if ((spec.pan !== undefined || spec.panTo !== undefined) && typeof ctx.createStereoPanner === "function") {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clampPan(spec.pan ?? 0), t);
      if (spec.panTo !== undefined) panner.pan.linearRampToValueAtTime(clampPan(spec.panTo), end);
      env.connect(panner);
      voice.nodes.push(panner);
      tail = panner;
    }
    tail.connect(this.out);
    if (spec.dest) tail.connect(spec.dest);

    let input: AudioNode = env;
    if (spec.am) {
      // A gain swinging between 1 - depth and 1: the intrinsic value plus a sine.
      const depth = Math.min(1, Math.max(0, spec.am.depth));
      const am = ctx.createGain();
      am.gain.setValueAtTime(1 - depth / 2, t);
      const osc = ctx.createOscillator();
      osc.frequency.setValueAtTime(spec.am.rate, t);
      const swing = ctx.createGain();
      swing.gain.setValueAtTime(depth / 2, t);
      osc.connect(swing).connect(am.gain);
      am.connect(input);
      voice.nodes.push(am, osc, swing);
      voice.helpers.push(osc);
      input = am;
    }
    if (spec.filter) {
      const f = this.filter(spec.filter, t, attackEnd, end);
      f.connect(input);
      voice.nodes.push(f);
      input = f;
    }
    voice.input = input;
    return voice;
  }

  /** Starts a voice's sources, stops them after the envelope and disconnects everything once done. */
  private play(main: AudioScheduledSourceNode, voice: Voice, offset?: number): void {
    const stopAt = voice.end + 0.05;
    if (offset !== undefined) (main as AudioBufferSourceNode).start(voice.t, offset);
    else main.start(voice.t);
    main.stop(stopAt);
    for (const s of voice.helpers) {
      s.start(voice.t);
      s.stop(stopAt);
    }
    main.onended = () => {
      for (const node of voice.nodes) node.disconnect();
      this.scape.releaseVoice();
    };
  }
}

/** A one-shot voice under construction: its timing, where to plug the source in, and what to clean up. */
interface Voice {
  t: number;
  end: number;
  input: AudioNode;
  nodes: AudioNode[];
  /** Modulators (tremolo, vibrato) to start and stop alongside the source. */
  helpers: AudioScheduledSourceNode[];
}

const clampPan = (p: number) => (Number.isFinite(p) ? Math.min(1, Math.max(-1, p)) : 0);

// ---------------------------------------------------------------------------
// Ambiences

interface Recipe {
  /** Balances this ambience against the others (layer gain at full volume). */
  level: number;
  /** Starts the beds and the event loops. */
  build(kit: Kit): void;
  /** A short reaction to a click, at audio time t. */
  poke(kit: Kit, t: number, strength: number, pan: number): void;
}

/** Notes for chimes: D major pentatonic, high and soft. */
const CHIME = [1174.7, 1318.5, 1480, 1760, 1979.5, 2349.3, 2637];

const chime = (kit: Kit, t: number, gain: number, pan: number, freq = pick(CHIME)) =>
  kit.tone({ at: t, freq, attack: rand(0.04, 0.12), release: rand(1.4, 2.6), gain, pan });

/** A rising bubble: a sine whose pitch jumps up as it pops. */
const bubble = (kit: Kit, t: number, freq: number, gain: number, pan: number, len = 0.09) =>
  kit.tone({ at: t, freq, to: freq * rand(1.5, 2), glide: len, attack: 0.004, release: len * 1.4, gain, pan });

const croak = (kit: Kit, t: number, freq: number, gain: number, pan: number) =>
  kit.tone({
    at: t,
    type: "sawtooth",
    freq,
    to: freq * 0.9,
    glide: 0.25,
    attack: 0.02,
    hold: rand(0.12, 0.26),
    release: 0.08,
    gain,
    pan,
    filter: { type: "lowpass", freq: rand(650, 900), Q: 4 },
    am: { rate: rand(18, 28), depth: 0.95 },
  });

const click = (kit: Kit, t: number, gain: number, pan: number) =>
  kit.burst({ at: t, noise: "white", filter: { type: "bandpass", freq: rand(1800, 2800), Q: 5 }, attack: 0.001, release: rand(0.012, 0.025), gain, pan });

const flutter = (kit: Kit, t: number, gain: number, pan: number) =>
  kit.burst({
    at: t,
    noise: "pink",
    filter: { type: "bandpass", freq: rand(900, 1400), Q: 1.2 },
    attack: 0.03,
    hold: 0.12,
    release: 0.25,
    gain,
    pan,
    panTo: pan + rand(-0.3, 0.3),
    am: { rate: rand(14, 20), depth: 0.8 },
  });

const chirp = (kit: Kit, t: number, gain: number, pan: number) =>
  kit.tone({ at: t, freq: rand(3900, 4500), to: rand(2300, 2700), glide: 0.025, attack: 0.002, release: 0.035, gain, pan, filter: { type: "lowpass", freq: 5000 } });

const twitter = (kit: Kit, t: number, gain: number, pan: number) => {
  const f = rand(2400, 3900);
  kit.tone({ at: t, freq: f, to: f * rand(0.75, 1.3), glide: rand(0.03, 0.06), attack: 0.005, release: rand(0.04, 0.07), gain, pan });
};

const drip = (kit: Kit, t: number, gain: number, pan: number) => {
  const f = rand(1300, 2400);
  kit.tone({ at: t, freq: f, to: f * 1.35, glide: 0.03, attack: 0.002, release: rand(0.07, 0.11), gain, pan });
};

const squawk = (kit: Kit, t: number, gain: number, pan: number) => {
  const f = rand(380, 600);
  kit.tone({
    at: t,
    type: "sawtooth",
    freq: f,
    to: f * rand(1.05, 1.2),
    glide: 0.06,
    then: f * 0.85,
    attack: 0.015,
    hold: rand(0.05, 0.14),
    release: 0.08,
    gain,
    pan,
    vibrato: { rate: rand(9, 14), depth: 25 },
    filter: { type: "bandpass", freq: rand(800, 1100), Q: 1.6 },
  });
};

const buzz = (kit: Kit, t: number, gain: number, pan: number, length = rand(0.25, 0.8)) =>
  kit.burst({
    at: t,
    noise: "pink",
    filter: { type: "bandpass", freq: rand(450, 750), Q: 2.5 },
    attack: 0.08,
    hold: length,
    release: 0.2,
    gain,
    pan,
    panTo: pan + rand(-0.7, 0.7),
    am: { rate: rand(28, 40), depth: 0.9 },
  });

const RECIPES: Record<SoundAnimalKey, Recipe> = {
  butterflies: {
    level: 1.0,
    build(kit) {
      kit.bed({ noise: "pink", filter: { type: "bandpass", freq: 5200, Q: 0.6 }, gain: 0.16, lfo: [{ target: "gain", rate: 0.07, depth: 0.5 }, { target: "freq", rate: 0.05, depth: 1500 }] });
      kit.every(0.9, 2.6, (t) => {
        const notes = Math.ceil(rand(0, 3));
        for (let i = 0; i < notes; i++) chime(kit, t + i * rand(0.12, 0.35), rand(0.03, 0.05), rand(-0.8, 0.8));
      });
    },
    poke(kit, t, s, pan) {
      chime(kit, t, 0.05 * s, pan, CHIME[2]);
      chime(kit, t + 0.12, 0.04 * s, pan, CHIME[4]);
    },
  },
  koi: {
    level: 0.5,
    build(kit) {
      kit.bed({ noise: "brown", filter: { type: "lowpass", freq: 700 }, gain: 0.3 });
      kit.bed({ noise: "pink", filter: { type: "bandpass", freq: 1100, Q: 1.2 }, gain: 0.12, lfo: [{ target: "freq", rate: 0.3, depth: 400 }] });
      kit.every(0.5, 2.2, (t) => {
        const n = chance(0.3) ? Math.ceil(rand(1, 3)) : 1;
        const pan = rand(-0.8, 0.8);
        for (let i = 0; i < n; i++) bubble(kit, t + i * rand(0.06, 0.15), rand(500, 1100), rand(0.06, 0.09), pan + rand(-0.15, 0.15));
      });
    },
    poke(kit, t, s, pan) {
      bubble(kit, t, rand(320, 420), 0.11 * s, pan, 0.12);
    },
  },
  jellyfish: {
    level: 0.42,
    build(kit) {
      kit.bed({ noise: "brown", filter: { type: "lowpass", freq: 260, Q: 0.7 }, gain: 0.4, lfo: [{ target: "gain", rate: 0.06, depth: 0.6 }] });
      kit.every(5, 10, (t) => {
        const root = pick([110, 123.5, 146.8, 164.8]);
        for (const [mult, g] of [[1, 0.05], [1.5, 0.035], [2, 0.02]] as const) {
          kit.tone({ at: t, freq: root * mult * rand(0.997, 1.003), attack: 3, hold: 1, release: 4, gain: g, pan: rand(-0.4, 0.4), filter: { type: "lowpass", freq: 600 } });
        }
      }, [0.2, 1]);
    },
    poke(kit, t, s, pan) {
      kit.tone({ at: t, freq: 220, to: 196, glide: 1.2, attack: 0.3, release: 1.5, gain: 0.06 * s, pan });
    },
  },
  dragonflies: {
    level: 2.0,
    build(kit) {
      kit.bed({ noise: "pink", filter: { type: "lowpass", freq: 1800 }, gain: 0.08, lfo: [{ target: "gain", rate: 0.08, depth: 0.4 }] });
      kit.every(1.2, 4, (t) => buzz(kit, t, rand(0.2, 0.3), rand(-0.8, 0.8)));
    },
    poke(kit, t, s, pan) {
      buzz(kit, t, 0.3 * s, pan, 0.2);
    },
  },
  frogs: {
    level: 1.0,
    build(kit) {
      kit.bed({ noise: "brown", filter: { type: "lowpass", freq: 350 }, gain: 0.16 });
      kit.every(1.5, 5, (t) => {
        const frogs = chance(0.25) ? Math.ceil(rand(2, 4)) : 1;
        for (let i = 0; i < frogs; i++) {
          const f = rand(95, 170);
          const pan = rand(-0.85, 0.85);
          const at = t + i * rand(0.2, 0.6);
          croak(kit, at, f, rand(0.08, 0.12), pan);
          if (chance(0.5)) croak(kit, at + rand(0.35, 0.5), f * 0.97, rand(0.06, 0.1), pan);
        }
      }, [0.3, 1.2]);
    },
    poke(kit, t, s, pan) {
      croak(kit, t, rand(120, 150), 0.12 * s, pan);
    },
  },
  cranes: {
    level: 1.2,
    build(kit) {
      kit.bed({ noise: "pink", filter: { type: "bandpass", freq: 600, Q: 0.8 }, gain: 0.22, lfo: [{ target: "freq", rate: 0.04, depth: 250 }, { target: "gain", rate: 0.09, depth: 0.5 }] });
      kit.every(4, 10, (t) => {
        const f = rand(620, 760);
        const pan = rand(-0.8, 0.8);
        const notes = Math.ceil(rand(1, 4));
        for (let i = 0; i < notes; i++) {
          kit.tone({ at: t + i * rand(0.45, 0.6), type: "triangle", freq: f * 0.85, to: f, glide: 0.08, then: f * 0.92, attack: 0.04, hold: rand(0.12, 0.2), release: 0.25, gain: 0.07, pan, filter: { type: "lowpass", freq: 1400 } });
        }
      }, [0.5, 2]);
    },
    poke(kit, t, s, pan) {
      flutter(kit, t, 0.25 * s, pan);
    },
  },
  crabs: {
    level: 0.85,
    build(kit) {
      kit.bed({ noise: "brown", filter: { type: "lowpass", freq: 400 }, gain: 0.2 });
      kit.every(5, 9, (t) => {
        kit.burst({ at: t, noise: "pink", filter: { type: "lowpass", freq: 1300, to: 450 }, attack: rand(1.2, 1.8), release: rand(2.5, 3.5), gain: rand(0.22, 0.3), pan: rand(-0.4, 0.4) });
      }, [0.1, 0.5]);
      kit.every(0.8, 3, (t) => {
        const n = Math.ceil(rand(1, 6));
        const pan = rand(-0.8, 0.8);
        let at = t;
        for (let i = 0; i < n; i++, at += rand(0.04, 0.14)) click(kit, at, rand(0.18, 0.28), pan);
      });
    },
    poke(kit, t, s, pan) {
      for (let i = 0, at = t; i < 4; i++, at += rand(0.04, 0.08)) click(kit, at, 0.28 * s, pan);
    },
  },
  fireflies: {
    level: 1.4,
    build(kit) {
      kit.bed({ noise: "pink", filter: { type: "lowpass", freq: 500 }, gain: 0.14, lfo: [{ target: "gain", rate: 0.05, depth: 0.4 }] });
      // Two crickets in different places, each keeping its own pitch and pace.
      for (const cricket of [{ f: rand(3800, 4100), pan: rand(-0.8, -0.3) }, { f: rand(4200, 4500), pan: rand(0.3, 0.8) }]) {
        kit.every(0.6, 1.3, (t) =>
          kit.tone({ at: t, freq: cricket.f, attack: 0.02, hold: rand(0.06, 0.1), release: 0.04, gain: 0.035, pan: cricket.pan, am: { rate: rand(30, 40), depth: 1 } }),
        );
      }
    },
    poke(kit, t, s, pan) {
      chime(kit, t, 0.05 * s, pan, CHIME[3]);
    },
  },
  bats: {
    level: 1.45,
    build(kit) {
      kit.bed({ noise: "pink", filter: { type: "bandpass", freq: 380, Q: 0.7 }, gain: 0.2, lfo: [{ target: "gain", rate: 0.05, depth: 0.5 }] });
      kit.every(0.8, 2.5, (t) => {
        const n = Math.ceil(rand(1, 5));
        let pan = rand(-0.8, 0.8);
        const drift = rand(-0.15, 0.15);
        for (let i = 0; i < n; i++, pan += drift) chirp(kit, t + i * rand(0.06, 0.11), rand(0.03, 0.05), pan);
      });
    },
    poke(kit, t, s, pan) {
      for (let i = 0; i < 3; i++) chirp(kit, t + i * 0.07, 0.05 * s, pan);
    },
  },
  minnows: {
    level: 0.82,
    build(kit) {
      kit.bed({ noise: "pink", filter: { type: "bandpass", freq: 1400, Q: 0.9 }, gain: 0.16, lfo: [{ target: "freq", rate: 0.6, depth: 500 }, { target: "gain", rate: 0.23, depth: 0.4 }] });
      kit.bed({ noise: "brown", filter: { type: "lowpass", freq: 500 }, gain: 0.18 });
      kit.every(0.12, 0.45, (t) => bubble(kit, t, rand(900, 2000), rand(0.025, 0.04), rand(-0.9, 0.9), 0.05));
    },
    poke(kit, t, s, pan) {
      for (let i = 0; i < 3; i++) bubble(kit, t + i * rand(0.03, 0.06), rand(1000, 1800), 0.05 * s, pan + rand(-0.2, 0.2), 0.05);
    },
  },
  whales: {
    level: 0.42,
    build(kit) {
      kit.bed({ noise: "brown", filter: { type: "lowpass", freq: 180 }, gain: 0.36, lfo: [{ target: "gain", rate: 0.05, depth: 0.5 }] });
      const echo = kit.echo(0.55, 0.35, 700, 0.6);
      kit.every(5, 11, (t) => {
        const notes = Math.ceil(rand(0, 3));
        let at = t;
        for (let i = 0; i < notes; i++) {
          const f = pick([180, 220, 260, 300, 340]);
          const len = rand(1.5, 3.5);
          kit.tone({ at, freq: f, to: f * rand(0.7, 1.4), glide: len, attack: 0.6, hold: len - 1, release: 1, gain: 0.09, pan: rand(-0.3, 0.3), vibrato: { rate: 4.5, depth: 4 }, filter: { type: "lowpass", freq: 900 }, dest: echo });
          at += len + rand(0.3, 1);
        }
      }, [0.5, 1.5]);
    },
    poke(kit, t, s, pan) {
      kit.tone({ at: t, freq: 240, to: 200, glide: 0.8, attack: 0.15, release: 0.8, gain: 0.08 * s, pan, filter: { type: "lowpass", freq: 900 } });
    },
  },
  snails: {
    level: 1.3,
    build(kit) {
      kit.bed({ noise: "pink", filter: { type: "bandpass", freq: 3500, Q: 0.5 }, gain: 0.06 });
      kit.bed({ noise: "brown", filter: { type: "lowpass", freq: 300 }, gain: 0.12 });
      kit.every(0.25, 1.4, (t) => {
        const pan = rand(-0.9, 0.9);
        drip(kit, t, rand(0.04, 0.06), pan);
        if (chance(0.25)) drip(kit, t + rand(0.08, 0.2), rand(0.025, 0.04), pan);
      });
    },
    poke(kit, t, s, pan) {
      drip(kit, t, 0.07 * s, pan);
    },
  },
  penguins: {
    level: 0.95,
    build(kit) {
      kit.bed({ noise: "white", filter: { type: "bandpass", freq: 900, Q: 0.6 }, gain: 0.14, lfo: [{ target: "freq", rate: 0.07, depth: 400 }, { target: "gain", rate: 0.13, depth: 0.6 }] });
      kit.bed({ noise: "brown", filter: { type: "lowpass", freq: 300 }, gain: 0.14 });
      kit.every(1.5, 5, (t) => {
        const n = Math.ceil(rand(1, 5));
        const pan = rand(-0.7, 0.7);
        let at = t;
        for (let i = 0; i < n; i++, at += rand(0.12, 0.3)) squawk(kit, at, rand(0.04, 0.06), pan + rand(-0.2, 0.2));
      });
    },
    poke(kit, t, s, pan) {
      squawk(kit, t, 0.07 * s, pan);
      squawk(kit, t + 0.18, 0.05 * s, pan);
    },
  },
  starlings: {
    level: 2.0,
    build(kit) {
      kit.bed({ noise: "pink", filter: { type: "lowpass", freq: 1200 }, gain: 0.08 });
      kit.every(3.5, 8, (t) => {
        const from = rand(-0.7, 0.7);
        kit.burst({ at: t, noise: "pink", filter: { type: "bandpass", freq: 500, to: rand(1300, 1800), back: 600, Q: 1.2 }, attack: rand(1.2, 2), release: rand(2, 3), gain: rand(0.3, 0.4), pan: from, panTo: -from });
      }, [0.2, 1]);
      kit.every(0.7, 2.2, (t) => {
        const n = Math.ceil(rand(2, 7));
        const pan = rand(-0.8, 0.8);
        for (let i = 0; i < n; i++) twitter(kit, t + i * rand(0.05, 0.12), rand(0.02, 0.035), pan + rand(-0.2, 0.2));
      });
    },
    poke(kit, t, s, pan) {
      flutter(kit, t, 0.25 * s, pan);
      twitter(kit, t + 0.1, 0.03 * s, pan);
    },
  },
};

// ---------------------------------------------------------------------------
// Layers

/** One animal's running ambience: its gain, its nodes, and its timers. */
class Layer {
  readonly timers = new Timers();
  private nodes: AudioNode[] = [];
  private sources: AudioScheduledSourceNode[] = [];

  constructor(
    readonly key: SoundAnimalKey,
    /** The layer's fader: starts silent, ramped in and out. */
    readonly out: GainNode,
  ) {}

  own(nodes: AudioNode[], sources: AudioScheduledSourceNode[]): void {
    this.nodes.push(...nodes);
    this.sources.push(...sources);
  }

  /** Stops scheduling new events (the beds keep going until stop()). */
  quiet(): void {
    this.timers.clear();
  }

  /** Stops every source and disconnects every node. */
  stop(): void {
    this.timers.clear();
    for (const s of this.sources) {
      try {
        s.stop();
      } catch (_) {
        // Already stopped, or never started: either way it is silent.
      }
    }
    for (const n of this.nodes) n.disconnect();
    this.out.disconnect();
    this.nodes = [];
    this.sources = [];
  }
}

// ---------------------------------------------------------------------------
// The soundscape

type Ctor = new (options?: AudioContextOptions) => AudioContext;

/** The browser's AudioContext constructor, or null where there is none. */
function audioContextClass(): Ctor | null {
  const g = globalThis as { AudioContext?: Ctor; webkitAudioContext?: Ctor };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/**
 * Gentle synthesised ambience for whichever animals are on screen.
 *
 * ```ts
 * const sound = new Soundscape({ animals: ["koi"] });
 * button.onclick = () => sound.setEnabled(!sound.enabled); // needs a user gesture
 * canvas.addEventListener("pointerdown", (e) => sound.poke(1, (e.clientX / innerWidth) * 2 - 1));
 * sound.setAnimals(["koi", "frogs", "dragonflies"]); // crossfades
 * ```
 */
export class Soundscape {
  /** True while sound is wanted, the page is visible and the context is set up. */
  awake = false;

  private _enabled = false;
  private volume: number;
  private keys: SoundAnimalKey[];
  private factory: (() => BaseAudioContext | null) | null;
  private visibility: VisibilitySource | null;
  private ctx: BaseAudioContext | null = null;
  private master: GainNode | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  private analyser: AnalyserNode | null = null;
  private scratch: Float32Array<ArrayBuffer> | null = null;
  private noiseBuffers: Partial<Record<NoiseKind, AudioBuffer>> = {};
  private layers = new Map<SoundAnimalKey, Layer>();
  private fading = new Set<Layer>();
  private timers = new Timers();
  private sleepTimer: ReturnType<typeof setTimeout> | undefined;
  private voices = 0;
  private lastPoke = -Infinity;
  private destroyed = false;

  constructor({ volume = 0.7, animals = [], context, visibility }: SoundscapeOptions = {}) {
    this.volume = clampVolume(volume);
    this.keys = soundKeys(animals);
    const Ctx = audioContextClass();
    this.factory = context ?? (Ctx ? () => new Ctx({ latencyHint: "playback" }) : null);
    this.visibility = visibility !== undefined ? visibility : typeof document !== "undefined" ? document : null;
    this.visibility?.addEventListener("visibilitychange", this.onVisibility);
  }

  /** Whether sound has been switched on (it may still be paused while the page is hidden). */
  get enabled(): boolean {
    return this._enabled;
  }

  /** Whether this browser can play anything at all. */
  get supported(): boolean {
    return this.factory !== null;
  }

  /** The animals currently asked for. */
  get animals(): readonly SoundAnimalKey[] {
    return this.keys;
  }

  /** The master volume, 0–1. */
  get currentVolume(): number {
    return this.volume;
  }

  /**
   * Switches sound on or off with a fade. The first `true` must come from a
   * user gesture (click, key press), as browsers block audio before one.
   */
  setEnabled(on: boolean): void {
    if (this.destroyed || on === this._enabled) return;
    this._enabled = on;
    if (on) {
      if (!this.ensureContext()) return;
      if (!this.hidden) this.wake();
    } else if (this.ctx) {
      this.sleep(true);
    }
  }

  /** Crossfades to the ambiences of these animals (unknown keys are ignored). */
  setAnimals(keys: readonly string[]): void {
    if (this.destroyed) return;
    this.keys = soundKeys(keys);
    if (this.awake) this.syncLayers();
  }

  /** Sets the master volume (0–1), ramped. */
  setVolume(volume: number): void {
    if (this.destroyed) return;
    this.volume = clampVolume(volume);
    if (this.awake && this.ctx && this.master) glide(this.master.gain, perceptualGain(this.volume), this.ctx.currentTime, VOLUME_RAMP);
  }

  /**
   * A short, gentle reaction to a click on the scene, in the voice of one of
   * the current animals. strength 0–1 (louder above 1, up to 1.5); pan -1 (left) to 1 (right).
   */
  poke(strength = 1, pan = 0): void {
    if (!this.awake || !this.ctx || !this.master) return;
    const now = Date.now();
    if (now - this.lastPoke < POKE_GAP) return;
    this.lastPoke = now;
    const s = Number.isFinite(strength) ? Math.min(1.5, Math.max(0, strength)) : 1;
    if (s <= 0) return;
    const key = this.keys.length ? pick(this.keys) : null;
    const kit = new Kit(this.ctx, this.master, this, null);
    const t = this.ctx.currentTime + 0.01;
    if (key) RECIPES[key].poke(kit, t, s, clampPan(pan));
    else chime(kit, t, 0.05 * s, clampPan(pan));
  }

  /** Current RMS of the output (linear, 0–1), 0 when silent or unsupported. */
  level(): number {
    return this.meter().rms;
  }

  /** Current RMS and peak of the output (linear), from an analyser after the limiter. */
  meter(): { rms: number; peak: number } {
    if (!this.analyser || !this.scratch || !this.awake) return { rms: 0, peak: 0 };
    this.analyser.getFloatTimeDomainData(this.scratch);
    return measure(this.scratch);
  }

  /** Stops everything, removes the listener and closes the audio context. Final. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.awake = false;
    this._enabled = false;
    this.timers.clear();
    this.visibility?.removeEventListener("visibilitychange", this.onVisibility);
    for (const layer of [...this.layers.values(), ...this.fading]) layer.stop();
    this.layers.clear();
    this.fading.clear();
    this.master?.disconnect();
    this.limiter?.disconnect();
    this.analyser?.disconnect();
    const ctx = this.ctx as (BaseAudioContext & { close?: () => Promise<void> }) | null;
    if (ctx && typeof ctx.close === "function" && ctx.state !== "closed") ctx.close().catch(noop);
    this.ctx = this.master = this.limiter = this.analyser = null;
    this.noiseBuffers = {};
  }

  // ----- used by Kit -----

  /** A shared noise buffer, made the first time it is needed. */
  noise(kind: NoiseKind): AudioBuffer {
    return (this.noiseBuffers[kind] ??= makeNoise(this.ctx!, kind));
  }

  claimVoice(): boolean {
    if (this.voices >= MAX_VOICES) return false;
    this.voices++;
    return true;
  }

  releaseVoice(): void {
    this.voices = Math.max(0, this.voices - 1);
  }

  // ----- internals -----

  private get hidden(): boolean {
    return !!this.visibility?.hidden;
  }

  private onVisibility = () => {
    if (!this._enabled || !this.ctx) return;
    if (this.hidden) this.sleep(false);
    else this.wake();
  };

  /** Creates the context and the master chain on first use. */
  private ensureContext(): BaseAudioContext | null {
    if (this.ctx) return this.ctx;
    if (!this.factory) return null;
    let ctx: BaseAudioContext | null = null;
    try {
      ctx = this.factory();
    } catch (_) {
      ctx = null;
    }
    if (!ctx) {
      this.factory = null;
      return null;
    }
    const t = ctx.currentTime;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0, t);
    // A limiter: fast, hard knee, high ratio, a little under full scale.
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.setValueAtTime(-6, t);
    limiter.knee.setValueAtTime(0, t);
    limiter.ratio.setValueAtTime(20, t);
    limiter.attack.setValueAtTime(0.002, t);
    limiter.release.setValueAtTime(0.2, t);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    master.connect(limiter).connect(analyser).connect(ctx.destination);
    this.ctx = ctx;
    this.master = master;
    this.limiter = limiter;
    this.analyser = analyser;
    this.scratch = new Float32Array(analyser.fftSize);
    return ctx;
  }

  /** Resumes the context, starts the layers and fades the master in. */
  private wake(): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    this.timers.cancel(this.sleepTimer);
    this.sleepTimer = undefined;
    const resumable = ctx as BaseAudioContext & { resume?: () => Promise<void> };
    if (ctx.state === "suspended" && typeof resumable.resume === "function") resumable.resume().catch(noop);
    this.awake = true;
    this.syncLayers();
    glide(this.master.gain, perceptualGain(this.volume), ctx.currentTime, FADE_IN);
  }

  /** Fades the master out, then suspends the context (and drops the layers if switched off). */
  private sleep(teardown: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    this.awake = false;
    glide(this.master.gain, 0, ctx.currentTime, FADE_OUT);
    this.timers.cancel(this.sleepTimer);
    this.sleepTimer = this.timers.after(FADE_OUT * 1000 + 50, () => {
      this.sleepTimer = undefined;
      if (teardown) {
        for (const layer of [...this.layers.values(), ...this.fading]) layer.stop();
        this.layers.clear();
        this.fading.clear();
      }
      const suspendable = ctx as BaseAudioContext & { suspend?: () => Promise<void> };
      if (ctx.state === "running" && typeof suspendable.suspend === "function") suspendable.suspend().catch(noop);
    });
  }

  /** Fades out layers no longer wanted, starts new ones, and rebalances the mix. */
  private syncLayers(): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const now = ctx.currentTime;
    for (const [key, layer] of this.layers) {
      if (this.keys.includes(key)) continue;
      this.layers.delete(key);
      this.fading.add(layer);
      layer.quiet();
      glide(layer.out.gain, 0, now, CROSSFADE);
      this.timers.after(CROSSFADE * 1000 + 100, () => {
        layer.stop();
        this.fading.delete(layer);
      });
    }
    const scale = mixScale(this.keys.length);
    for (const key of this.keys) {
      let layer = this.layers.get(key);
      if (!layer) {
        const out = ctx.createGain();
        out.gain.setValueAtTime(0, now);
        out.connect(this.master);
        layer = new Layer(key, out);
        this.layers.set(key, layer);
        RECIPES[key].build(new Kit(ctx, out, this, layer));
      }
      glide(layer.out.gain, RECIPES[key].level * scale, now, CROSSFADE);
    }
  }
}
