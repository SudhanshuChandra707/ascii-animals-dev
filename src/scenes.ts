/**
 * Scenes: a few animals that belong together, sharing the screen. Pass one's animals to
 * `new AnimalEngine(canvas, { animals: SCENES.pond.animals })` or `engine.setAnimals(...)`.
 *
 * `share` is each animal's population in the mix, as a fraction of what it would be alone (on top
 * of its density knob), so a scene isn't three screens' worth of animals piled up.
 */
import type { AnimalKey } from "./animals";

export interface SceneMember {
  animal: AnimalKey;
  share: number;
}

export interface Scene {
  label: string;
  animals: SceneMember[];
}

export const SCENES = {
  pond: {
    label: "Pond",
    animals: [
      { animal: "koi", share: 0.55 },
      { animal: "frogs", share: 0.45 },
      { animal: "dragonflies", share: 0.5 },
    ],
  },
  night: {
    label: "Night",
    animals: [
      { animal: "fireflies", share: 0.8 },
      { animal: "bats", share: 0.55 },
    ],
  },
  sky: {
    label: "Sky",
    animals: [
      { animal: "cranes", share: 0.6 },
      { animal: "starlings", share: 0.7 },
    ],
  },
  sea: {
    label: "Sea",
    animals: [
      { animal: "jellyfish", share: 0.5 },
      { animal: "whales", share: 0.6 },
      { animal: "minnows", share: 0.55 },
    ],
  },
  shore: {
    label: "Shore",
    animals: [
      { animal: "crabs", share: 0.6 },
      { animal: "penguins", share: 0.6 },
    ],
  },
  garden: {
    label: "Garden",
    animals: [
      { animal: "butterflies", share: 0.65 },
      { animal: "snails", share: 0.6 },
    ],
  },
} satisfies Record<string, Scene>;

export type SceneKey = keyof typeof SCENES;

export const SCENE_KEYS = Object.keys(SCENES) as SceneKey[];
