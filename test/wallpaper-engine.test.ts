import { describe, expect, it } from "vitest";
import { ANIMAL_KEYS, SCENE_KEYS } from "../src";
import { wallpaperEngineProject, wallpaperEngineProperties, type WallpaperEngineProperty } from "../wallpaper/project";
import { choices, DEFAULTS, fromWallpaperEngine, resolveSettings, SETTING_KEYS, wallpaperEngineFps } from "../wallpaper/settings";

describe("Wallpaper Engine user properties", () => {
  it("map every property on the first call (combos as strings, sliders as numbers, bools)", () => {
    const props = {
      schemecolor: { value: "0 0 0" },
      show: { value: "scene:sea" },
      cycle: { value: "30" },
      theme: { value: "dark" },
      weather: { value: "snow" },
      mood: { value: "calm" },
      density: { value: 1.5 },
      speed: { value: 0.8 },
      size: { value: 1.2 },
      detail: { value: 1.1 },
      pointer: { value: "follow" },
      sound: { value: true },
      volume: { value: 0.3 },
      fps: { value: "60" },
      glyphs: { value: "atlas" },
      renderer: { value: "webgl" },
    };
    expect(fromWallpaperEngine(props)).toEqual({
      show: "scene:sea", cycle: 30, theme: "dark", weather: "snow", mood: "calm", density: 1.5, speed: 0.8, size: 1.2,
      detail: 1.1, pointer: "follow", sound: true, volume: 0.3, fps: 60, glyphs: "atlas", renderer: "webgl",
    });
  });

  it("take a partial update as just those keys, so the rest stay as they are", () => {
    expect(fromWallpaperEngine({ mood: { value: "swarm" } })).toEqual({ mood: "swarm" });
    expect(fromWallpaperEngine({ fps: { value: "0" }, cycle: { value: "0" } })).toEqual({ fps: 0, cycle: 0 });
    const now = { ...DEFAULTS, theme: "light" as const, speed: 2 };
    expect(resolveSettings(fromWallpaperEngine({ volume: { value: 0.9 } }), now)).toEqual({ ...now, volume: 0.9 });
  });

  it("clamp sliders, and drop unreadable values, unknown keys and malformed entries", () => {
    expect(fromWallpaperEngine({ density: { value: 50 }, volume: { value: -2 } })).toEqual({ density: 3, volume: 0 });
    expect(fromWallpaperEngine({ theme: { value: "pink" }, show: { value: "scene:moon" }, sound: { value: "loud" }, speed: { value: "fast" } })).toEqual({});
    expect(fromWallpaperEngine({ mood: undefined, size: {}, other: { value: 1 } })).toEqual({});
    expect(fromWallpaperEngine(null)).toEqual({});
    expect(fromWallpaperEngine(undefined)).toEqual({});
  });

  it("read the general properties' frame limit", () => {
    expect(wallpaperEngineFps({ fps: 25 })).toBe(25);
    expect(wallpaperEngineFps({ fps: 0 })).toBeNull();
    expect(wallpaperEngineFps({ fps: "30" })).toBeNull();
    expect(wallpaperEngineFps({ graphicsquality: 1 })).toBeNull();
    expect(wallpaperEngineFps(null)).toBeNull();
  });
});

describe("the Wallpaper Engine project", () => {
  const project = wallpaperEngineProject();
  const props = project.general.properties;

  it("is a web wallpaper with a title, description, tags and a preview, and survives JSON", () => {
    expect(project).toMatchObject({ type: "web", file: "index.html", preview: "preview.jpg", title: "ascii zoo" });
    expect(project.description.length).toBeGreaterThan(40);
    expect(project.tags.length).toBeGreaterThan(0);
    expect(JSON.parse(JSON.stringify(project))).toEqual(project);
  });

  it("declares every setting under its own name, plus Wallpaper Engine's scheme colour", () => {
    expect(Object.keys(props).sort()).toEqual([...SETTING_KEYS, "schemecolor"].sort());
  });

  it("offers every scene and animal as a show", () => {
    const show = props.show as Extract<WallpaperEngineProperty, { type: "combo" }>;
    const values = show.options.map((o) => o.value);
    for (const k of SCENE_KEYS) expect(values).toContain(`scene:${k}`);
    for (const k of ANIMAL_KEYS) expect(values).toContain(k);
    expect(values).toEqual(choices().shows.map((s) => s.value));
  });

  it("has the defaults as its values, and every combo value is one the settings take", () => {
    for (const key of SETTING_KEYS) {
      const p = props[key];
      const fromWe = fromWallpaperEngine({ [key]: { value: p.value } });
      expect(fromWe[key], key).toBe(DEFAULTS[key]);
      if (p.type === "combo") {
        expect(p.options.map((o) => o.value), key).toContain(p.value);
        for (const o of p.options) expect(fromWallpaperEngine({ [key]: { value: o.value } })[key], `${key}=${o.value}`).toBeDefined();
        expect(p.options.every((o) => o.label.length > 0)).toBe(true);
      }
    }
  });

  it("has sliders matching the limits, with fractional steps", () => {
    const { limits } = choices();
    for (const key of ["density", "speed", "size", "detail", "volume"] as const) {
      const p = props[key];
      expect(p.type, key).toBe("slider");
      if (p.type !== "slider") continue;
      expect([p.min, p.max], key).toEqual(limits[key]);
      expect(p.fraction).toBe(true);
      expect(p.step).toBeGreaterThan(0);
      expect(p.precision).toBe(2);
    }
    expect(props.sound.type).toBe("bool");
    expect(props.volume.condition).toBe("sound.value == true");
  });

  it("orders the properties in groups, with no two in the same place and a label on each", () => {
    const list = Object.values(props);
    const orders = list.map((p) => p.order);
    expect(new Set(orders).size).toBe(orders.length);
    expect(list.every((p) => p.text.length > 0)).toBe(true);
    const byOrder = Object.entries(props).sort((a, b) => a[1].order - b[1].order).map(([k]) => k);
    expect(byOrder.slice(0, 3)).toEqual(["schemecolor", "show", "cycle"]);
    expect(byOrder.indexOf("sound")).toBeLessThan(byOrder.indexOf("volume"));
  });

  it("is made fresh each time (no shared state between calls)", () => {
    const a = wallpaperEngineProperties();
    (a.show as { value: string }).value = "koi";
    expect(wallpaperEngineProperties().show.value).toBe("cycle:scenes");
  });
});
