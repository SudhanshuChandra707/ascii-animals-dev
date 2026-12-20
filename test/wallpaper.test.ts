import { describe, expect, it } from "vitest";
import { ANIMAL_KEYS, ANIMALS, SCENE_KEYS } from "../src";
import { weatherFor } from "../wallpaper";
import {
  changedKeys,
  choices,
  DEFAULTS,
  effectiveFps,
  resolveSettings,
  SETTING_KEYS,
  settingsFromQuery,
  settingsToQuery,
  showsOf,
  tuningOf,
  type AsciiZooSettings,
} from "../wallpaper/settings";

describe("wallpaper settings from the URL", () => {
  it("cycle through the scenes every 10 minutes by default, at 30 fps on the clock theme, silent", () => {
    const s = settingsFromQuery("");
    expect(s).toEqual(DEFAULTS);
    expect(s).toMatchObject({ show: "cycle:scenes", cycle: 10, theme: "clock", weather: "clear", mood: "normal", fps: 30, pointer: "off", glyphs: "auto", renderer: "canvas", sound: false, volume: 0.5 });
    expect(showsOf(s.show)).toEqual(["scene:pond", "scene:night", "scene:sky", "scene:sea", "scene:shore", "scene:garden"]);
  });

  it("still read the old names: scene=, animal=, play=", () => {
    expect(settingsFromQuery("?scene=sea").show).toBe("scene:sea");
    expect(settingsFromQuery("?animal=koi").show).toBe("koi");
    expect(settingsFromQuery("?play=animals").show).toBe("cycle:animals");
    expect(settingsFromQuery("?play=all").show).toBe("cycle:all");
    expect(showsOf(settingsFromQuery("?play=animals").show)).toHaveLength(14);
    expect(showsOf(settingsFromQuery("?play=all").show)).toHaveLength(20);
    // scene= wins over animal=, and both over play=.
    expect(settingsFromQuery("?animal=koi&scene=night&play=all").show).toBe("scene:night");
    expect(settingsFromQuery("?animal=koi&play=all").show).toBe("koi");
  });

  it("read show= over the old names", () => {
    expect(settingsFromQuery("?show=scene:garden&scene=sea").show).toBe("scene:garden");
    expect(settingsFromQuery("?show=whales").show).toBe("whales");
    expect(settingsFromQuery("?show=cycle:all").show).toBe("cycle:all");
    // An unknown show falls back to the old names, then the default.
    expect(settingsFromQuery("?show=scene:moon&animal=bats").show).toBe("bats");
    expect(settingsFromQuery("?show=dragons").show).toBe("cycle:scenes");
  });

  it("read every old option, clamped, and ignore junk", () => {
    expect(settingsFromQuery("?cycle=2&theme=light&weather=mix&fps=0&pointer=follow&density=9&detail=0.1&glyphs=atlas")).toMatchObject({
      cycle: 2, theme: "light", weather: "mix", fps: 0, pointer: "follow", density: 3, detail: 0.7, glyphs: "atlas",
    });
    const junk = settingsFromQuery("?scene=moon&animal=dragon&theme=pink&weather=hail&fps=lots&cycle=&pointer=chase&density=&play=some");
    expect(junk).toEqual(DEFAULTS);
    expect(settingsFromQuery("?scene=pond:x&animal=scene:pond").show).toBe("cycle:scenes");
  });

  it("read the new ones: mood, speed, size, renderer, sound, volume", () => {
    expect(settingsFromQuery("?mood=calm&speed=1.5&size=0.75&renderer=webgl&sound=1&volume=0.2")).toMatchObject({
      mood: "calm", speed: 1.5, size: 0.75, renderer: "webgl", sound: true, volume: 0.2,
    });
    for (const on of ["true", "on", "yes", "1"]) expect(settingsFromQuery(`?sound=${on}`).sound).toBe(true);
    for (const off of ["false", "off", "no", "0"]) expect(settingsFromQuery(`?sound=${off}&volume=7`)).toMatchObject({ sound: false, volume: 1 });
    expect(settingsFromQuery("?sound=maybe&mood=angry&renderer=vulkan&speed=-3&size=99")).toMatchObject({
      sound: false, mood: "normal", renderer: "canvas", speed: 0.3, size: 2,
    });
  });

  it("round-trip through a query that holds only what differs", () => {
    expect(settingsToQuery(DEFAULTS)).toBe("");
    const s: AsciiZooSettings = { ...DEFAULTS, show: "scene:night", mood: "dice", speed: 1.25, renderer: "webgl", sound: true, fps: 60, cycle: 0 };
    const q = settingsToQuery(s);
    expect(new URLSearchParams(q).get("show")).toBe("scene:night");
    expect(q).not.toContain("theme");
    expect(settingsFromQuery(`?${q}`)).toEqual(s);
  });
});

describe("applying a change", () => {
  it("check and clamp every value, keep the rest, ignore unknown keys and junk", () => {
    const s = resolveSettings({ density: 10, speed: 0, size: "1.5", detail: 1.2, volume: -1, fps: 59.6, cycle: 99999, nonsense: 1 });
    expect(s).toMatchObject({ density: 3, speed: 0.3, size: 1.5, detail: 1.2, volume: 0, fps: 60, cycle: 24 * 60 });
    expect(s).not.toHaveProperty("nonsense");
    const base = { ...DEFAULTS, theme: "dark" as const, mood: "swarm" as const };
    expect(resolveSettings({ theme: "pink", mood: 3, show: "scene:moon", sound: "loud", density: NaN, speed: Infinity, pointer: null }, base)).toEqual(base);
    expect(resolveSettings(null, base)).toEqual(base);
    expect(resolveSettings([1, 2], base)).toEqual(base);
    expect(resolveSettings("theme=dark")).toEqual(DEFAULTS);
  });

  it("take every value each setting allows", () => {
    const c = choices();
    for (const { value } of c.shows) expect(resolveSettings({ show: value }).show).toBe(value);
    for (const [key, list] of [["theme", c.themes], ["weather", c.weathers], ["mood", c.moods], ["pointer", c.pointers], ["glyphs", c.glyphs], ["renderer", c.renderers]] as const) {
      for (const { value } of list) expect(resolveSettings({ [key]: value })[key]).toBe(value);
    }
    for (const m of c.cycleChoices) expect(resolveSettings({ cycle: m }).cycle).toBe(m);
    for (const f of c.fpsChoices) expect(resolveSettings({ fps: f }).fps).toBe(f);
    expect(resolveSettings({ sound: true }).sound).toBe(true);
  });

  it("don't let a caller change the base or the defaults", () => {
    const base = { ...DEFAULTS };
    resolveSettings({ theme: "dark" }, base);
    expect(base).toEqual(DEFAULTS);
    const c = choices();
    c.defaults.theme = "dark";
    c.limits.density[0] = 0;
    c.themes[0].label = "x";
    expect(choices().defaults.theme).toBe("clock");
    expect(choices().limits.density[0]).toBe(0.3);
    expect(choices().themes[0].label).toBe("Day & night");
  });

  it("list what changed", () => {
    expect(changedKeys(DEFAULTS, DEFAULTS)).toEqual([]);
    expect(changedKeys(DEFAULTS, { ...DEFAULTS, mood: "calm", fps: 60 })).toEqual(["mood", "fps"]);
  });
});

describe("the choices a host's menu offers", () => {
  it("list every scene and animal, grouped, after the cycles", () => {
    const { shows } = choices();
    expect(shows.slice(0, 3).map((s) => s.value)).toEqual(["cycle:scenes", "cycle:animals", "cycle:all"]);
    expect(shows.filter((s) => s.group === "scene").map((s) => s.value)).toEqual(SCENE_KEYS.map((k) => `scene:${k}`));
    expect(shows.filter((s) => s.group === "animal").map((s) => s.value)).toEqual(ANIMAL_KEYS);
    expect(shows.find((s) => s.value === "koi")?.label).toBe("Koi");
    expect(shows.every((s) => s.label.length > 0)).toBe(true);
  });

  it("carry the limits, the usual cycles and frame rates, and the defaults", () => {
    const c = choices();
    expect(c.limits).toEqual({ density: [0.3, 3], speed: [0.3, 2.5], size: [0.5, 2], detail: [0.7, 1.8], volume: [0, 1] });
    expect(c.cycleChoices).toEqual([0, 1, 5, 10, 30, 60]);
    expect(c.fpsChoices).toEqual([15, 30, 60, 0]);
    expect(c.defaults).toEqual(DEFAULTS);
    expect(Object.keys(c.defaults)).toEqual(SETTING_KEYS);
    expect(c.moods.map((m) => m.value)).toEqual(["normal", "calm", "swarm", "slowmo", "dice"]);
  });
});

describe("tuning and frame rate", () => {
  it("tune an animal from its own defaults, the mood and the multipliers", () => {
    const koi = ANIMALS.koi.defaults;
    expect(tuningOf("koi", DEFAULTS)).toMatchObject({ density: koi.density, speed: koi.speed, size: koi.size, detail: 1.3 });
    const t = tuningOf("koi", { ...DEFAULTS, density: 2, speed: 0.5, size: 1.5, detail: 1 });
    expect(t.density).toBeCloseTo(koi.density * 2);
    expect(t.speed).toBeCloseTo(koi.speed * 0.5);
    expect(t.size).toBeCloseTo(koi.size * 1.5);
    expect(t.detail).toBe(1);
    expect(tuningOf("koi", { ...DEFAULTS, mood: "slowmo" }).speed!).toBeLessThan(koi.speed);
  });

  it("cap at the lower of the user's and the host's frame limit (0: none)", () => {
    expect(effectiveFps(30)).toBe(30);
    expect(effectiveFps(30, null)).toBe(30);
    expect(effectiveFps(30, 24)).toBe(24);
    expect(effectiveFps(30, 60)).toBe(30);
    expect(effectiveFps(0, 25)).toBe(25);
    expect(effectiveFps(60, 0)).toBe(60);
    expect(effectiveFps(0, 0)).toBe(0);
  });
});

describe("wallpaper weather", () => {
  it("passes a fixed weather through", () => {
    expect(weatherFor("rain")).toBe("rain");
    expect(weatherFor("clear")).toBe("clear");
  });
  it("mixes in rain and snow now and then", () => {
    expect(weatherFor("mix", () => 0.1)).toBe("clear");
    expect(weatherFor("mix", () => 0.7)).toBe("rain");
    expect(weatherFor("mix", () => 0.95)).toBe("snow");
  });
});
