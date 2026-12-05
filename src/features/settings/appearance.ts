export type Theme = "paper" | "green" | "dark";
export type Appearance = { theme: Theme; reduceMotion: boolean };

const key = "cloudea-reading-appearance";
const defaults: Appearance = { theme: "paper", reduceMotion: false };
export const themes = [
  { id: "paper", label: "浅色" },
  { id: "green", label: "护眼" },
  { id: "dark", label: "深色" },
] as const;

export function readingAppearance(): Appearance {
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const value = JSON.parse(raw) as Partial<Appearance> | null;
      const theme = themes.find((item) => item.id === value?.theme)?.id;
      return {
        theme: theme ?? defaults.theme,
        reduceMotion: value?.reduceMotion === true,
      };
    }
  } catch {
    return defaults;
  }
  return defaults;
}

export function saveAppearance(appearance: Appearance) {
  localStorage.setItem(key, JSON.stringify(appearance));
}
