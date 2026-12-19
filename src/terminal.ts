/**
 * The animals in a terminal: the same flocks and the same cells as on the canvas, printed with
 * ANSI colours. No I/O here (see cli.ts for that), so it runs and tests anywhere.
 *
 *   TerminalRenderer  turns the cells into one frame of text: a solid cell is its glyph on a
 *                     block of colour, a soft one a bare glyph, a trail grain a `.` or `:`
 *   TerminalScene     the flocks of an animal or a scene, weather and theme, stepped at a
 *                     fixed rate and sized to the terminal
 *   parseArgs         the command line
 *
 * Terminal cells are about twice as tall as wide, so each stands for 7 × 14 px of the world:
 * the animals keep their proportions and come out about as many cells across as on the canvas.
 */
import { ANIMAL_KEYS, ANIMALS, type AnimalKey } from "./animals";
import { Flock, type Animal, type Tuning } from "./flock";
import { CellRenderer, type Theme } from "./renderer";
import { SCENE_KEYS, SCENES, type SceneKey } from "./scenes";
import { Weather, type WeatherKind } from "./weather";

/** 24-bit colour, the 256-colour palette, or none (glyphs only, e.g. for NO_COLOR or a file). */
export type ColorMode = "truecolor" | "256" | "none";

/** World px per terminal cell. */
export const CELL_W = 7;
export const CELL_H = 14;

const STEP = 1 / 60;
/** Trail grains: below this the field doesn't show; above `HEAVY` it shows as `:`. */
const GRAIN = 0.12;
const HEAVY = 0.6;

const ESC = "\x1b[";

/** Nearest colour in the xterm 256-colour palette (its 6×6×6 cube or its grey ramp). */
export function xterm256(r: number, g: number, b: number) {
  const level = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  const lr = level(r);
  const lg = level(g);
  const lb = level(b);
  const steps = [0, 95, 135, 175, 215, 255];
  const cube = 16 + 36 * lr + 6 * lg + lb;
  const cubeErr = (steps[lr] - r) ** 2 + (steps[lg] - g) ** 2 + (steps[lb] - b) ** 2;
  const grey = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
  const gv = 8 + grey * 10;
  const greyErr = (gv - r) ** 2 + (gv - g) ** 2 + (gv - b) ** 2;
  return greyErr < cubeErr ? 232 + grey : cube;
}

export class TerminalRenderer extends CellRenderer {
  colors: ColorMode = "truecolor";

  /** The escape that sets the foreground (fg) or background to a packed 0xRRGGBB. */
  private sgr(packed: number, fg: boolean) {
    const r = packed >>> 16;
    const g = (packed >>> 8) & 255;
    const b = packed & 255;
    if (this.colors === "256") return `${ESC}${fg ? 38 : 48};5;${xterm256(r, g, b)}m`;
    return `${ESC}${fg ? 38 : 48};2;${r};${g};${b}m`;
  }

  /**
   * The last draw() as text: one line per row of cells, joined by "\r\n", each exactly `cols`
   * wide. With colour it ends by resetting the colours; it doesn't move the cursor.
   */
  frame() {
    const { cols, rows, cellFlag, cellFill, cellColor, cellGlyph, colors } = this;
    const fields = [...this.overlays.map((o) => o.layer), ...this.layers];
    const [br, bgc, bb] = this.palette.background;
    const paper = (br << 16) | (bgc << 8) | bb;
    const out: string[] = [];
    let fg = -1;
    let bg = -1;
    const colour = (f: number, b: number) => {
      if (colors === "none") return;
      if (b !== bg) {
        out.push(this.sgr(b, false));
        bg = b;
      }
      if (f !== fg) {
        out.push(this.sgr(f, true));
        fg = f;
      }
    };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const flag = cellFlag[i];
        if (flag === 1) {
          colour(cellColor[i], cellFill[i]);
          out.push(String.fromCharCode(cellGlyph[i]));
          continue;
        }
        if (flag === 2) {
          colour(cellColor[i], paper);
          out.push(String.fromCharCode(cellGlyph[i]));
          continue;
        }
        // An empty cell: the strongest trail under it, if any shows.
        let best = GRAIN;
        let field = -1;
        for (let k = 0; k < fields.length; k++) {
          const e = fields[k].energy[i];
          if (e > best) {
            best = e;
            field = k;
          }
        }
        if (field < 0) {
          // Keep the colour as it is if it's already right: fewer escapes.
          colour(fg < 0 ? paper : fg, paper);
          out.push(" ");
          continue;
        }
        const [tr, tg, tb] = fields[field].trailRGB;
        const a = Math.min(1, best * 1.4) * this.palette.trailAlpha;
        colour(this.mix(tr, tg, tb, a), paper);
        out.push(best > HEAVY ? ":" : ".");
      }
      if (r < rows - 1) out.push("\r\n");
    }
    if (colors !== "none") out.push(`${ESC}0m`);
    return out.join("");
  }

  /** A colour at `alpha` over the background, packed. */
  private mix(r: number, g: number, b: number, alpha: number) {
    const [br, bg, bb] = this.palette.background;
    const m = (v: number, w: number) => Math.round(w + (v - w) * alpha) & 255;
    return (m(r, br) << 16) | (m(g, bg) << 8) | m(b, bb);
  }
}

/** What's on screen: an animal, or a scene by name. */
export type TerminalPick = AnimalKey | `scene:${SceneKey}`;

/** Every pick in order: the animals, then the scenes. */
export const TERMINAL_PICKS: TerminalPick[] = [...ANIMAL_KEYS, ...SCENE_KEYS.map((k) => `scene:${k}` as const)];

export function pickLabel(pick: TerminalPick) {
  return pick.startsWith("scene:") ? SCENES[pick.slice(6) as SceneKey].label : ANIMALS[pick as AnimalKey].label;
}

/**
 * The flocks of an animal or a scene sized to a terminal, with weather and a theme. step() moves
 * them on by real time at a fixed 60 Hz; frame() draws and returns the text.
 */
export class TerminalScene {
  readonly renderer: TerminalRenderer;
  private flocks: Flock<any>[] = [];
  private acc = 0;
  private weather = new Weather();
  private cols = 0;
  private rows = 0;

  /** Pins each animal's population (times its share in a scene). */
  private count?: number;

  constructor(
    public pick: TerminalPick,
    { theme = "dark", weather = "clear", colors = "truecolor", count }: { theme?: Theme; weather?: WeatherKind; colors?: ColorMode; count?: number } = {},
  ) {
    this.count = count;
    this.renderer = new TerminalRenderer({ ...ANIMALS.butterflies.defaults } as Tuning);
    this.renderer.colors = colors;
    this.renderer.setTheme(theme);
    this.renderer.addOverlay(this.weather);
    this.weather.set(weather);
    this.setPick(pick);
  }

  get theme(): Theme {
    return this.renderer.pen.theme;
  }

  get weatherKind() {
    return this.weather.kind;
  }

  setTheme(theme: Theme) {
    this.renderer.setTheme(theme);
  }

  setWeather(kind: WeatherKind) {
    this.weather.set(kind);
  }

  /** Show an animal or a scene; it fills the screen at once. */
  setPick(pick: TerminalPick) {
    this.pick = pick;
    const scene = pick.startsWith("scene:") ? SCENES[pick.slice(6) as SceneKey] : null;
    const members = scene ? scene.animals : [{ animal: pick as AnimalKey, share: 1 }];
    const list = members.map(({ animal: key, share }) => {
      const animal: Animal<any> = ANIMALS[key];
      const tuning = { ...animal.defaults } as Tuning;
      const count = this.count === undefined ? undefined : Math.max(1, Math.round(this.count * share));
      const flock = new Flock(animal, tuning, count);
      flock.densityScale = share;
      return { animal, tuning, flock };
    });
    // One cell grid: the first animal's grid knob for all (detail doesn't apply here).
    this.flocks = list.map((m) => m.flock);
    this.renderer.setAnimals(list);
    if (this.cols) this.flocks.forEach((f) => f.resize(this.cols * CELL_W, this.rows * CELL_H));
  }

  /** Fit the terminal: cols × rows cells. */
  resize(cols: number, rows: number) {
    cols = Math.max(1, Math.floor(cols));
    rows = Math.max(1, Math.floor(rows));
    this.cols = cols;
    this.rows = rows;
    this.renderer.resizeCells(cols, rows, CELL_W, CELL_H);
    for (const f of this.flocks) f.resize(cols * CELL_W, rows * CELL_H);
  }

  /** Move on by `seconds` (capped, so a stall doesn't fast-forward). */
  step(seconds: number) {
    this.acc += Math.min(seconds, 0.25);
    while (this.acc >= STEP) {
      for (const f of this.flocks) f.step(STEP);
      this.acc -= STEP;
    }
  }

  /** Startle everyone near a cell (col, row), as a click does on the page. */
  startle(col: number, row: number) {
    for (const f of this.flocks) f.startle((col + 0.5) * CELL_W, (row + 0.5) * CELL_H);
  }

  /** Draw (spreading the trails by dt, s) and return the frame's text. */
  frame(dt: number) {
    this.renderer.draw(this.flocks, dt);
    return this.renderer.frame();
  }
}

export interface TerminalOptions {
  pick: TerminalPick;
  theme: Theme;
  weather: WeatherKind;
  colors: ColorMode;
  fps: number;
  count?: number;
  /** Print one frame (after a few seconds of simulation) and exit, e.g. into a file. */
  once: boolean;
  help: boolean;
}

export const TERMINAL_HELP = `ascii-animals: animals drawn as ASCII, in your terminal.

  ascii-animals [animal or scene] [options]

  animals  ${ANIMAL_KEYS.join(", ")}
  scenes   ${SCENE_KEYS.join(", ")}

  --theme dark|light     dark (default) or light (paper)
  --weather rain|snow    rain or snow under the animals
  --colors truecolor|256|none
                         default: truecolor if COLORTERM says so, else 256; none with NO_COLOR
  --fps N                frames per second (default 30)
  --count N              how many of each (default: sized to the terminal)
  --once                 print one frame and exit (also what happens when not on a terminal)
  -h, --help             this

  keys: n / →  next   p / ←  previous   t  theme   w  weather   space  pause   q  quit
`;

/** The command line (without node and the script), with the environment for colour defaults. */
export function parseArgs(argv: readonly string[], env: Record<string, string | undefined> = {}): TerminalOptions | { error: string } {
  const truecolor = /truecolor|24bit/i.test(env.COLORTERM ?? "");
  const o: TerminalOptions = {
    pick: "koi",
    theme: "dark",
    weather: "clear",
    colors: "NO_COLOR" in env && env.NO_COLOR !== undefined ? "none" : truecolor ? "truecolor" : "256",
    fps: 30,
    once: false,
    help: false,
  };
  const value = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("-")) throw new Error(`${flag} needs a value`);
    return v;
  };
  try {
    for (let i = 0; i < argv.length; i++) {
      let a = argv[i];
      let inline: string | undefined;
      if (a.startsWith("--") && a.includes("=")) [a, inline] = [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)];
      const next = () => (inline !== undefined ? inline : value(i++, a));
      if (a === "-h" || a === "--help") o.help = true;
      else if (a === "--once") o.once = true;
      else if (a === "--theme") {
        const v = next();
        if (v !== "dark" && v !== "light") return { error: `--theme: dark or light, not "${v}"` };
        o.theme = v;
      } else if (a === "--weather") {
        const v = next();
        if (v !== "clear" && v !== "rain" && v !== "snow") return { error: `--weather: clear, rain or snow, not "${v}"` };
        o.weather = v;
      } else if (a === "--colors" || a === "--colours") {
        const v = next();
        if (v !== "truecolor" && v !== "256" && v !== "none") return { error: `--colors: truecolor, 256 or none, not "${v}"` };
        o.colors = v;
      } else if (a === "--fps") {
        const v = Number(next());
        if (!(v >= 1 && v <= 120)) return { error: "--fps: a number from 1 to 120" };
        o.fps = v;
      } else if (a === "--count") {
        const v = Number(next());
        if (!(Number.isInteger(v) && v >= 1)) return { error: "--count: a whole number, 1 or more" };
        o.count = v;
      } else if (a === "--animal" || a === "--scene" || !a.startsWith("-")) {
        const v = a.startsWith("-") ? next() : a;
        const key = v.toLowerCase();
        const pick = (key in ANIMALS ? key : key in SCENES ? `scene:${key}` : singular(key)) as TerminalPick | null;
        if (!pick) return { error: `no animal or scene called "${v}" (try --help)` };
        o.pick = pick;
      } else return { error: `unknown option ${a} (try --help)` };
    }
  } catch (e) {
    return { error: (e as Error).message };
  }
  return o;
}

/** "frog" for frogs, "butterfly" for butterflies: the singular names people type. */
function singular(key: string): TerminalPick | null {
  for (const k of ANIMAL_KEYS) {
    if (ANIMALS[k].label.toLowerCase() === key) return k;
  }
  return null;
}
