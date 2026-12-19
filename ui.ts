/**
 * Page chrome shared by every scene: the greeting, glass segmented choices and the chat composer.
 */

/** Day starts and night falls at these hours (local time) for the Clock theme. */
export const DAY_FROM = 7;
export const NIGHT_FROM = 19;

/** The Clock theme: paper by day, ink at night. */
export function themeAt(date = new Date()): "light" | "dark" {
  const h = date.getHours();
  return h >= DAY_FROM && h < NIGHT_FROM ? "light" : "dark";
}

/** Weather for the next show: "mix" is clear most of the time, now and then rain or snow. */
export function weatherFor(setting: "clear" | "rain" | "snow" | "mix", random = Math.random): "clear" | "rain" | "snow" {
  if (setting !== "mix") return setting;
  const r = random();
  return r < 0.6 ? "clear" : r < 0.85 ? "rain" : "snow";
}

/** Where the greeting's name is remembered, next to the animals' saved tweaks. */
export const NAME_KEY = "ascii-animals:name";
const NAME_MAX = 40;

/**
 * A greeting by the local time: "Good morning, Ada" … "Still up, Ada?" after 10pm.
 * Without a name it's just "Good morning" … "Still up?".
 */
export function greetingFor(name?: string | null, date = new Date()) {
  const who = name?.trim();
  const h = date.getHours();
  const part = h >= 5 && h < 12 ? "morning" : h >= 12 && h < 17 ? "afternoon" : h >= 17 && h < 22 ? "evening" : "";
  if (!part) return who ? `Still up, ${who}?` : "Still up?";
  return who ? `Good ${part}, ${who}` : `Good ${part}`;
}

function readStored() {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Remember `name` for the next visit; an empty name forgets it. */
export function saveName(name: string) {
  const clean = name.trim().slice(0, NAME_MAX);
  try {
    if (clean) localStorage.setItem(NAME_KEY, clean);
    else localStorage.removeItem(NAME_KEY);
  } catch {
    // Storage off (private mode, blocked cookies): the name just lasts until reload.
  }
  return clean;
}

/**
 * The name to greet: `?name=` in the URL (remembered, then dropped from the address bar so a later
 * edit isn't undone on reload; `?name=` with nothing clears it), else the remembered one, else none.
 */
export function resolveName() {
  const url = new URL(location.href);
  if (url.searchParams.has("name")) {
    const name = saveName(url.searchParams.get("name") ?? "");
    url.searchParams.delete("name");
    history.replaceState(history.state, "", url);
    return name;
  }
  return readStored().trim().slice(0, NAME_MAX);
}

/**
 * Greet by the time of day, and keep it current if the page stays open. Clicking the greeting edits
 * the name in place: Enter (or clicking away) saves, Escape cancels, an empty name clears it.
 * `fallback` is greeted when neither the URL nor storage has a name. Returns a function that stops it.
 */
export function mountGreeting(fallback?: string) {
  const heading = document.querySelector<HTMLElement>(".greeting");
  if (!heading) return () => {};
  let current = resolveName() || fallback?.trim() || "";

  const hint = document.createElement("span");
  hint.id = "greeting-hint";
  hint.hidden = true;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "greeting-text";
  button.title = "Click to set your name";
  button.setAttribute("aria-describedby", hint.id);

  const input = document.createElement("input");
  input.className = "greeting-input";
  input.type = "text";
  input.maxLength = NAME_MAX;
  input.autocomplete = "given-name";
  input.spellcheck = false;
  input.placeholder = "Your name";
  input.setAttribute("aria-label", "Your name (leave empty to clear)");
  input.hidden = true;

  heading.replaceChildren(button, input);
  heading.after(hint);

  const update = () => {
    button.textContent = greetingFor(current);
    hint.textContent = current ? "Click to change or clear your name" : "Click to set your name";
    button.title = hint.textContent;
  };
  // Grow the field with what's typed, about as wide as the greeting it stands in for.
  const fit = () => (input.style.width = `${Math.max(input.value.length, input.placeholder.length) + 1}ch`);

  let editing = false;
  function open() {
    editing = true;
    input.value = current;
    fit();
    button.hidden = true;
    input.hidden = false;
    input.focus();
    input.select();
  }
  function close(save: boolean) {
    if (!editing) return;
    editing = false;
    if (save) current = saveName(input.value);
    update();
    input.hidden = true;
    button.hidden = false;
    button.focus({ preventScroll: true });
  }

  button.addEventListener("click", open);
  input.addEventListener("input", fit);
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      close(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close(false);
    }
  });
  input.addEventListener("blur", () => close(true));

  // Another tab set or cleared the name.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== NAME_KEY || editing) return;
    current = (e.newValue ?? "").trim();
    update();
  };
  window.addEventListener("storage", onStorage);

  update();
  const timer = setInterval(() => editing || update(), 60_000);
  return () => {
    clearInterval(timer);
    window.removeEventListener("storage", onStorage);
  };
}

/** UI only: a submit fires a `chat:submit` event on the form for whatever backend gets wired up. */
export function mountComposer() {
  const form = document.querySelector<HTMLFormElement>(".composer")!;
  const prompt = form.querySelector("textarea")!;
  const send = form.querySelector<HTMLButtonElement>(".send")!;

  function fit() {
    prompt.style.height = "auto";
    prompt.style.height = `${prompt.scrollHeight}px`;
    // Scroll only once it hits its max height; below that it just grows.
    prompt.style.overflowY = prompt.scrollHeight > prompt.clientHeight + 1 ? "auto" : "hidden";
    send.disabled = prompt.value.trim() === "";
  }

  prompt.addEventListener("input", fit);
  // Ready to type on load where there's a mouse; on a phone that would throw the keyboard up.
  if (matchMedia("(hover: hover) and (pointer: fine)").matches) prompt.focus({ preventScroll: true });
  prompt.addEventListener("keydown", (e) => {
    // Enter sends, Shift+Enter is a newline; leave Enter alone mid-IME composition.
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = prompt.value.trim();
    if (!text) return;
    form.dispatchEvent(new CustomEvent("chat:submit", { detail: { text } }));
    prompt.value = "";
    fit();
  });
}

export interface Choice {
  value: string;
  label: string;
  /** CSS colour for a dot before the label; none if left out. */
  swatch?: string;
  /** CSS colours for a row of small dots instead (a scene's animals). */
  swatches?: string[];
  /** Starts a new group: a divider goes before it, with this as its accessible name. */
  group?: string;
}

/**
 * A glass segmented control in `host` (a radiogroup): every choice in a row, with a thumb that slides
 * under the current one. Arrow keys move between them; the row scrolls sideways if it doesn't fit.
 */
export function mountChoices(host: HTMLElement, choices: Choice[], current: string, onPick: (value: string) => void) {
  const thumb = document.createElement("span");
  thumb.className = "thumb";
  thumb.setAttribute("aria-hidden", "true");
  host.append(thumb);

  const dividers: HTMLElement[] = [];
  const buttons = choices.map((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset.value = c.value;
    const dot = c.swatch ? `<span class="dot" style="--swatch: ${c.swatch}" aria-hidden="true"></span>` : "";
    const dots = c.swatches
      ? `<span class="dots" aria-hidden="true">${c.swatches.map((s) => `<span class="dot" style="--swatch: ${s}"></span>`).join("")}</span>`
      : "";
    b.innerHTML = `${dot}${dots}<span>${c.label}</span>`;
    b.addEventListener("click", () => select(c.value, true));
    if (c.group) {
      const divider = document.createElement("span");
      divider.className = "divider";
      divider.setAttribute("role", "separator");
      divider.setAttribute("aria-label", c.group);
      host.append(divider);
      dividers.push(divider);
    }
    host.append(b);
    return b;
  });

  function place() {
    const b = buttons.find((x) => x.getAttribute("aria-checked") === "true");
    if (!b) return;
    thumb.style.translate = `${b.offsetLeft}px 0`;
    thumb.style.width = `${b.offsetWidth}px`;
  }

  function select(value: string, pick: boolean) {
    for (const b of buttons) {
      const on = b.dataset.value === value;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on) b.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    place();
    if (pick) onPick(value);
  }

  const onKey = (e: KeyboardEvent) => {
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    e.preventDefault();
    const next = buttons[(at + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
    next.focus();
    select(next.dataset.value!, true);
  };
  host.addEventListener("keydown", onKey);

  select(current, false);
  // Labels change width once the webfont arrives, and when the window resizes.
  let mounted = true;
  document.fonts?.ready.then(() => mounted && place());
  window.addEventListener("resize", place);

  /** Take the choices off `host` and stop listening, e.g. to mount a different set. */
  return function destroy() {
    mounted = false;
    window.removeEventListener("resize", place);
    host.removeEventListener("keydown", onKey);
    thumb.remove();
    for (const b of buttons) b.remove();
    for (const d of dividers) d.remove();
  };
}
