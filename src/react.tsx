"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import type { AnimalKey } from "./animals";
import { AnimalEngine } from "./engine";
import type { Animal, Tuning } from "./flock";
import type { Theme } from "./renderer";

export interface AsciiAnimalsProps {
  className?: string;
  style?: CSSProperties;
  /** A built-in animal by name, or any Animal definition. */
  animal?: AnimalKey | Animal<any>;
  /** Pins the population. Changing it recreates the engine (the screen refills). */
  count?: number;
  theme?: Theme;
  /**
   * Overrides for the animal's knobs. Changed keys are applied live with engine.set(); a key that
   * is removed goes back to the animal's default. Switching animals keeps these overrides.
   */
  tuning?: Partial<Tuning>;
  /** Called with each new engine (on mount, and again whenever count changes). */
  onReady?: (engine: AnimalEngine) => void;
}

type Knobs = Record<string, number | boolean>;

const keyOf = (animal: AnimalKey | Animal<any>) => (typeof animal === "string" ? animal : animal.key);

/** Glyphs come from the canvas's font-family, so give it (or a parent) a monospace font. */
export function AsciiAnimals({
  className,
  style,
  animal = "butterflies",
  count,
  theme = "light",
  tuning,
  onReady,
}: AsciiAnimalsProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<AnimalEngine | null>(null);
  /** The overrides the current engine has applied, to diff the next tuning prop against. */
  const appliedRef = useRef<Knobs>({});
  const onReadyRef = useRef(onReady);
  // Compare tuning by value, so an inline object literal doesn't re-apply every render.
  const tuningKey = JSON.stringify(tuning ?? {});

  useEffect(() => {
    onReadyRef.current = onReady;
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const knobs = JSON.parse(tuningKey) as Knobs;
    const engine = new AnimalEngine(canvas, { animal, count, theme, tuning: knobs });
    engineRef.current = engine;
    appliedRef.current = knobs;
    onReadyRef.current?.(engine);
    return () => {
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
    // The engine is only rebuilt when the population size changes; animal, theme and tuning
    // changes are applied to the live engine by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || engine.animal.key === keyOf(animal)) return;
    const knobs = JSON.parse(tuningKey) as Knobs;
    engine.setAnimal(animal, knobs);
    appliedRef.current = knobs;
  }, [animal, tuningKey]);

  useEffect(() => {
    engineRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const next = JSON.parse(tuningKey) as Knobs;
    const applied = appliedRef.current;
    for (const [key, value] of Object.entries(next)) {
      if (applied[key] !== value) engine.set(key, value);
    }
    for (const key of Object.keys(applied)) {
      const fallback = engine.animal.defaults[key];
      if (!(key in next) && fallback !== undefined) engine.set(key, fallback);
    }
    appliedRef.current = next;
  }, [tuningKey]);

  return <canvas ref={canvasRef} aria-hidden="true" className={`ascii-animals ${className ?? ""}`.trim()} style={style} />;
}
