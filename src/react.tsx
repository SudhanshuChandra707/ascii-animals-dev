"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import type { AnimalKey } from "./animals";
import { AnimalEngine, type EngineStats, type SceneAnimal } from "./engine";
import type { Animal, CursorMode, Tuning } from "./flock";
import type { Theme } from "./renderer";
import type { WeatherKind } from "./weather";

export interface AsciiAnimalsProps {
  className?: string;
  style?: CSSProperties;
  /** A built-in animal by name, or any Animal definition. Ignored while `animals` has any. */
  animal?: AnimalKey | Animal<any>;
  /** Several animals sharing the screen, e.g. SCENES.pond.animals. Compared by value. */
  animals?: readonly SceneAnimal[];
  /** Pins the population. Changing it recreates the engine (the screen refills). */
  count?: number;
  theme?: Theme;
  /**
   * Overrides for the knobs, applied to every animal on screen. Changed keys are applied live with
   * engine.set(); a key that is removed goes back to each animal's default. Switching animals keeps
   * these overrides.
   */
  tuning?: Partial<Tuning>;
  /** Animals drift toward the pointer, shy away from it, or ignore it (the default). */
  cursor?: CursorMode;
  /** 0–2, 1 by default. */
  cursorStrength?: number;
  weather?: WeatherKind;
  /** Trade detail, then density, for frame rate when it runs slow. Off by default. */
  autoQuality?: boolean;
  /** Frame rate, frame time and detail, about twice a second while animating. */
  onStats?: (stats: EngineStats) => void;
  /** Called with each new engine (on mount, and again whenever count changes). */
  onReady?: (engine: AnimalEngine) => void;
}

type Knobs = Record<string, number | boolean>;

const keyOf = (animal: AnimalKey | Animal<any>) => (typeof animal === "string" ? animal : animal.key);

/** A scene by value: its animals' keys, shares and own tuning (Animal definitions by key). */
function sceneKey(animals: readonly SceneAnimal[] | undefined) {
  if (!animals?.length) return "";
  return JSON.stringify(
    animals.map((a) => (typeof a === "object" && "animal" in a && !("update" in a) ? { ...a, animal: keyOf(a.animal) } : keyOf(a as AnimalKey | Animal<any>))),
  );
}

/** Glyphs come from the canvas's font-family, so give it (or a parent) a monospace font. */
export function AsciiAnimals({
  className,
  style,
  animal = "butterflies",
  animals,
  count,
  theme = "light",
  tuning,
  cursor = "off",
  cursorStrength = 1,
  weather = "clear",
  autoQuality = false,
  onStats,
  onReady,
}: AsciiAnimalsProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<AnimalEngine | null>(null);
  /** The overrides the current engine has applied, to diff the next tuning prop against. */
  const appliedRef = useRef<Knobs>({});
  /** The scene the current engine shows ("" for a single animal). */
  const sceneRef = useRef("");
  const onReadyRef = useRef(onReady);
  const onStatsRef = useRef(onStats);
  /** Every prop's latest value, for building a new engine without depending on them. */
  const latestRef = useRef({ animal, animals, theme, cursor, cursorStrength, weather, autoQuality });
  // Compare tuning and scenes by value, so an inline literal doesn't re-apply every render.
  const tuningKey = JSON.stringify(tuning ?? {});
  const scene = sceneKey(animals);

  useEffect(() => {
    onReadyRef.current = onReady;
    onStatsRef.current = onStats;
    latestRef.current = { animal, animals, theme, cursor, cursorStrength, weather, autoQuality };
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const knobs = JSON.parse(tuningKey) as Knobs;
    const p = latestRef.current;
    const engine = new AnimalEngine(canvas, {
      animal: p.animal,
      animals: p.animals?.length ? p.animals : undefined,
      count,
      theme: p.theme,
      tuning: knobs,
      cursor: p.cursor,
      cursorStrength: p.cursorStrength,
      weather: p.weather,
      autoQuality: p.autoQuality,
    });
    engineRef.current = engine;
    appliedRef.current = knobs;
    sceneRef.current = sceneKey(p.animals);
    const stop = engine.on("stats", (s) => onStatsRef.current?.(s));
    onReadyRef.current?.(engine);
    return () => {
      stop();
      engine.destroy();
      if (engineRef.current === engine) engineRef.current = null;
    };
    // The engine is only rebuilt when the population size changes; everything else is applied to
    // the live engine by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const knobs = JSON.parse(tuningKey) as Knobs;
    const list = latestRef.current.animals;
    if (scene) {
      if (sceneRef.current === scene) return;
      // Each animal's own tuning, with the shared overrides under it.
      engine.setAnimals(
        list!.map((a) =>
          typeof a === "object" && "animal" in a && !("update" in a)
            ? { ...a, tuning: { ...knobs, ...a.tuning } }
            : { animal: a as AnimalKey | Animal<any>, tuning: knobs },
        ),
      );
    } else {
      if (!sceneRef.current && engine.animal.key === keyOf(animal)) return;
      engine.setAnimal(animal, knobs);
    }
    sceneRef.current = scene;
    appliedRef.current = knobs;
  }, [animal, scene, tuningKey]);

  useEffect(() => {
    engineRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    engineRef.current?.setCursor(cursor, cursorStrength);
  }, [cursor, cursorStrength]);

  useEffect(() => {
    engineRef.current?.setWeather(weather);
  }, [weather]);

  useEffect(() => {
    if (engineRef.current) engineRef.current.autoQuality = autoQuality;
  }, [autoQuality]);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const next = JSON.parse(tuningKey) as Knobs;
    const applied = appliedRef.current;
    for (const a of engine.animals) {
      for (const [key, value] of Object.entries(next)) {
        if (applied[key] !== value) engine.set(key, value, a.key);
      }
      for (const key of Object.keys(applied)) {
        const fallback = a.defaults[key];
        if (!(key in next) && fallback !== undefined) engine.set(key, fallback, a.key);
      }
    }
    appliedRef.current = next;
  }, [tuningKey]);

  return <canvas ref={canvasRef} aria-hidden="true" className={`ascii-animals ${className ?? ""}`.trim()} style={style} />;
}
