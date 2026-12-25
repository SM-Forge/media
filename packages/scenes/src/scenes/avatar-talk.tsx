import { AbsoluteFill, interpolate } from "remotion";
import { z } from "zod";
import { Avatar } from "../avatar/avatar.js";
import { defineScene } from "../scene.js";
import { useBrand } from "../brand.js";
import { Card, Stage, useEnter } from "./common.js";
import { text } from "./text.js";

const props = z.strictObject({
  headline: text(48).nullable(),
});

/**
 * The presenter talking to camera (FR-AV-2): standing on the bottom edge,
 * where the captions run over the chest, with an optional headline above.
 */
function AvatarTalk({ headline }: z.infer<typeof props>) {
  const e = useEnter();
  return (
    <AbsoluteFill>
      <Stage>
        {headline && (
          <div style={{ alignSelf: "stretch", marginBottom: "auto" }}>
            <Card style={{ padding: "36px 48px", textAlign: "center" }}>
              <div style={{ fontSize: 64, fontWeight: 800, lineHeight: 1.1 }}>
                {headline}
              </div>
            </Card>
          </div>
        )}
      </Stage>
      <AbsoluteFill
        style={{
          justifyContent: "flex-end",
          alignItems: "center",
          opacity: e,
          transform: `translateY(${interpolate(e, [0, 1], [80, 0])}px)`,
        }}
      >
        <Avatar height={headline ? 1180 : 1320} />
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

export const avatarTalk = defineScene({
  key: "avatar-talk",
  version: 1,
  minMs: 1500,
  maxMs: 10_000,
  retired: true,
  requires: "avatar",
  description:
    "The channel's presenter talking to camera, mouth synced to the voice; an optional short headline (≤ 6 words) above. For the hook, an opinion or a transition between visual scenes.",
  propsSchema: props,
  component: AvatarTalk,
  defaultProps: { headline: "Here is the trick" },
});

/**
 * v2: the presenter in a portrait window in the upper part of the frame,
 * which ends above the caption band, so the captions never cover the face
 * (in v1 they ran over the mouth: the avatar check on issue 111). The window
 * leaves CAPTION_CLEARANCE px free at the bottom: the largest safe-zone
 * bottom (420 px) plus two caption lines.
 */
export const CAPTION_CLEARANCE = 780;
const TOP = 240;
const WINDOW_WIDTH = 760;

function AvatarTalk2({ headline }: z.infer<typeof props>) {
  const b = useBrand();
  const e = useEnter();
  const windowHeight = 1920 - TOP - CAPTION_CLEARANCE - (headline ? 220 : 0);
  return (
    <Stage>
      <div
        style={{
          position: "absolute",
          top: TOP,
          left: 0,
          right: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 40,
        }}
      >
        {headline && (
          <Card style={{ padding: "36px 48px", textAlign: "center" }}>
            <div style={{ fontSize: 64, fontWeight: 800, lineHeight: 1.1 }}>
              {headline}
            </div>
          </Card>
        )}
        <div
          data-avatar-window=""
          style={{
            width: WINDOW_WIDTH,
            height: windowHeight,
            borderRadius: b.radius * 1.5,
            background: b.palette.card,
            border: `4px solid ${b.palette.accentSoft}`,
            overflow: "hidden",
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "center",
            opacity: e,
            transform: `translateY(${interpolate(e, [0, 1], [60, 0])}px)`,
          }}
        >
          <Avatar height={Math.round(windowHeight * 0.96)} />
        </div>
      </div>
    </Stage>
  );
}

export const avatarTalk2 = defineScene({
  key: "avatar-talk",
  version: 2,
  minMs: 1500,
  maxMs: 10_000,
  retired: true,
  requires: "avatar",
  description:
    "The channel's presenter talking to camera in a portrait window, mouth synced to the voice; an optional short headline (≤ 6 words) above. For the hook, an opinion or a transition between visual scenes.",
  propsSchema: props,
  component: AvatarTalk2,
  defaultProps: { headline: "Here is the trick" },
});
