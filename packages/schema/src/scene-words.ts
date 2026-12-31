import { CUE_KEYS, VISUAL_KEYS } from "./cues.js";

// What a scene is called, and what it says on screen, for whoever reads a plan.

/** `icon-callout@2` → `Icon callout` */
export function sceneName(ref: string): string {
  const name = ref.split("@")[0]!.replaceAll("-", " ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** The parts of a scene's data that say when or how, not what is on screen. */
const NOT_SEEN = new Set<string>([
  ...CUE_KEYS,
  ...VISUAL_KEYS,
  ...["style", "how", "end", "keep", "mark", "part", "icon", "traveller"],
  ...["from", "which", "winner", "pose", "expression", "language"],
  ...["instead", "drawing"],
]);

/** Every text a scene shows, in order; a drawing, what it was asked to show. */
export function sceneText(props: unknown, key = ""): string {
  if (typeof props === "string")
    return NOT_SEEN.has(key) || /^#[\da-f]{3,8}$/i.test(props) ? "" : props;
  if (typeof props !== "object" || props === null) return "";
  if (key === "instead" || key === "drawing") return "";
  return Object.entries(props)
    .map(([k, v]) => sceneText(v, Array.isArray(props) ? key : k))
    .filter(Boolean)
    .join(" · ");
}
