# ascii-zoo for Windows

A small native Windows app for ascii-zoo: the animals fill the window, and every option sits in a
sidebar beside them. Click an option and the picture changes straight away. The app remembers
what you chose.

It's a WPF app (.NET 8) that shows the desktop wallpaper page,
`dist-wallpaper/ascii-zoo-wallpaper.html`, in Microsoft Edge WebView2. It changes the page's
settings through the page's `window.asciiZoo` API (version 1).

## What's in the sidebar

The sections follow the phone app's menu. The options come from the page itself
(`asciiZoo.choices()`), so new scenes and animals show up without changing the app.

- **Show**: cycle the scenes, the animals or everything, or show one scene or one animal. Also
  how often the cycle moves on, and a **Next** button.
- **Look**: theme (day & night, system, light, dark), weather, mood (with **Re-roll** for
  "Surprise me"), ASCII detail, glyphs, and drawing (canvas or WebGL; switching reloads the
  picture).
- **Movement**: how many, speed and size. Each slider shows its value; double-click a slider (or
  its value) to put it back to the default. Also what the mouse pointer does to the animals.
- **Performance**: a frame cap, and the measured frames a second and milliseconds a frame,
  updated every second.
- **Sound**: on or off, and the volume.
- **Export**: save the picture as a PNG, record an animated GIF (2, 3, 5 or 10 seconds) and save
  it, or copy the picture as ASCII text.
- **Reset all**: puts every setting back to the page's defaults.
- **App**: the sidebar's own look: follow Windows (the default), dark, or light.

If the page doesn't have the settings API, the app still shows the animals. A note at the top of
the sidebar says the options can't change this page.

## Keyboard

| Keys | What they do |
| --- | --- |
| Ctrl+B | Hide or show the sidebar |
| Ctrl+N | Next scene or animal |
| F11 | Full screen (the sidebar hides) |
| Esc | Leave full screen |
| Tab, Shift+Tab | Move between controls; arrow keys move within a row of choices and nudge sliders |

These work whether the sidebar or the animals have the keyboard. The sidebar can also be resized
by dragging its edge.

## Requirements

- Windows 10 or 11 (on Windows 11 22H2 and later, the sidebar sits on the Mica backdrop)
- The [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
  Windows 11 already has it. If it's missing, the app says so and links to the download.
- To run the framework-dependent build: the [.NET 8 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/8.0) (x64)
- To build: the .NET 8 SDK and Node.js (for the wallpaper page)

## Build and run

From the repository folder:

```sh
npm install
npm run build:wallpaper            # makes dist-wallpaper/ascii-zoo-wallpaper.html (the app needs it)
dotnet build native/AsciiZoo       # Debug: native/AsciiZoo/bin/Debug/net8.0-windows/win-x64/AsciiZoo.exe
dotnet run --project native/AsciiZoo
```

If the page hasn't been built, the build stops with: "run npm run build:wallpaper first". The
page is copied to `web\` next to the app, and it's also embedded in the app.

A single `AsciiZoo.exe` (framework-dependent, win-x64, about 1.7 MB):

```sh
dotnet publish native/AsciiZoo -p:PublishProfile=win-x64   # native/publish/AsciiZoo.exe
```

The published exe carries the page inside it. On first run it writes the page to
`%LOCALAPPDATA%\AsciiZoo\web\`, and updates that copy when a newer exe brings a different page.

## Where things are kept

- `%APPDATA%\AsciiZoo\settings.json`: the window's size, place and maximised state, whether the
  sidebar is open and how wide it is, the sidebar's look, the GIF length, and the page's settings
  as the page last reported them. The settings go back to the page every time it loads.
- `%LOCALAPPDATA%\AsciiZoo\WebView2\`: WebView2's own data.
- `%LOCALAPPDATA%\AsciiZoo\debug.log`: Debug builds only. Every `apply()` sent and every settings
  message received.

Delete the `AsciiZoo` folders to start fresh.

## For developers

- `AsciiZoo/PageBridge.cs` starts WebView2. It serves the page from `https://ascii-zoo.local/`
  (`SetVirtualHostNameToFolderMapping`), and passes `--autoplay-policy=no-user-gesture-required`
  so sound can start without a click. It listens for the page's `asciizoo:ready` and
  `asciizoo:settings` messages and calls the API. Calls that return promises (`exportPNG`,
  `exportGIF`) send their results back as web messages. Changes from a dragged slider are merged,
  so only one `apply()` is in flight at a time.
- `AsciiZoo/MainWindow.Sidebar.cs` builds the sidebar from `choices()`. Each control sends
  `asciiZoo.apply({ key: value })`, and every control follows the settings the page reports back.
- If no `asciizoo:ready` arrives within 4 seconds, the app checks for `window.asciiZoo` itself.
  If it isn't there, the app shows the "doesn't support settings yet" note.
- Release builds turn off the browser's context menu, dev tools and browser shortcut keys. Debug
  builds keep the dev tools (right-click, then Inspect).
- `test/stub.html` implements the API with a stand-in picture. It logs every `apply()` on screen
  and in the console. Debug builds can load it instead of the real page:

  ```sh
  native/AsciiZoo/bin/Debug/net8.0-windows/win-x64/AsciiZoo.exe --page native/test/stub.html
  ```

- `AsciiZoo/Assets/make-icon.ps1` draws the app icon (an ASCII fish, `><>`) into `AsciiZoo.ico`.
