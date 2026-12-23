import { AbsoluteFill, interpolate } from "remotion";
import { z } from "zod";
import { Avatar } from "../avatar/avatar.js";
import { defineScene } from "../scene.js";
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
  requires: "avatar",
  description:
    "The channel's presenter talking to camera, mouth synced to the voice; an optional short headline (≤ 6 words) above. For the hook, an opinion or a transition between visual scenes.",
  propsSchema: props,
  component: AvatarTalk,
  defaultProps: { headline: "Here is the trick" },
});
