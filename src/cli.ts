/**
 * `ascii-zoo` (also `ascii-animals`) on the command line: the animals in your terminal (see terminal.ts).
 *
 *   npx ascii-zoo koi
 *   npx ascii-zoo pond --theme light --weather rain
 *
 * Draws in the terminal's alternate screen at a steady frame rate and puts everything back on the
 * way out (q, Ctrl+C, or the process being stopped). Not on a terminal (piped into a file, say),
 * or with --once, it prints a single frame and exits.
 */
import { parseArgs, pickLabel, TERMINAL_HELP, TERMINAL_PICKS, TerminalScene, type TerminalOptions } from "./terminal";

// The few bits of Node this uses, declared here so the package needs no @types/node.
interface Stream {
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  write(text: string): boolean;
  on(event: string, fn: (...args: any[]) => void): void;
  off(event: string, fn: (...args: any[]) => void): void;
}
interface Stdin extends Stream {
  setRawMode?(on: boolean): void;
  setEncoding(encoding: string): void;
  resume(): void;
  pause(): void;
}
declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  stdout: Stream;
  stdin: Stdin;
  exitCode?: number;
  exit(code?: number): never;
  on(event: string, fn: (...args: any[]) => void): void;
};

const ESC = "\x1b[";

function main() {
  const parsed = parseArgs(process.argv.slice(2), process.env);
  if ("error" in parsed) {
    process.stdout.write(`ascii-zoo: ${parsed.error}\n`);
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    process.stdout.write(TERMINAL_HELP);
    return;
  }
  const { stdout } = process;
  if (parsed.once || !stdout.isTTY) once(parsed);
  else live(parsed);
}

/** One frame, a few seconds in, printed as it is (no screen switching): for files and pipes. */
function once(o: TerminalOptions) {
  const scene = new TerminalScene(o.pick, o);
  // Piped, there's no terminal to measure: COLUMNS and LINES if they're set, else 100 × 31.
  const env = (name: string, fallback: number) => Number(process.env[name]) || fallback;
  const cols = process.stdout.columns ?? env("COLUMNS", 100);
  const rows = (process.stdout.rows ?? env("LINES", 31)) - 1;
  scene.resize(cols, rows);
  for (let i = 0; i < 12 * 4; i++) scene.step(1 / 12);
  process.stdout.write(scene.frame(1 / 30) + "\n");
}

/** Animate until q: alternate screen, hidden cursor, raw keys. */
function live(o: TerminalOptions) {
  const { stdout, stdin } = process;
  const scene = new TerminalScene(o.pick, o);
  let paused = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = performance.now();
  let status = "";
  let statusUntil = 0;

  const fit = () => scene.resize(stdout.columns ?? 80, Math.max(1, (stdout.rows ?? 24) - 1));
  const say = (text: string) => {
    status = text;
    statusUntil = performance.now() + 2500;
  };

  /** The bottom line: what's on, and the keys. */
  const footer = () => {
    const cols = stdout.columns ?? 80;
    const now = performance.now();
    const what = `${pickLabel(scene.pick)}${scene.weatherKind !== "clear" ? ` · ${scene.weatherKind}` : ""}${paused ? " · paused" : ""}`;
    const keys = "n/p switch · t theme · w weather · space pause · q quit";
    let line = now < statusUntil ? status : `${what}  ·  ${keys}`;
    if (line.length > cols) line = line.slice(0, Math.max(0, cols - 1)) + "…";
    const dim = o.colors === "none" ? "" : `${ESC}2m`;
    const reset = o.colors === "none" ? "" : `${ESC}0m`;
    return `${ESC}${(stdout.rows ?? 24)};1H${ESC}2K${dim}${line}${reset}`;
  };

  const draw = () => {
    const now = performance.now();
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    if (!paused) scene.step(dt);
    stdout.write(`${ESC}H${scene.frame(paused ? 0 : dt)}${footer()}`);
    timer = setTimeout(draw, 1000 / o.fps);
  };

  const keys = (key: string) => {
    if (key === "q" || key === "Q" || key === "\x03" || key === "\x1b") return quit();
    const at = TERMINAL_PICKS.indexOf(scene.pick);
    const go = (step: number) => {
      scene.setPick(TERMINAL_PICKS[(at + step + TERMINAL_PICKS.length) % TERMINAL_PICKS.length]);
      say(pickLabel(scene.pick));
    };
    if (key === "n" || key === `${ESC}C` || key === "l") go(1);
    else if (key === "p" || key === `${ESC}D` || key === "h") go(-1);
    else if (key === "t") {
      scene.setTheme(scene.theme === "dark" ? "light" : "dark");
      say(`${scene.theme} theme`);
    } else if (key === "w") {
      const next = scene.weatherKind === "clear" ? "rain" : scene.weatherKind === "rain" ? "snow" : "clear";
      scene.setWeather(next);
      say(next === "clear" ? "clear skies" : next);
    } else if (key === " ") paused = !paused;
    else if (key === "s") {
      // A startle somewhere random, since there's no mouse.
      scene.startle(Math.random() * (stdout.columns ?? 80), Math.random() * ((stdout.rows ?? 24) - 1));
    }
  };

  let done = false;
  const quit = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    stdout.off("resize", fit);
    stdin.off("data", keys);
    if (stdin.isTTY) stdin.setRawMode?.(false);
    stdin.pause();
    // Colours off, cursor back, normal screen back.
    stdout.write(`${ESC}0m${ESC}?25h${ESC}?1049l`);
  };

  process.on("exit", quit);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      quit();
      process.exit(130);
    });
  }
  process.on("uncaughtException", (e: Error) => {
    quit();
    process.stdout.write(`ascii-zoo: ${e.stack ?? e.message}\n`);
    process.exit(1);
  });

  stdout.write(`${ESC}?1049h${ESC}?25l${ESC}2J`);
  fit();
  stdout.on("resize", fit);
  if (stdin.isTTY) {
    stdin.setRawMode?.(true);
    stdin.setEncoding("utf8");
    stdin.on("data", keys);
    stdin.resume();
  }
  draw();
}

main();
