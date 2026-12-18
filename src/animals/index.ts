import type { Animal } from "../flock";
import { bats } from "./bats";
import { butterflies } from "./butterflies";
import { crabs } from "./crabs";
import { cranes } from "./cranes";
import { dragonflies } from "./dragonflies";
import { fireflies } from "./fireflies";
import { frogs } from "./frogs";
import { jellyfish } from "./jellyfish";
import { koi } from "./koi";
import { minnows } from "./minnows";
import { penguins } from "./penguins";
import { snails } from "./snails";
import { starlings } from "./starlings";
import { whales } from "./whales";

/** Every animal, in the order the choices show them. */
export const ANIMALS = {
  butterflies,
  koi,
  jellyfish,
  dragonflies,
  frogs,
  cranes,
  crabs,
  fireflies,
  bats,
  minnows,
  whales,
  snails,
  penguins,
  starlings,
} satisfies Record<string, Animal<any>>;

export type AnimalKey = keyof typeof ANIMALS;

export const ANIMAL_KEYS = Object.keys(ANIMALS) as AnimalKey[];
