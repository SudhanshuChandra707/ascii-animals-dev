# ascii animals

Animals drawn as ASCII on a canvas, crossing the screen along one course. Zero dependencies.

Pick one from the row of animals in the top bar, or a scene of several further along it. Each
animal has its own colour, in a dark theme (ink) and a light one (paper):

| Animal | How it moves |
|---|---|
| Butterfly | blue morphos on migration: flutter, zigzag, glide with wings flat |
| Koi | lazy S-curves on bendy spines; kohaku, sanke, showa, ogon and chagoi; tap to drop food and koi close by swim over to eat |
| Jellyfish | bioluminescent magenta: each pulse lights the bell up, then the glow eases out; frilly twisting arms, marine snow |
| Dragonfly | emerald hawkers: hover, dart, cruise along for a while; white eyes with black pupils on the nearer ones, a striped green thorax, clear veined wings with a sweeping glint |
| Frog | spotted leopard frogs that sit, breathe and blink, then leap in an arc (bigger at the top), with a splash on landing |
| Crane | red-crowned, after the paintings: each flies its own way, flapping at its own pace and gliding now and then; broad white wings with splayed fingers and black secondaries, a red crown |
| Crab | scuttle sideways in bursts, legs stepping, footprints in the sand; tap and they bolt away, claws up |
| Firefly | drift through a summer night, each flashing in its own rhythm; neighbours fall into step and patches flash together |
| Bat | hawk insects at dusk with erratic jinks and flutters |
| Minnow | a silvery school streaming along, snaking and flashing as it turns |
| Whale | humpbacks seen from above, huge and slow, now and then a spout |
| Snail | garden snails crawling in a stretch-and-catch-up rhythm, leaving a silvery slime trail |
| Penguin | king penguins waddling in loose lines, now and then sliding on their bellies |
| Starling | a murmuration: each bird keeps to its nearest neighbours, and a scare ripples through the flock |

Scenes put a few animals that belong together on screen at once, interleaved near over far:

| Scene | Animals |
|---|---|
| Pond | koi, frogs, dragonflies |
| Night | fireflies, bats |
| Sky | cranes, starlings |
| Sea | jellyfish, whales, minnows |
| Shore | crabs, penguins |
| Garden | butterflies, snails |

Everywhere:

- smaller ones are farther away: they move slower and fade into the background
- whoever leaves downstream comes back in upstream
- **click** to startle the ones nearby (each animal reacts its own way)
- the last animal or scene picked is remembered between visits
- top left: switch between the **light and dark theme** (it follows the system until you pick one,
  then remembers), and turn **sound** on: a gentle synthesised ambience for whatever is on screen,
  and a soft sound where you click
- a liquid-glass chat input in the middle with a greeting by the time of day ("Still up?" after
  10pm; click it to add your name) above it, then "Ask anything...", "Add tabs or files", voice and
  send (UI only: Enter fires a `chat:submit` event on the form with `{ text }`); the refraction uses
  an SVG filter in Chromium and falls back to frosted glass elsewhere
- a **Tweaks** panel (top right):
  - presets: **Calm** (fewer, slower, gentler), **Swarm** (many more, packed closer), **Slow-mo**
    (a third of the speed, wings, tails and blinks too) and **Dice** (a random variation), for
    every animal on screen
  - the scene's settings: the pointer (animals follow it or shy away from it), weather (rain or
    snow, falling under the animals) and theme (Auto follows the system, **Clock** is paper by day
    and ink at night) and sound volume; in a scene, which animal to tweak
  - **Copy link** shares the view: the animal or scene, its tweaks, weather and pointer go in the
    URL (`?scene=pond&weather=rain&t=koi.speed:2,frogs.hop:1.25`). Whoever opens it sees it as you
    do, without it replacing their own saved tweaks
  - Movement and Look sliders plus each animal's own, saved per animal (in scenes too); double-click
    a label to reset it, **Copy** exports what you changed as JSON
  - Performance: the renderer (the 2D canvas, or **WebGL**), how glyphs are drawn (text, or an
    atlas where that's faster), a **battery saver** (30 frames a second: always, or only on a low
    battery that isn't charging), auto quality (bigger cells, then fewer animals, while the frame rate is low), a
    frame-rate readout, and export as PNG, text, a three-second looping GIF or five seconds of
    WebM video

```sh
npm install && npm run dev
```

`?animal=koi` picks an animal, `?scene=pond` a scene, `?count=60` pins how many,
`?theme=light` and `?weather=rain` preview a theme or weather without saving them.

### In a terminal

The same animals, as coloured ASCII in your terminal (24-bit colour, or 256 colours, or none with
`NO_COLOR`):

```sh
npm run terminal -- pond --theme light --weather rain
npx ascii-zoo koi                # once it's published on npm
```

Keys: **n** / **p** (or the arrows) switch animal or scene, **t** theme, **w** weather, **s**
startle, **space** pause, **q** quit. Piped into a file, or with `--once`, it prints a single frame.
`--help` lists the rest.

### As a desktop wallpaper

`npm run build:wallpaper` makes `dist-wallpaper/ascii-zoo-wallpaper.html`: one self-contained file
(no server needed) that shows the animals full screen with no UI, cycling through the scenes, on
paper by day and ink at night, capped at 30 frames a second. Point a tool that puts a web page on
the desktop at it: Lively Wallpaper on Windows, Plash on macOS, a web/HTML wallpaper plugin on KDE
Plasma. It has every option the phone app's menu has, and each one takes effect at once (except
the renderer, which reloads the page).

**Wallpaper Engine.** The same build also makes `dist-wallpaper/wallpaper-engine/`, a ready-made
web wallpaper project: `index.html`, `preview.jpg` and a `project.json` whose properties are every
option (show, change every, theme, weather, mood, how many, speed, size, ASCII detail, mouse,
sound, volume, frames a second, glyphs, drawing). In Wallpaper Engine choose *Create Wallpaper* →
*Open wallpaper* and pick that `index.html`, or copy the folder into
`wallpaper_engine/projects/myprojects/`. Its own frame limit is respected too (whichever is lower
wins), and the animals pause when Wallpaper Engine pauses the wallpaper. `project.json` is
generated by `wallpaper/project.ts` from the scenes and animals, so new ones show up by themselves;
the preview is captured with `npm run wallpaper:preview` (a headless Chromium browser).

**In the URL.** Options go after the file's address, e.g.
`ascii-zoo-wallpaper.html?show=scene:pond&weather=mix&mood=calm`, with the settings' names:
`show=` (`cycle:scenes`, `cycle:animals`, `cycle:all`, `scene:pond`…, or an animal such as `koi`),
`cycle=` (minutes on each, 0 to stay), `theme=clock|auto|light|dark`,
`weather=clear|rain|snow|mix`, `mood=normal|calm|swarm|slowmo|dice`, `density=`, `speed=` and
`size=` (multipliers on each animal's own, 1 by default), `detail=` (ASCII detail, 1.3), `fps=`
(0 uncaps it), `pointer=off|follow|avoid` (if the tool passes the mouse through),
`glyphs=auto|text|atlas`, `renderer=canvas|webgl`, `sound=1`, `volume=` (0–1). The older
`scene=pond`, `animal=koi` and `play=scenes|animals|all` still work.

**From a host app.** A page or app that hosts the wallpaper (the native app in `native/` does, in
WebView2) drives it through `window.asciiZoo`:

```js
asciiZoo.get();                          // the settings in effect
asciiZoo.apply({ mood: "calm", fps: 60 }); // checked and clamped, applied at once; returns the settings
asciiZoo.choices();                      // every show, theme, mood…, the limits and the defaults
asciiZoo.next();                         // the next scene or animal in the cycle
await asciiZoo.exportPNG();              // data: URLs; exportGIF(seconds) too
asciiZoo.exportText();                   // the frame as plain ASCII
asciiZoo.stats();                        // { fps, frameMs, detail }
const stop = asciiZoo.onChange((s) => console.log(s));
```

It fires `asciizoo:ready` on `window` once set up; in WebView2 it also posts
`{ type: "asciizoo:ready", settings }` and, after every change, `{ type: "asciizoo:settings", settings }`
through `chrome.webview`, and takes `{ type: "asciizoo:apply", settings }` and `{ type: "asciizoo:next" }`
messages. Sound starts as soon as the host allows audio, otherwise at the first click or key.

### As a Windows app

`native/` is a small Windows app (.NET 8 and WebView2) that shows the animals in a window with every
option in a sidebar: what to show, theme, weather, mood, detail, movement, frame cap, sound, and
PNG/GIF/ASCII export. Changes apply live and are remembered. `npm run native` builds the wallpaper page
and runs it; `npm run build:native` makes a single `native/publish/AsciiZoo.exe`, which needs the
WebView2 Runtime and the .NET 8 Desktop Runtime. Ctrl+B toggles the sidebar and F11 goes full screen.
See [native/README.md](native/README.md).

### On a phone

`phone/` is a small app for phones and tablets: the animals full screen as a living wallpaper.
**Touch and hold the top-left corner for 2 seconds** (a ring fills as you hold) and a side menu opens
with every option: what to show (cycle the scenes, the animals or everything, or pick one), how
often it changes, theme (day & night, system, light, dark), weather, mood (calm, swarm, slow-mo,
surprise me), how many, speed, size, detail, what touching the screen does, sound and volume,
frames a second, glyphs, keeping the screen on, full screen. Everything is remembered.

```sh
npm run phone          # try it (it's on your network too: open the address it prints on your phone)
npm run build:phone    # dist-phone/: put it on any static host with https
```

Served over https it installs: add it to the home screen and it opens full screen with no browser
around it, works offline and keeps the screen awake. (Phones don't let a web page be the system
wallpaper behind your icons; on Android, an app that sets an HTML page as a live wallpaper can
show `dist-wallpaper/ascii-zoo-wallpaper.html`.)

## Using it

On npm as `ascii-zoo` (no dependencies; React is optional):

```sh
npm install ascii-zoo
```

```ts
import { AnimalEngine, SCENES, Soundscape } from "ascii-zoo";

const engine = new AnimalEngine(canvas, { animal: "jellyfish", theme: "dark", tuning: { speed: 1.4 } });
engine.setAnimal("cranes");
engine.set("density", 2);

// Several animals at once: one flock and one set of knobs each.
engine.setAnimals(SCENES.pond.animals); // or ["koi", "frogs"], or [{ animal: "koi", share: 0.6, tuning: { speed: 2 } }]
engine.set("speed", 1.5, "frogs"); // without an animal, set() changes the first one (detail and grid: all)
engine.tuningOf("koi"); // that animal's live knobs

engine.setTheme("light");
engine.setCursor("follow", 1); // "off" | "follow" | "avoid", strength 0–2
engine.setWeather("rain"); // "clear" | "rain" | "snow"

engine.autoQuality = true; // off by default
engine.maxFps = 30; // a frame cap, e.g. to save battery; 0 (the default) is uncapped
// new AnimalEngine(canvas, { renderer: "webgl" }): the same picture on the GPU in one draw call
// (falls back to the 2D canvas where WebGL isn't there; chosen once, when the engine is made)
const stop = engine.on("stats", ({ fps, frameMs, detail, density }) => console.log(fps, frameMs, detail, density));
engine.fps; // smoothed

await engine.toPNG(); // Blob
engine.toText(); // one line per row of cells
await engine.recordGif(3, { fps: 12, width: 640 }); // a looping GIF Blob, in any browser
if (AnimalEngine.canRecord) await engine.record(5); // WebM Blob

engine.destroy(); // removes every listener

// Sound: off until enabled, which has to happen in a click or key handler.
const sound = new Soundscape({ volume: 0.6 });
sound.setAnimals(["koi", "frogs"]);
button.onclick = () => sound.setEnabled(!sound.enabled);
canvas.addEventListener("pointerdown", (e) => sound.poke(1, (e.clientX / innerWidth) * 2 - 1));
```

Everything new is off by default: without these calls the engine looks and behaves as before.
With `prefers-reduced-motion` it draws stills (a click jumps ahead to show the reaction), and the
pointer and weather don't animate.

Presets work on any animal: `presetTuning(ANIMALS.koi, "swarm")` and `randomTuning(ANIMALS.koi)`
give the knob values to `engine.set()`. `TerminalScene` and `TerminalRenderer` draw to text with
ANSI colours, in node or anywhere else; `CellRenderer` is the renderer without the canvas.

A React component is in `ascii-zoo/react`: `<AsciiAnimals animal="koi" theme="dark" />`, or
`<AsciiAnimals animals={SCENES.pond.animals} weather="rain" cursor="follow" autoQuality onStats={…} />`.

## How it's put together

- `src/flock.ts`: the world every animal shares (population, depth, the course, re-entry,
  startle, the pointer's pull, steering helpers) and the shared knobs
- `src/renderer.ts`: the ASCII renderer and the `Pen` animals draw with (supersampled
  silhouettes, line glyphs, dots, the trail); a layer per animal, so several share one cell buffer
  drawn far to near, each with its own trail colour; overlays draw under the animals.
  `CellRenderer` does all of that without a DOM; `AsciiRenderer` paints it on a canvas, and
  `src/webgl.ts`'s `WebGLRenderer` paints the same picture with WebGL
- `src/animals/*.ts`: one file per animal: its behaviour, shape, paint (per theme, on
  `pen.theme`) and its own knobs
- `src/engine.ts`: the loop, resizing, input, switching animals and scenes, stats, exports
- `src/scenes.ts`, `src/weather.ts`, `src/quality.ts` (auto quality, pure logic),
  `src/presets.ts` (presets and Dice), `src/gif.ts` (a GIF encoder: LZW, one palette for the
  whole animation, frames cropped to what changed)
- `src/terminal.ts` and `src/cli.ts`: the terminal version (`ascii-zoo` on the command line)
- `src/sound.ts`: the soundscape (Web Audio, every sound synthesised, off until you turn it on)
- `share.ts`: the demo's share links
- `wallpaper.html` and `wallpaper.ts`: the desktop wallpaper (`npm run build:wallpaper`);
  `wallpaper/settings.ts` (its settings, pure) and `wallpaper/project.ts` (the Wallpaper Engine project)
- `phone/`: the phone app (`npm run phone`, `npm run build:phone`)
- `native/`: the Windows app (.NET 8 WPF + WebView2), which drives the wallpaper page through
  `window.asciiZoo` (`npm run native`, `npm run build:native`)

## Publishing to Pocket Studio

It's live at [pocketstudio.design/ascii-animals-app](https://pocketstudio.design/ascii-animals-app/index.html),
as a static build inside the studio site ([Sumin-Studio/Studio-site](https://github.com/Sumin-Studio/Studio-site)),
next to the butterflies app. To update it, build with the site's path as the base, straight into
the site's `public/` (here with Studio-site checked out next to this repo):

```sh
npx vite build --base=/ascii-animals-app/ --outDir ../Studio-site/public/ascii-animals-app --emptyOutDir
cp LICENSE ../Studio-site/public/ascii-animals-app/
```

Then commit that in Studio-site and open a PR. Its Pocket Labs card (image, description, the
"Try it out" link) is the `ascii-animals` entry in `components/pocket-labs-data.ts`, with its
images in `public/labs/ascii-animals*`. If a squash merge's production build is blocked because
Vercel doesn't recognise the commit's email, push an empty "Trigger production deploy" commit
to `main` from an email on the Vercel team.

The app keeps its settings in localStorage under `ascii-animals:` keys, so it doesn't pick up
the butterflies app's on the same domain.

Built on the engine and renderer from [ascii-sharks](https://github.com/stackedlol/ascii-sharks). MIT
