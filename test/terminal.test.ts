/* eslint-disable no-control-regex -- these match the terminal's escape sequences on purpose */
import { describe, expect, it } from "vitest";
import { parseArgs, TERMINAL_PICKS, TerminalScene, xterm256, type TerminalOptions } from "../src/terminal";

const ok = (argv: string[], env = {}) => {
  const o = parseArgs(argv, env);
  if ("error" in o) throw new Error(o.error);
  return o as TerminalOptions;
};
const visible = (frame: string) => frame.replace(/\x1b\[[\d;]*m/g, "");

describe("terminal: command line", () => {
  it("defaults to koi in dark, 30 fps, colours from the environment", () => {
    expect(ok([])).toMatchObject({ pick: "koi", theme: "dark", weather: "clear", fps: 30, once: false, colors: "256" });
    expect(ok([], { COLORTERM: "truecolor" }).colors).toBe("truecolor");
    expect(ok([], { NO_COLOR: "1", COLORTERM: "truecolor" }).colors).toBe("none");
  });

  it("takes an animal or scene by key, singular name, or flag", () => {
    expect(ok(["frogs"]).pick).toBe("frogs");
    expect(ok(["Frog"]).pick).toBe("frogs");
    expect(ok(["butterfly"]).pick).toBe("butterflies");
    expect(ok(["pond"]).pick).toBe("scene:pond");
    expect(ok(["--scene", "sea"]).pick).toBe("scene:sea");
    expect(ok(["--animal=whales"]).pick).toBe("whales");
  });

  it("reads every option, with or without =", () => {
    expect(ok(["--theme", "light", "--weather=snow", "--colors", "none", "--fps", "12", "--count", "5", "--once"])).toMatchObject({
      theme: "light", weather: "snow", colors: "none", fps: 12, count: 5, once: true,
    });
    expect(ok(["-h"]).help).toBe(true);
  });

  it("explains bad input instead of throwing", () => {
    for (const argv of [["--theme", "blue"], ["--fps", "0"], ["--fps"], ["--count", "2.5"], ["unicorns"], ["--weather", "hail"], ["--nope"]]) {
      const o = parseArgs(argv);
      expect("error" in o && o.error.length > 0).toBe(true);
    }
  });
});

describe("terminal: colours", () => {
  it("maps to the nearest of the 256 colours", () => {
    expect(xterm256(0, 0, 0)).toBe(16);
    expect(xterm256(255, 255, 255)).toBe(231);
    expect(xterm256(255, 0, 0)).toBe(196);
    expect(xterm256(128, 128, 128)).toBeGreaterThanOrEqual(232); // a grey, from the ramp
  });
});

describe("terminal: scene", () => {
  it("draws a frame exactly the terminal's size", () => {
    const scene = new TerminalScene("scene:pond", { colors: "none" });
    scene.resize(90, 28);
    scene.step(1);
    const lines = scene.frame(1 / 30).split("\r\n");
    expect(lines).toHaveLength(28);
    expect(lines.every((l) => l.length === 90)).toBe(true);
    expect(lines.join("").trim().length).toBeGreaterThan(30);
  });

  it("uses 24-bit colour escapes, or 256-colour ones, and none when told", () => {
    const scene = new TerminalScene("koi", { colors: "truecolor" });
    scene.resize(60, 20);
    scene.step(0.5);
    const tc = scene.frame(1 / 30);
    expect(tc).toMatch(/\x1b\[48;2;\d+;\d+;\d+m/);
    expect(tc.endsWith("\x1b[0m")).toBe(true);
    expect(visible(tc).split("\r\n").every((l) => l.length === 60)).toBe(true);
    scene.renderer.colors = "256";
    expect(scene.frame(0)).toMatch(/\x1b\[38;5;\d+m/);
    scene.renderer.colors = "none";
    expect(scene.frame(0)).not.toContain("\x1b");
  });

  it("paints the theme's background", () => {
    const scene = new TerminalScene("snails", { theme: "light" });
    scene.resize(40, 10);
    expect(scene.frame(0)).toContain("\x1b[48;2;246;243;236m");
    scene.setTheme("dark");
    expect(scene.frame(0)).toContain("\x1b[48;2;6;7;12m");
  });

  it("switches through every animal and scene, with weather, without trouble", () => {
    const scene = new TerminalScene("koi", { colors: "none", weather: "rain" });
    scene.resize(70, 24);
    for (const pick of TERMINAL_PICKS) {
      scene.setPick(pick);
      scene.step(0.3);
      scene.startle(35, 12);
      scene.step(0.1);
      expect(scene.frame(1 / 30).split("\r\n")).toHaveLength(24);
    }
    expect(TERMINAL_PICKS).toHaveLength(20);
  });

  it("caps a long stall instead of fast-forwarding", () => {
    const scene = new TerminalScene("koi", { colors: "none" });
    scene.resize(40, 12);
    const flock = (scene as unknown as { flocks: { time: number }[] }).flocks[0];
    scene.step(10);
    expect(flock.time).toBeLessThan(0.3);
  });
});
