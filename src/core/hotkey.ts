export const DEFAULT_HOTKEY = "Ctrl+Shift+Q";

const MODIFIERS = new Set(["ctrl", "control", "shift", "alt", "meta", "win", "super"]);

export interface ParsedHotkey {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: string;
  accelerator: string;
}

export function parseHotkey(input: string): ParsedHotkey | null {
  const parts = input
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return null;

  let ctrl = false;
  let shift = false;
  let alt = false;
  let meta = false;
  let key: string | null = null;

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (MODIFIERS.has(lower)) {
      if (lower === "ctrl" || lower === "control") ctrl = true;
      else if (lower === "shift") shift = true;
      else if (lower === "alt") alt = true;
      else meta = true;
      continue;
    }
    if (key) return null;
    key = part.length === 1 ? part.toUpperCase() : part;
  }

  if (!key) return null;
  if (!ctrl && !shift && !alt && !meta) return null;

  const acceleratorParts: string[] = [];
  if (ctrl) acceleratorParts.push("Control");
  if (shift) acceleratorParts.push("Shift");
  if (alt) acceleratorParts.push("Alt");
  if (meta) acceleratorParts.push("Super");
  acceleratorParts.push(key.length === 1 ? key.toUpperCase() : key);

  return {
    ctrl,
    shift,
    alt,
    meta,
    key,
    accelerator: acceleratorParts.join("+"),
  };
}

/** Register the swallowing global hotkey only while a game window is focused. */
export function shouldRegisterHotkey(focusedGame: "poe1" | "poe2" | null, appWindowFocused: boolean): boolean {
  return focusedGame !== null && !appWindowFocused;
}
