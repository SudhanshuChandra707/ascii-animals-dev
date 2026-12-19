import { describe, expect, it } from "vitest";
import { ANIMALS } from "../src/animals";
import { SCENE_KEYS, SCENES } from "../src/scenes";

describe("scenes", () => {
  it("has the six scenes with the animals that belong in them", () => {
    const keys = (k: keyof typeof SCENES) => SCENES[k].animals.map((a) => a.animal).sort();
    expect(SCENE_KEYS).toEqual(["pond", "night", "sky", "sea", "shore", "garden"]);
    expect(keys("pond")).toEqual(["dragonflies", "frogs", "koi"]);
    expect(keys("night")).toEqual(["bats", "fireflies"]);
    expect(keys("sky")).toEqual(["cranes", "starlings"]);
    expect(keys("sea")).toEqual(["jellyfish", "minnows", "whales"]);
    expect(keys("shore")).toEqual(["crabs", "penguins"]);
    expect(keys("garden")).toEqual(["butterflies", "snails"]);
  });

  it("only names real animals, each once, thinned out for the mix", () => {
    for (const key of SCENE_KEYS) {
      const animals = SCENES[key].animals.map((a) => a.animal);
      expect(new Set(animals).size).toBe(animals.length);
      for (const { animal, share } of SCENES[key].animals) {
        expect(ANIMALS[animal]).toBeDefined();
        expect(share).toBeGreaterThan(0);
        expect(share).toBeLessThan(1);
      }
    }
  });
});
