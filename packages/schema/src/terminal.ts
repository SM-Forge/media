import { z } from "zod";

const Hex = z.string().regex(/^#[0-9a-f]{6}$/, "a colour as #rrggbb");

/**
 * The colours of a real terminal window (V1-29c). The owner found the first
 * terminal scenes "not real world" (#42): a brand-coloured card with three
 * brand dots. A terminal looks like one whatever the brand, so its colours
 * are data here, as the avatar's look is, never literals in a scene.
 */
export const TerminalTheme = z.strictObject({
  window: Hex,
  titleBar: Hex,
  title: Hex,
  border: Hex,
  /** The window buttons, left to right. */
  close: Hex,
  minimise: Hex,
  zoom: Hex,
  text: Hex,
  muted: Hex,
  /** The prompt: its arrow, the folder, the `git:(` label and the branch. */
  arrow: Hex,
  folder: Hex,
  gitLabel: Hex,
  branch: Hex,
  cursor: Hex,
});
export type TerminalTheme = z.infer<typeof TerminalTheme>;

/** A dark macOS terminal with a common zsh prompt (`➜  app git:(main)`). */
export const MAC_TERMINAL: TerminalTheme = {
  window: "#1c1c1e",
  titleBar: "#2c2c2e",
  title: "#9a9a9f",
  border: "#3a3a3c",
  close: "#ff5f57",
  minimise: "#febc2e",
  zoom: "#28c840",
  text: "#f2f2f2",
  muted: "#a1a1a6",
  arrow: "#5af78e",
  folder: "#57c7ff",
  gitLabel: "#4f8cff",
  branch: "#ff6b66",
  cursor: "#f2f2f2",
};
