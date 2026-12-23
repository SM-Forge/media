import { z } from "zod";
import { fade, useBrand } from "../brand.js";
import { LOGO_SLUGS, LOGOS } from "../logos.js";
import { defineScene } from "../scene.js";
import { Stage, useEnter } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({ logo: z.enum(LOGO_SLUGS), text: text(70) });

/** WCAG relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio between two `#rrggbb` colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/**
 * The logo's own colour when it stands out on the card; the channel's text
 * colour when it would not (GitHub's black on a dark card).
 */
export function logoColour(brandHex: string, card: string, fg: string): string {
  const own = `#${brandHex.toLowerCase()}`;
  return contrast(own, card) >= 2 ? own : fg;
}

function LogoCallout({ logo, text: line }: z.infer<typeof props>) {
  const b = useBrand();
  const e = useEnter();
  const icon = LOGOS[logo];
  return (
    <Stage>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 48,
        }}
      >
        <div
          style={{
            width: 320,
            height: 320,
            borderRadius: 80,
            background: b.palette.card,
            boxShadow: `0 24px 60px ${fade(b.palette.fg, 12)}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transform: `scale(${0.6 + 0.4 * e})`,
            opacity: e,
          }}
        >
          <svg
            viewBox="0 0 24 24"
            width="190"
            height="190"
            role="img"
            aria-label={icon.title}
          >
            <path
              d={icon.path}
              fill={logoColour(icon.hex, b.palette.card, b.palette.fg)}
            />
          </svg>
        </div>
        <div
          style={{
            fontSize: 66,
            fontWeight: 700,
            textAlign: "center",
            lineHeight: 1.15,
          }}
        >
          {line}
        </div>
      </div>
    </Stage>
  );
}

export const logoCallout = defineScene({
  key: "logo-callout",
  version: 1,
  minMs: 1500,
  maxMs: 4000,
  description: `The real logo of a tool the video names (${LOGO_SLUGS.join(", ")}) with a short statement. Prefer it to icon-callout when the line is about one of these tools.`,
  propsSchema: props,
  component: LogoCallout,
  defaultProps: { logo: "git", text: "Commit small, commit often" },
});
