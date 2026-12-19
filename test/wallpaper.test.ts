import { describe, expect, it } from "vitest";
import { wallpaperOptions, weatherFor } from "../wallpaper";

describe("wallpaper options", () => {
  it("cycles through the scenes every 10 minutes by default, at 30 fps on the clock theme", () => {
    const o = wallpaperOptions("");
    expect(o.shows).toEqual(["scene:pond", "scene:night", "scene:sky", "scene:sea", "scene:shore", "scene:garden"]);
    expect(o).toMatchObject({ cycleMinutes: 10, theme: "clock", weather: "clear", fps: 30, pointer: "off", glyphs: "auto" });
    expect(o.density).toBeNaN();
  });

  it("shows one scene or animal, or cycles animals or everything", () => {
    expect(wallpaperOptions("?scene=sea").shows).toEqual(["scene:sea"]);
    expect(wallpaperOptions("?animal=koi").shows).toEqual(["koi"]);
    expect(wallpaperOptions("?play=animals").shows).toHaveLength(14);
    expect(wallpaperOptions("?play=all").shows).toHaveLength(20);
  });

  it("reads every option, clamped, and ignores junk", () => {
    expect(wallpaperOptions("?cycle=2&theme=light&weather=mix&fps=0&pointer=follow&density=9&detail=0.1&glyphs=atlas")).toMatchObject({
      cycleMinutes: 2, theme: "light", weather: "mix", fps: 0, pointer: "follow", density: 4, detail: 0.5, glyphs: "atlas",
    });
    const junk = wallpaperOptions("?scene=moon&animal=dragon&theme=pink&weather=hail&fps=lots&cycle=&pointer=chase");
    expect(junk.shows).toHaveLength(6);
    expect(junk).toMatchObject({ theme: "clock", weather: "clear", fps: 30, cycleMinutes: 10, pointer: "off" });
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
