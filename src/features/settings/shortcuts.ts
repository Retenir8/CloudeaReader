export const defaultShortcuts = {
  import: "Ctrl+KeyO",
  settings: "Ctrl+KeyK",
  pet: "Ctrl+KeyJ",
  reflow: "Ctrl+Shift+KeyR",
  zoomIn: "Ctrl+Equal",
  zoomOut: "Ctrl+Minus",
  fit: "Ctrl+Digit0",
  fullscreen: "F11",
};
export type Shortcuts = typeof defaultShortcuts;
export type ShortcutAction = keyof Shortcuts;

const symbols: Record<string, string> = {
  Equal: "=",
  Minus: "−",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Backslash: "\\",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

export function shortcutChord(event: KeyboardEvent) {
  if (event.isComposing || event.getModifierState("AltGraph")) return "";
  const key = event.key;
  const fallback = /^[a-z]$/i.test(key)
    ? "Key" + key.toUpperCase()
    : /^\d$/.test(key)
      ? "Digit" + key
      : key === "+" || key === "="
        ? "Equal"
        : key === "-"
          ? "Minus"
          : key;
  const code = event.code || fallback;
  const fn = /^F(?:[1-9]|1[0-2])$/.test(code);
  const portable =
    /^(?:Key[A-Z]|Digit[0-9]|PageUp|PageDown|Home|End)$/.test(code) ||
    Object.hasOwn(symbols, code);
  if (!fn && (!portable || !(event.ctrlKey || event.altKey || event.metaKey)))
    return "";
  return [
    event.ctrlKey && "Ctrl",
    event.altKey && "Alt",
    event.shiftKey && !(code === "Equal" && key === "+") && "Shift",
    event.metaKey && "Meta",
    code,
  ]
    .filter(Boolean)
    .join("+");
}

export function matchesShortcut(event: KeyboardEvent, shortcut: string) {
  if (event.defaultPrevented) return false;
  const chord = shortcutChord(event);
  if (chord === shortcut) return true;
  return (
    navigator.platform.startsWith("Mac") &&
    event.metaKey &&
    !event.ctrlKey &&
    Object.values(defaultShortcuts).includes(shortcut) &&
    "Ctrl+" + chord.replace(/\bMeta\+/, "") === shortcut
  );
}

export function shortcutLabel(chord: string) {
  return chord
    .split("+")
    .map((part) => symbols[part] ?? part.replace(/^(Key|Digit)/, ""))
    .join(" + ");
}
