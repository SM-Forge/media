import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2";
import monoUrl from "@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2";
import serifItalicUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-italic.woff2";
import serifUrl from "@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2";
import { ACCENT_SERIF, UPRIGHT_SERIF } from "@media/scenes";

/**
 * The fonts the scenes are drawn with (OFL, bundled from npm), under the
 * names the default brand kit uses, so the preview shows the same glyphs as
 * the scene snapshots and the final render. A channel naming another font
 * falls back to the scenes' fallback families.
 */
export function loadSceneFonts(): void {
  for (const face of [
    new FontFace("Inter", `url(${interUrl})`, { weight: "100 900" }),
    new FontFace("JetBrains Mono", `url(${monoUrl})`, { weight: "100 800" }),
    new FontFace(ACCENT_SERIF, `url(${serifItalicUrl})`, {
      style: "italic",
      weight: "400",
    }),
    new FontFace(UPRIGHT_SERIF, `url(${serifUrl})`, { weight: "400" }),
  ])
    document.fonts.add(face);
}
