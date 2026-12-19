import { describe, expect, it } from "vitest";
import { greetingFor, themeAt } from "../ui";

const at = (h: number, m = 0) => new Date(2026, 11, 19, h, m);

describe("clock theme", () => {
  it("is paper by day and ink at night", () => {
    expect(themeAt(at(6, 59))).toBe("dark");
    expect(themeAt(at(7))).toBe("light");
    expect(themeAt(at(12))).toBe("light");
    expect(themeAt(at(18, 59))).toBe("light");
    expect(themeAt(at(19))).toBe("dark");
    expect(themeAt(at(0))).toBe("dark");
  });
});

describe("greeting", () => {
  it("greets by the time of day, with or without a name", () => {
    expect(greetingFor("Ada", at(9))).toBe("Good morning, Ada");
    expect(greetingFor("", at(14))).toBe("Good afternoon");
    expect(greetingFor(" Ada ", at(23))).toBe("Still up, Ada?");
  });
});
