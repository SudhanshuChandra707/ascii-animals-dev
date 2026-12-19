import { describe, expect, it } from "vitest";
import { ANIMALS } from "../src/animals";
import { Hold } from "../phone/hold";
import { DEFAULT_SETTINGS, loadSettings, saveSettings, showsFor, tuningFor } from "../phone/settings";

describe("touch and hold", () => {
  it("opens after 2 s held still, not before", () => {
    const h = new Hold(2000, 24);
    h.down(10, 10, 1000);
    expect(h.tick(2999)).toBe(false);
    expect(h.progress(2000)).toBeCloseTo(0.5);
    expect(h.tick(3000)).toBe(true);
    expect(h.state).toBe("done");
    expect(h.tick(3100)).toBe(false); // completes once
  });

  it("is dropped by lifting early or moving away, but not by a small wobble", () => {
    const h = new Hold(2000, 24);
    h.down(10, 10, 0);
    h.up();
    expect(h.tick(5000)).toBe(false);
    h.down(10, 10, 0);
    h.move(20, 25); // 18 px: a wobble
    expect(h.tick(2000)).toBe(true);
    h.reset();
    h.down(10, 10, 0);
    h.move(50, 10); // 40 px: a swipe
    expect(h.state).toBe("idle");
    expect(h.tick(2500)).toBe(false);
    expect(h.progress(2500)).toBe(0);
  });
});

describe("phone settings", () => {
  it("start from the defaults and keep only valid saved values", () => {
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings("not json")).toEqual(DEFAULT_SETTINGS);
    const s = loadSettings(JSON.stringify({ show: "scene:pond", cycle: 30, theme: "light", density: 2, fps: 15, touch: "follow", sound: true, awake: false }));
    expect(s).toMatchObject({ show: "scene:pond", cycle: 30, theme: "light", density: 2, fps: 15, touch: "follow", sound: true, awake: false });
    const junk = loadSettings(JSON.stringify({ show: "scene:moon", cycle: 7, theme: "pink", density: 99, fps: 1000, touch: "chase", sound: "yes", __proto__: { x: 1 } }));
    expect(junk).toEqual(DEFAULT_SETTINGS);
  });

  it("save only what differs, and round-trip", () => {
    expect(saveSettings(DEFAULT_SETTINGS)).toBe("{}");
    const s = { ...DEFAULT_SETTINGS, mood: "calm" as const, speed: 1.5 };
    expect(JSON.parse(saveSettings(s))).toEqual({ mood: "calm", speed: 1.5 });
    expect(loadSettings(saveSettings(s))).toEqual(s);
  });

  it("turn a show into the list it goes through", () => {
    expect(showsFor("cycle:scenes")).toHaveLength(6);
    expect(showsFor("cycle:animals")).toHaveLength(14);
    expect(showsFor("cycle:all")).toHaveLength(20);
    expect(showsFor("koi")).toEqual(["koi"]);
    expect(showsFor("scene:sea")).toEqual(["scene:sea"]);
  });

  it("tune each animal from its own defaults, the mood and the multipliers", () => {
    const koi = ANIMALS.koi;
    const plain = tuningFor(koi, DEFAULT_SETTINGS);
    expect(plain).toMatchObject({ density: koi.defaults.density, speed: koi.defaults.speed, size: koi.defaults.size, detail: 1.1 });
    const twice = tuningFor(koi, { ...DEFAULT_SETTINGS, density: 2, speed: 0.5 });
    expect(twice.density).toBeCloseTo(koi.defaults.density * 2);
    expect(twice.speed).toBeCloseTo(koi.defaults.speed * 0.5);
    const swarm = tuningFor(koi, { ...DEFAULT_SETTINGS, mood: "swarm" });
    expect(swarm.density!).toBeGreaterThan(koi.defaults.density * 1.5);
    let n = 0;
    const seeded = () => ((n = (n * 9301 + 49297) % 233280) / 233280);
    const dice = tuningFor(koi, { ...DEFAULT_SETTINGS, mood: "dice" }, seeded);
    expect(dice).not.toEqual(plain);
  });
});
