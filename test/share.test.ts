import { describe, expect, it } from "vitest";
import { decodeView, encodeView, type SharedView } from "../share";
import { ANIMALS } from "../src/animals";
import type { Tuning } from "../src/flock";

const defaults = (k: string): Tuning | undefined =>
  Object.prototype.hasOwnProperty.call(ANIMALS, k) ? ANIMALS[k as keyof typeof ANIMALS].defaults : undefined;
/** As the brief suggests, without the own-property check: decodeView must still be safe. */
const looseDefaults = (k: string): Tuning | undefined => (ANIMALS as Record<string, { defaults: Tuning }>)[k]?.defaults;

describe("share links", () => {
  it("round-trips a single animal", () => {
    const view: SharedView = {
      pick: "koi",
      tweaks: { koi: { speed: 2, density: 1.5, foodRange: 300, corner: true } },
      weather: "rain",
      cursor: "follow",
      cursorStrength: 1.5,
    };
    const q = encodeView(view, defaults);
    expect(q).toBe("animal=koi&weather=rain&cursor=follow&strength=1.5&t=koi.corner:1,koi.density:1.5,koi.foodRange:300,koi.speed:2");
    const back = decodeView(q, defaults)!;
    expect(back.pick).toBe("koi");
    expect(back.weather).toBe("rain");
    expect(back.cursor).toBe("follow");
    expect(back.cursorStrength).toBe(1.5);
    expect({ ...back.tweaks.koi }).toEqual(view.tweaks.koi);
  });

  it("round-trips a scene with tweaks on several animals, keeping only the scene's", () => {
    const view: SharedView = {
      pick: "scene:pond",
      tweaks: {
        koi: { speed: 2, trail: 4 }, // trail 4 is koi's default
        frogs: { hop: 1.25, height: 0.3 },
        dragonflies: { wingbeat: 0.7 },
        whales: { speed: 3 }, // not in the pond
      },
    };
    const q = encodeView(view, defaults);
    expect(q).toBe("scene=pond&t=dragonflies.wingbeat:0.7,frogs.height:0.3,frogs.hop:1.25,koi.speed:2");
    const back = decodeView(`?${q}`, defaults)!;
    expect(back.pick).toBe("scene:pond");
    expect(back.weather).toBeUndefined();
    expect(Object.keys(back.tweaks).sort()).toEqual(["dragonflies", "frogs", "koi"]);
    expect({ ...back.tweaks.frogs }).toEqual({ height: 0.3, hop: 1.25 });
    expect({ ...back.tweaks.koi }).toEqual({ speed: 2 });
    // Also from URLSearchParams.
    expect(decodeView(new URLSearchParams(q), defaults)?.pick).toBe("scene:pond");
  });

  it("omits defaults, rounds away float noise and is stable", () => {
    const d = ANIMALS.butterflies.defaults;
    const a = encodeView({ pick: "butterflies", tweaks: { butterflies: { ...d, speed: 0.1 + 0.2, size: d.size + 1e-9 } } }, defaults);
    expect(a).toBe("animal=butterflies&t=butterflies.speed:0.3");
    const b = encodeView({ pick: "butterflies", tweaks: { butterflies: { speed: 0.30000000000000004 } } }, defaults);
    expect(b).toBe(a);
    expect(encodeView({ pick: "butterflies", tweaks: { butterflies: { ...d } } }, defaults)).toBe("animal=butterflies");
  });

  it("never needs percent-encoding", () => {
    const view: SharedView = {
      pick: "scene:sea",
      tweaks: { jellyfish: { pulseRate: 2.35, sway: -0.5 }, whales: { diveTime: 12.5 }, minnows: { hueShift: -40 } },
      weather: "snow",
      cursor: "avoid",
      cursorStrength: 0.25,
    };
    const q = encodeView(view, defaults);
    expect(q).not.toContain("%");
    expect(q).toMatch(/^[A-Za-z0-9_.:,=&-]+$/);
    // Reads back unchanged through a URL (URLSearchParams.toString() would escape ":" and ",", so
    // the demo must build the link from this string, not through searchParams.set()).
    const url = new URL(`https://example.test/?${q}`);
    expect(url.search).toBe(`?${q}`);
    expect(url.searchParams.get("t")).toBe(q.split("&t=")[1]);
  });

  it("returns null when nothing in the query is shareable", () => {
    expect(decodeView("", defaults)).toBeNull();
    expect(decodeView("?count=60&theme=light", defaults)).toBeNull();
    expect(decodeView("animal=unicorn&weather=hail&cursor=chase", defaults)).toBeNull();
    expect(decodeView("t=nope.speed:2,koi.nope:1", defaults)).toBeNull();
  });

  it("takes weather or cursor alone, with no pick", () => {
    const v = decodeView("weather=snow", defaults)!;
    expect(v.pick).toBe("");
    expect(v.weather).toBe("snow");
    expect(Object.keys(v.tweaks)).toEqual([]);
  });

  it("skips junk without throwing", () => {
    const q =
      "animal=koi&strength=9&cursor=follow&t=" +
      [
        "koi.speed:abc", // not a number
        "koi.speed:1e3", // exponent
        "koi.speed:Infinity",
        "koi.speed:NaN",
        "koi.speed:0x10",
        "koi.corner:2", // not a switch value
        "koi.corner:yes",
        "koi.density:true", // a switch value for a number knob
        "koi.notaknob:1",
        "unicorn.speed:1",
        "koi.speed", // no value
        ":1",
        ".:",
        "koi.:1",
        ".speed:1",
        "koi.size:1.25", // fine
        "koi.corner:true", // fine
      ].join(",");
    const v = decodeView(q, defaults)!;
    expect(v.pick).toBe("koi");
    expect(v.cursor).toBe("follow");
    expect(v.cursorStrength).toBeUndefined();
    expect({ ...v.tweaks.koi }).toEqual({ size: 1.25, corner: true });
    expect(Object.keys(v.tweaks)).toEqual(["koi"]);
  });

  it("caps huge input", () => {
    const many = Array.from({ length: 5000 }, (_, i) => `koi.speed:${(i % 30) / 10 + 0.1}`).join(",");
    const v = decodeView(`animal=koi&t=${many}`, defaults)!;
    expect(v.pick).toBe("koi");
    expect(typeof v.tweaks.koi.speed).toBe("number");
    const giant = "x".repeat(1_000_000);
    expect(() => decodeView(giant, defaults)).not.toThrow();
    expect(decodeView(`t=${giant}`, defaults)).toBeNull();
    expect(decodeView(`t=koi.speed:${"9".repeat(5000)}`, defaults)).toBeNull();
    expect(decodeView(`animal=${"k".repeat(5000)}`, defaults)).toBeNull();
  });

  it("can't pollute prototypes", () => {
    for (const d of [defaults, looseDefaults]) {
      const q =
        "animal=__proto__&t=__proto__.polluted:1,constructor.prototype:1,koi.__proto__:1,koi.constructor:1," +
        "koi.toString:1,koi.hasOwnProperty:1,toString.speed:1,hasOwnProperty.speed:1,koi.speed:2";
      const v = decodeView(q, d)!;
      expect(v.pick).toBe("");
      expect(Object.keys(v.tweaks)).toEqual(["koi"]);
      expect(Object.keys(v.tweaks.koi)).toEqual(["speed"]);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty("polluted");
      expect(Object.getPrototypeOf(v.tweaks)).toBeNull();
      expect(decodeView("scene=__proto__", d)).toBeNull();
      expect(decodeView("scene=constructor", d)).toBeNull();
    }
    // Encoding a view with hostile keys doesn't write them either.
    const hostile = JSON.parse('{"__proto__": {"speed": 2}, "koi": {"__proto__": 1, "constructor": 1, "speed": 2}}');
    expect(encodeView({ pick: "koi", tweaks: hostile }, defaults)).toBe("animal=koi&t=koi.speed:2");
  });

  it("is lenient about switch spelling but strict about type", () => {
    const v = decodeView("t=cranes.foldFlap:true,crabs.corner:0,crabs.speed:1", defaults)!;
    expect(v.tweaks.cranes.foldFlap).toBe(true);
    expect(v.tweaks.crabs.corner).toBe(false);
    expect(v.tweaks.crabs.speed).toBe(1);
  });
});
