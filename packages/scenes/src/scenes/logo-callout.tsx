import { z } from "zod";
import { withClearText, wrapped } from "../clear.js";
import { fade, useBrand } from "../brand.js";
import { contrast } from "../colour.js";
import { LOGO_SLUGS, LOGOS } from "../logos.js";
import { defineScene } from "../scene.js";
import { Stage, useEnter, useStageRoom } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({ logo: z.enum(LOGO_SLUGS), text: text(70) });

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
  const room = useStageRoom();
  const width = room.width(900, 800, 1200);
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
            ...(room.clear && { width, textWrap: "balance" }),
            fontSize: room.clear
              ? wrapped(line, width, 420, 72, { leading: 1.15, tracking: 0 })
              : 66,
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
  real: true,
  description:
    "The real logo of a developer tool the video names, with a short statement. Only for the tools listed in `logo`.",
  itself: true,
  propsSchema: props,
  component: LogoCallout,
  defaultProps: { logo: "git", text: "Commit small, commit often" },
});

/** V12-98: its words stay clear of what the platforms cut off or cover. */
export const logoCallout2 = withClearText(logoCallout);
