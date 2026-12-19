/**
 * Share by link (demo only, not part of the library): the whole view (what's on screen, each
 * animal's tweaks, weather and cursor) as a URL query, so a link reproduces it.
 *
 *   ?scene=pond&weather=rain&cursor=follow&strength=1.5&t=frogs.hop:1.25,koi.density:1.5,koi.speed:2
 *   ?animal=koi&t=koi.foodRange:300,koi.trail:2.5
 *
 * `t` lists only tweaks that differ from the animal's defaults, as `animal.knob:value`, sorted, so
 * the same view always gives the same link. Numbers are rounded to 4 decimals and written plainly
 * (no exponents); switches are 1 or 0. Everything is letters, digits and `. : , - _`, so nothing
 * needs percent-encoding. Decoding takes nothing on trust: unknown animals and knobs, values of the
 * wrong type and anything unreadable are skipped, and it never throws.
 *
 * Pure logic: no DOM, no storage. demo.ts reads location.search and applies the result.
 */
import type { Tuning } from "./src/flock";
import { SCENES } from "./src/scenes";

export type SharedWeather = "clear" | "rain" | "snow";
export type SharedCursor = "off" | "follow" | "avoid";

export interface SharedView {
  /**
   * An animal key, or "scene:" and a scene key. decodeView gives "" when the link names neither
   * (keep whatever is on screen).
   */
  pick: string;
  /** Knob values by animal key, then knob key. */
  tweaks: Record<string, Record<string, number | boolean>>;
  weather?: SharedWeather;
  cursor?: SharedCursor;
  /** 0–2, as the cursor strength slider. */
  cursorStrength?: number;
}

/** Looks up an animal's defaults; undefined for an animal that doesn't exist. */
export type DefaultsOf = (animalKey: string) => Tuning | undefined;

const WEATHERS: readonly SharedWeather[] = ["clear", "rain", "snow"];
const CURSORS: readonly SharedCursor[] = ["off", "follow", "avoid"];

/** Longest query decodeView reads, and the most `t` entries it takes. */
const MAX_QUERY = 4000;
const MAX_T = 2000;
const MAX_ENTRIES = 200;

/** Names that could reach a prototype if used as a key: never accepted. */
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);
/** An animal, scene or knob key. */
const NAME = /^[A-Za-z0-9_-]{1,40}$/;
/** A plain decimal: no exponent, hex, Infinity or spaces. */
const NUMBER = /^-?\d{1,9}(\.\d{1,8})?$/;

const isName = (s: string) => NAME.test(s) && !FORBIDDEN.has(s);
const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Rounded to 4 decimals and written plainly ("0.3", not "0.30000000000000004"); null if unwritable. */
function formatNumber(v: number): string | null {
  if (!Number.isFinite(v) || Math.abs(v) >= 1e9) return null;
  const r = Number(v.toFixed(4));
  return String(r === 0 ? 0 : r); // and never "-0"
}

/** The animals a pick shows, or null if it isn't a known scene (then every tweak is kept). */
function animalsOfPick(pick: string, defaults: DefaultsOf): string[] | null {
  if (pick.startsWith("scene:")) {
    const key = pick.slice(6);
    return own(SCENES, key) ? SCENES[key as keyof typeof SCENES].animals.map((a) => a.animal) : null;
  }
  return isName(pick) && defaults(pick) ? [pick] : null;
}

/**
 * The view as a query string, without the leading "?". Only tweaks that differ from the animal's
 * defaults (after rounding) and, when the pick is known, only for the animals it shows. Weather
 * and cursor are written whenever they're given (even "clear" and "off", so the link overrides
 * the recipient's own saved choice); leave them out to leave them out.
 */
export function encodeView(view: SharedView, defaults: DefaultsOf): string {
  const parts: string[] = [];
  const pick = view.pick;
  if (pick.startsWith("scene:")) {
    if (isName(pick.slice(6))) parts.push(`scene=${pick.slice(6)}`);
  } else if (isName(pick)) {
    parts.push(`animal=${pick}`);
  }
  if (view.weather && WEATHERS.includes(view.weather)) parts.push(`weather=${view.weather}`);
  if (view.cursor && CURSORS.includes(view.cursor)) parts.push(`cursor=${view.cursor}`);
  if (view.cursorStrength !== undefined) {
    const s = formatNumber(Math.min(2, Math.max(0, view.cursorStrength)));
    if (s !== null) parts.push(`strength=${s}`);
  }

  const shown = animalsOfPick(pick, defaults);
  const entries: string[] = [];
  for (const animal of Object.keys(view.tweaks).sort()) {
    if (!isName(animal) || (shown && !shown.includes(animal))) continue;
    const base = defaults(animal);
    if (!base) continue;
    const knobs = view.tweaks[animal];
    for (const key of Object.keys(knobs).sort()) {
      if (!isName(key) || !own(base, key)) continue;
      const value = knobs[key];
      const d = base[key];
      if (typeof value === "boolean" && typeof d === "boolean") {
        if (value !== d) entries.push(`${animal}.${key}:${value ? 1 : 0}`);
      } else if (typeof value === "number" && typeof d === "number") {
        const s = formatNumber(value);
        if (s !== null && Number(s) !== Number(formatNumber(d))) entries.push(`${animal}.${key}:${s}`);
      }
    }
  }
  if (entries.length) parts.push(`t=${entries.join(",")}`);
  return parts.join("&");
}

/** Reads one `t` value: only known animals and knobs, with values of the default's type. */
function decodeTweaks(t: string, defaults: DefaultsOf): Record<string, Record<string, number | boolean>> {
  const tweaks: Record<string, Record<string, number | boolean>> = Object.create(null);
  const entries = t.slice(0, MAX_T).split(",", MAX_ENTRIES);
  for (const entry of entries) {
    const colon = entry.indexOf(":");
    const dot = entry.indexOf(".");
    if (dot < 1 || colon < dot + 2) continue;
    const animal = entry.slice(0, dot);
    const key = entry.slice(dot + 1, colon);
    const raw = entry.slice(colon + 1);
    if (!isName(animal) || !isName(key)) continue;
    const base = defaults(animal);
    if (!base || !own(base, key)) continue;
    const d = base[key];
    let value: number | boolean;
    if (typeof d === "boolean") {
      if (raw === "1" || raw === "true") value = true;
      else if (raw === "0" || raw === "false") value = false;
      else continue;
    } else if (typeof d === "number") {
      if (!NUMBER.test(raw)) continue;
      value = Number(raw);
      if (!Number.isFinite(value)) continue;
    } else {
      continue;
    }
    const knobs = (tweaks[animal] ??= Object.create(null) as Record<string, number | boolean>);
    knobs[key] = value;
  }
  return tweaks;
}

/**
 * The view a link describes, or null if it carries nothing shareable (no tweaks, animal, scene,
 * weather or cursor). Junk is skipped, never thrown on. The records it returns have no prototype,
 * so a knob or animal named like an Object method can't collide with one.
 */
export function decodeView(query: string | URLSearchParams, defaults: DefaultsOf): SharedView | null {
  try {
    const params =
      typeof query === "string" ? new URLSearchParams(query.slice(0, MAX_QUERY).replace(/^\?/, "")) : query;
    const get = (name: string) => {
      const v = params.get(name);
      return v === null ? null : v.slice(0, MAX_T);
    };

    let pick = "";
    const scene = get("scene");
    const animal = get("animal");
    if (scene !== null && isName(scene) && own(SCENES, scene)) pick = `scene:${scene}`;
    else if (animal !== null && isName(animal) && defaults(animal)) pick = animal;

    const view: SharedView = { pick, tweaks: Object.create(null) };
    let shareable = pick !== "";

    const t = get("t");
    if (t !== null) {
      view.tweaks = decodeTweaks(t, defaults);
      shareable ||= Object.keys(view.tweaks).length > 0;
    }

    const weather = get("weather");
    if (WEATHERS.includes(weather as SharedWeather)) {
      view.weather = weather as SharedWeather;
      shareable = true;
    }
    const cursor = get("cursor");
    if (CURSORS.includes(cursor as SharedCursor)) {
      view.cursor = cursor as SharedCursor;
      shareable = true;
    }
    const strength = get("strength");
    if (strength !== null && NUMBER.test(strength)) {
      const s = Number(strength);
      if (Number.isFinite(s) && s >= 0 && s <= 2) {
        view.cursorStrength = s;
        shareable = true;
      }
    }
    return shareable ? view : null;
  } catch {
    return null;
  }
}
