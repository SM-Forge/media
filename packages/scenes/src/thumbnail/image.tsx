import type {
  AvatarLook,
  BrandKit,
  ScriptOutput,
  StoryboardPlan,
  ThumbnailDesign,
  ThumbnailIdea,
  ThumbnailPicture,
} from "@media/schema";
import { safeZoneFor, THUMBNAIL_SIZE } from "@media/schema";
import { useMemo, type CSSProperties, type ReactNode } from "react";
import { AbsoluteFill } from "remotion";
import { AvatarProvider } from "../avatar/avatar.js";
import { fade, UPRIGHT_SERIF_CSS, useBrand } from "../brand.js";
import { PlaceProvider } from "../clear.js";
import { Ground } from "../finish.js";
import { GLYPHS, type GlyphName } from "../glyphs.js";
import { LookProvider } from "../look.js";
import { VisualsProvider, type SceneVisual } from "../visuals.js";
import {
  bandGround,
  bannerPaint,
  CARD_ART,
  drawnThumbnail,
  halvesGround,
  type ThumbnailBlock,
  type ThumbnailDrawn,
} from "./blocks.js";
import { Picture, type Box, type Sources } from "./picture.js";
import { isDark, mix, paintOf } from "./tone.js";
import { FACES } from "./type.js";

export interface ThumbnailImageProps extends Record<string, unknown> {
  design: ThumbnailIdea | ThumbnailDesign;
  /** The storyboard's plan: its look and side, its drawings and its scenes. */
  plan: StoryboardPlan;
  /** The research's pictures, with where they load from. */
  visuals: readonly SceneVisual[];
  brandKit: BrandKit;
  /** For a frame of a scene that shows the avatar. */
  avatar?: AvatarLook | null;
  /** With it, a drawing and a frame stand at the word they wait for, as in the film. */
  script?: ScriptOutput;
  /** For the worker: the image without its words, or its first picture alone. */
  only?: "ground" | "picture";
}

/** How a Remotion composition or player shows a `ThumbnailImage`: its first frame. */
export const THUMBNAIL_COMPOSITION_ID = "Thumbnail";
export const THUMBNAIL_PLAYER = {
  compositionWidth: THUMBNAIL_SIZE.width,
  compositionHeight: THUMBNAIL_SIZE.height,
  fps: 30,
  /** Longer than any scene, so that a frame of one is there to be shown. */
  durationInFrames: 900,
  frameToDisplay: 0,
} as const;

const { width: W, height: H } = THUMBNAIL_SIZE;
const FULL: Box = { x: 0, y: 0, width: W, height: H };

interface Parts {
  drawn: ThumbnailDrawn;
  pictures: readonly ThumbnailPicture[];
  sources: Sources;
}

const at = (box: Box, more?: CSSProperties): CSSProperties => ({
  position: "absolute",
  left: box.x,
  top: box.y,
  width: box.width,
  height: box.height,
  ...more,
});

function Words({ block: b }: { block: ThumbnailBlock }) {
  const brand = useBrand();
  const { weight, tracking, leading } = FACES[b.face];
  return (
    <div
      data-thumbnail-line={b.line ?? "note"}
      style={at(b, {
        boxSizing: "border-box",
        padding: b.label && `${b.label.padY}px 0`,
        fontFamily: {
          sans: brand.font,
          serif: UPRIGHT_SERIF_CSS,
          mono: brand.mono,
        }[b.face],
        fontWeight: weight,
        fontSize: b.size,
        lineHeight: leading,
        letterSpacing: `${tracking}em`,
        // The last letter's tracking would pull centred words to the left.
        textIndent: b.align === "center" ? `${-tracking / 2}em` : undefined,
        textAlign: b.label ? "center" : b.align,
        color: b.colour,
        whiteSpace: "pre",
      })}
    >
      {b.lines.join("\n")}
    </div>
  );
}

/** From clear to the ground's colour, and it stays so to the edge: up, or down. */
function Shade({
  colour,
  from,
  full,
  to,
  most = 90,
}: {
  colour: string;
  from: number;
  full: number;
  /** The edge it runs to. */
  to: number;
  most?: number;
}) {
  const up = to < from;
  const box = up
    ? { x: 0, y: to, width: W, height: from - to }
    : { x: 0, y: from, width: W, height: to - from };
  const part = Math.min(95, (Math.abs(full - from) / box.height) * 100);
  const half = fade(colour, most * 0.55);
  return (
    <div
      style={at(box, {
        background: `linear-gradient(to ${up ? "top" : "bottom"}, transparent, ${half} ${part * 0.55}%, ${fade(colour, most)} ${part}%, ${fade(colour, Math.min(100, most + 8))})`,
      })}
    />
  );
}

const filterOf = ({ settings, style }: ThumbnailDrawn): string =>
  [
    "contrast(1.08)",
    settings.grey ? "grayscale(1)" : `saturate(${style.sober ? 0.9 : 1.06})`,
  ].join(" ");

/** The tops and the feet of the words, all together. */
const extent = (blocks: readonly ThumbnailBlock[]) => ({
  top: Math.min(...blocks.map((b) => b.y)),
  bottom: Math.max(...blocks.map((b) => b.y + b.height)),
});

function FullPicture({ drawn, pictures, sources }: Parts) {
  const { tone } = drawn.style;
  const { top, bottom } = extent(drawn.blocks);
  const above = drawn.settings.place !== "top";
  return (
    <>
      <Picture
        picture={pictures[0]}
        sources={sources}
        box={FULL}
        area={
          above
            ? { x: 0, y: 130, width: W, height: Math.max(430, top - 190) }
            : { x: 0, y: bottom + 30, width: W, height: H - bottom - 160 }
        }
        settings={drawn.settings}
        filter={filterOf(drawn)}
      />
      {drawn.settings.shade !== false &&
        (above ? (
          <Shade colour={tone.ground} from={top - 330} full={top + 70} to={H} />
        ) : (
          <Shade
            colour={tone.ground}
            from={bottom + 330}
            full={bottom - 70}
            to={0}
          />
        ))}
    </>
  );
}

const HALF = H / 2;
function TwoHalves({ drawn, pictures, sources }: Parts) {
  const { style, settings, blocks } = drawn;
  const { tone } = style;
  const half = (i: number, box: Box, clear: Box) => {
    const words = blocks.find((b) => b.line === i);
    return (
      <>
        <Picture
          picture={pictures[i]}
          sources={sources}
          box={box}
          area={clear}
          settings={settings}
          filter={filterOf(drawn)}
        />
        {words && pictures[i] && (
          <div style={at(box, { overflow: "hidden" })}>
            <div style={at({ x: 0, y: -box.y, width: W, height: H })}>
              {i === 0 ? (
                <Shade
                  colour={tone.ground}
                  from={words.y - 230}
                  full={words.y + 60}
                  to={box.y + box.height}
                  most={82}
                />
              ) : (
                // The picture goes on under the words.
                <div
                  style={at(
                    {
                      x: 0,
                      y: words.y - 190,
                      width: W,
                      height: words.height + 480,
                    },
                    {
                      background: `linear-gradient(transparent, ${fade(tone.ground, 76)} 200px, ${fade(tone.ground, 76)} ${words.height + 180}px, transparent)`,
                    },
                  )}
                />
              )}
            </div>
          </div>
        )}
      </>
    );
  };
  return (
    <>
      <div style={at({ ...FULL, height: HALF }, { background: tone.ground })} />
      <div
        style={at(
          { ...FULL, y: HALF, height: HALF },
          { background: halvesGround(style) },
        )}
      />
      {half(
        0,
        { ...FULL, height: HALF },
        { x: 0, y: 90, width: W, height: 640 },
      )}
      {half(
        1,
        { ...FULL, y: HALF, height: HALF },
        { x: 0, y: 40, width: W, height: 640 },
      )}
      {pictures.length > 0 && (
        <div
          style={at(
            { x: 0, y: HALF - 7, width: W, height: 14 },
            { background: tone.card },
          )}
        />
      )}
    </>
  );
}

/** A flat colour with a little light on it; the look's own ground for the video's own colours. */
function Flat({ drawn }: { drawn: ThumbnailDrawn }) {
  const { settings, style } = drawn;
  const { ground } = paintOf(style, settings.paint);
  // What orbits at night, and the weave of dark paper, would run through words.
  const calm = style.look === "bold" || style.look === "print";
  if (!settings.paint && (calm || style.tone.side === "light"))
    if (style.look !== "night") return <Ground />;
  if (!settings.paint)
    return (
      <AbsoluteFill
        style={{
          background: `radial-gradient(1100px 1000px at 40% 32%, ${style.tone.glow}, ${ground} 78%)`,
        }}
      />
    );
  const [light, dark] = isDark(ground) ? [0.88, 0.96] : [0.8, 0.94];
  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(1100px 1200px at 50% 38%, ${mix(ground, style.tone.card, light)}, ${ground} 62%, ${mix(ground, style.toneOf("dark").ground, dark)})`,
      }}
    />
  );
}

function BigNumber({ drawn, pictures, sources }: Parts) {
  const { top } = extent(drawn.blocks);
  if (pictures.length === 0) return <Flat drawn={drawn} />;
  return (
    <>
      <Picture
        picture={pictures[0]}
        sources={sources}
        box={FULL}
        area={{ x: 0, y: 110, width: W, height: Math.max(560, top - 100) }}
        settings={drawn.settings}
        filter={filterOf(drawn)}
      />
      <Shade
        colour={drawn.style.tone.ground}
        from={top - 260}
        full={top + 130}
        to={H}
      />
    </>
  );
}

function Poster({ drawn, pictures, sources }: Parts) {
  const { tone } = drawn.style;
  const window = { x: 160, y: 740, width: 760, height: 560 };
  const edge = 12;
  return (
    <>
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at 50% 45%, ${mix(tone.ground, tone.card, 0.5)}, ${mix(tone.ground, tone.ink, 0.88)})`,
        }}
      />
      <div
        style={{
          position: "absolute",
          inset: 46,
          border: `${edge}px solid ${tone.ink}`,
        }}
      />
      <Picture
        picture={pictures[0]}
        sources={sources}
        box={window}
        settings={drawn.settings}
        filter={
          drawn.settings.grey === false
            ? "contrast(1.08)"
            : "grayscale(1) sepia(0.3) contrast(1.12) brightness(1.02)"
        }
        style={{ outline: `${edge}px solid ${tone.ink}` }}
      />
    </>
  );
}

function Message({ drawn, pictures, sources }: Parts) {
  if (pictures.length === 0) return <Flat drawn={drawn} />;
  const { bottom } = extent(drawn.blocks);
  const { tone } = drawn.style;
  const from = Math.min(1000, bottom - 60);
  return (
    <>
      <Picture
        picture={pictures[0]}
        sources={sources}
        box={{ x: 0, y: from - 260, width: W, height: H - from + 260 }}
        area={{ x: 0, y: 330, width: W, height: H - from - 130 }}
        settings={drawn.settings}
        filter={filterOf(drawn)}
      />
      <Shade
        colour={tone.ground}
        from={bottom + 260}
        full={bottom - 40}
        to={0}
        most={96}
      />
    </>
  );
}

/** A shape of the library as a mask, a hole in it a hole in the picture. */
const maskOf = (glyph: GlyphName): CSSProperties => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill-rule="evenodd" d="${GLYPHS[glyph]}"/></svg>`;
  const mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}") 0 0 / 100% 100% no-repeat`;
  return { mask, WebkitMask: mask };
};
/** Without holes, for a shape filled with a picture. */
const DEFAULT_SHAPE: GlyphName = "dot";

function Shape({ drawn, pictures, sources }: Parts) {
  const size = 760;
  return (
    <>
      <Flat drawn={drawn} />
      <Picture
        picture={pictures[0]}
        sources={sources}
        box={{ x: 540 - size / 2, y: 330, width: size, height: size }}
        settings={drawn.settings}
        filter={`${filterOf(drawn)} contrast(1.08)`}
        style={maskOf(drawn.settings.glyph ?? DEFAULT_SHAPE)}
      />
    </>
  );
}

function Pattern({ drawn }: Parts) {
  const brand = useBrand();
  const { settings, style, blocks } = drawn;
  const paint = paintOf(style, settings.paint ?? "accent");
  const { top, bottom } = extent(blocks);
  const { glyph, signs = "?" } = settings;
  const sign = mix(paint.ink, paint.ground, 0.62);
  const air = 84;
  return (
    <AbsoluteFill style={{ background: paint.ground, overflow: "hidden" }}>
      {glyph ? (
        Array.from({ length: 11 * 6 }, (_, i) => {
          const row = Math.floor(i / 6);
          return (
            <div
              key={i}
              style={at(
                {
                  x: (i % 6) * 214 - (row % 2 ? 160 : 53),
                  y: row * 184 - 40,
                  width: 150,
                  height: 150,
                },
                { background: sign, ...maskOf(glyph) },
              )}
            />
          );
        })
      ) : (
        <div
          style={{
            position: "absolute",
            left: -40,
            top: -30,
            fontFamily: brand.mono,
            fontWeight: 800,
            fontSize: 98,
            lineHeight: "80px",
            letterSpacing: "-0.04em",
            color: sign,
            whiteSpace: "pre",
          }}
        >
          {Array.from({ length: 26 }, () =>
            Array.from({ length: 24 }, () => signs)
              .join(" ")
              .slice(0, 26),
          ).join("\n")}
        </div>
      )}
      <div
        style={at(
          { x: 0, y: top - air, width: W, height: bottom - top + 2 * air },
          { background: bandGround(style) },
        )}
      />
    </AbsoluteFill>
  );
}

function CloseUp({ drawn, pictures, sources }: Parts) {
  const { top, bottom } = extent(drawn.blocks);
  const over = drawn.settings.place === "top";
  return (
    <Picture
      picture={pictures[0]}
      sources={sources}
      box={FULL}
      area={
        over
          ? { x: 0, y: bottom, width: W, height: H - bottom - 100 }
          : { x: 0, y: 100, width: W, height: top - 100 }
      }
      settings={drawn.settings}
      filter={filterOf(drawn)}
    />
  );
}

function FilmFrame({ drawn, pictures, sources }: Parts) {
  const { ground } = drawn.style.tone;
  return (
    <AbsoluteFill style={{ background: ground }}>
      <Picture
        picture={pictures[0]}
        sources={sources}
        box={{ x: 0, y: 330, width: W, height: 740 }}
        settings={drawn.settings}
        filter={filterOf(drawn)}
      />
    </AbsoluteFill>
  );
}

const TILT = -5;
function Banner({ drawn, pictures, sources }: Parts) {
  const { settings, style, blocks } = drawn;
  const top = settings.place === "top";
  const word = blocks[0]!;
  const paint = bannerPaint(settings, style);
  return (
    <>
      <Picture
        picture={pictures[0]}
        sources={sources}
        box={FULL}
        area={
          top
            ? { x: 0, y: 880, width: W, height: 860 }
            : { x: 0, y: 130, width: W, height: 880 }
        }
        settings={settings}
        filter={`${filterOf(drawn)} contrast(1.06)`}
      />
      <div
        style={at(
          { x: -60, y: word.y - 56, width: W + 120, height: word.height + 112 },
          {
            background: paint.ground,
            transform: `rotate(${tiltOf(drawn)}deg)`,
            boxShadow: `0 18px 60px ${fade(style.toneOf("dark").ground, 45)}`,
          },
        )}
      />
    </>
  );
}

function Quote({ drawn, pictures, sources }: Parts) {
  const { tone } = drawn.style;
  return (
    <AbsoluteFill style={{ background: tone.ground }}>
      <Picture
        picture={pictures[0]}
        sources={sources}
        box={{ x: 0, y: 0, width: W, height: 800 }}
        area={{ x: 0, y: 100, width: W, height: 700 }}
        settings={drawn.settings}
        filter={filterOf(drawn)}
      />
    </AbsoluteFill>
  );
}

/** One key of a keyboard, a little turned. */
function Key({
  text,
  box,
  turn,
  drawn,
}: {
  text: string;
  box: Box;
  turn: number;
  drawn: ThumbnailDrawn;
}) {
  const brand = useBrand();
  const s = box.width;
  const light = drawn.style.toneOf("light");
  const dark = drawn.style.toneOf("dark");
  const side = mix(light.card, dark.ground, 0.62);
  return (
    <div
      style={at(box, {
        transform: `rotate(${turn}deg)`,
        borderRadius: s * 0.19,
        background: `linear-gradient(${mix(light.card, dark.ground, 0.85)}, ${side})`,
        boxShadow: `0 ${s * 0.075}px 0 ${mix(light.card, dark.ground, 0.42)}, 0 ${s * 0.16}px ${s * 0.18}px ${fade(dark.ground, 70)}`,
      })}
    >
      <div
        style={{
          position: "absolute",
          left: s * 0.09,
          right: s * 0.09,
          top: s * 0.045,
          bottom: s * 0.13,
          borderRadius: s * 0.15,
          background: light.card,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          fontFamily: brand.mono,
          fontWeight: 800,
          fontSize: Math.min(s * 0.56, (s * 1.15) / text.length),
          color: light.onCard,
        }}
      >
        {text}
      </div>
    </div>
  );
}

function PlainCard({ drawn }: Parts) {
  const { settings, style } = drawn;
  const paint = paintOf(style, settings.paint);
  const keys = settings.keys?.split(" ") ?? [];
  const { top, size } = CARD_ART;
  const each = Math.min(size, (920 - (keys.length - 1) * 30) / keys.length);
  const from = 540 - (keys.length * (each + 30) - 30) / 2;
  return (
    <>
      <Flat drawn={drawn} />
      {keys.length > 0
        ? keys.map((k, i) => (
            <Key
              key={i}
              text={k}
              drawn={drawn}
              turn={style.sober ? 0 : i % 2 ? 6 : -7}
              box={{
                x: from + i * (each + 30),
                y: top + (size - each) / 2 + (i % 2 ? 36 : 0),
                width: each,
                height: each,
              }}
            />
          ))
        : settings.glyph && (
            <div
              style={at(
                {
                  x: 540 - size * 0.58,
                  y: top - 30,
                  width: size * 1.16,
                  height: size * 1.16,
                },
                { background: paint.strong, ...maskOf(settings.glyph) },
              )}
            />
          )}
    </>
  );
}

const DRAW: Record<ThumbnailDrawn["layout"], (p: Parts) => ReactNode> = {
  "full-picture": FullPicture,
  "two-halves": TwoHalves,
  "big-number": BigNumber,
  poster: Poster,
  message: Message,
  shape: Shape,
  pattern: Pattern,
  "close-up": CloseUp,
  "film-frame": FilmFrame,
  banner: Banner,
  quote: Quote,
  "plain-card": PlainCard,
};

const tiltOf = ({ layout, style }: ThumbnailDrawn): number =>
  layout === "banner" && !style.sober ? TILT : 0;

/** A label that stands behind its words; the first bubble of a talk has its tail on its own side. */
function Labels({ drawn }: { drawn: ThumbnailDrawn }) {
  const bubble = drawn.layout === "message";
  return drawn.blocks.map(
    (b, i) =>
      b.label && (
        <div
          key={i}
          style={at(b, {
            background: b.label.colour,
            borderRadius: !bubble
              ? 10
              : i % 2
                ? "84px 84px 84px 18px"
                : "84px 84px 18px 84px",
          })}
        />
      ),
  );
}

/** Who made the picture: very small, under every cut. */
function Credit({ text, drawn }: { text: string; drawn: ThumbnailDrawn }) {
  const brand = useBrand();
  const { ground, ink } = drawn.style.toneOf("dark");
  return (
    <div
      data-thumbnail-credit=""
      style={{
        position: "absolute",
        right: 74,
        bottom: 72,
        maxWidth: 860,
        padding: "0.25em 0.55em",
        borderRadius: 8,
        background: fade(ground, 62),
        color: ink,
        fontFamily: brand.font,
        fontWeight: 500,
        fontSize: 24,
        lineHeight: 1.25,
        textAlign: "right",
      }}
    >
      {text}
    </div>
  );
}

/**
 * A thumbnail (V12-100), 1080 × 1920: drawn the same in the page, while the
 * owner changes its words, and by the worker's still renderer. It needs
 * Remotion around it: a `Thumbnail` or `Player` with `THUMBNAIL_PLAYER`.
 */
export function ThumbnailImage({
  design,
  plan,
  visuals,
  brandKit,
  avatar,
  script,
  only,
}: ThumbnailImageProps) {
  const drawn = useMemo(
    () => drawnThumbnail(design, plan, brandKit),
    [design, plan, brandKit],
  );
  const { style, layout, blocks } = drawn;
  const Layout = DRAW[layout];
  const sources = { plan, visuals, script };
  const tilt = tiltOf(drawn);
  const image =
    only === "picture" ? (
      <Picture
        picture={design.pictures[0]}
        sources={sources}
        box={FULL}
        settings={drawn.settings}
      />
    ) : (
      <>
        <Layout drawn={drawn} pictures={design.pictures} sources={sources} />
        <Labels drawn={drawn} />
        {only !== "ground" && (
          <AbsoluteFill
            style={
              tilt
                ? {
                    transform: `rotate(${tilt}deg)`,
                    transformOrigin: `540px ${blocks[0]!.y + blocks[0]!.height / 2}px`,
                  }
                : undefined
            }
          >
            {blocks.map((b, i) => (
              <Words key={i} block={b} />
            ))}
          </AbsoluteFill>
        )}
        {only !== "ground" && design.credit && (
          <Credit text={design.credit} drawn={drawn} />
        )}
      </>
    );
  const looked = (
    <LookProvider
      name={style.look}
      side={style.tone.side}
      sober={style.sober}
      kit={brandKit}
    >
      <AbsoluteFill
        data-thumbnail={layout}
        style={{ background: style.tone.ground, overflow: "hidden" }}
      >
        {image}
      </AbsoluteFill>
    </LookProvider>
  );
  return (
    <VisualsProvider visuals={visuals}>
      <PlaceProvider zone={NO_CUT}>
        {avatar ? (
          <AvatarProvider look={avatar} cues={[]}>
            {looked}
          </AvatarProvider>
        ) : (
          looked
        )}
      </PlaceProvider>
    </VisualsProvider>
  );
}
const NO_CUT = safeZoneFor([]);
