import type { BrandKit, StoryboardPlan, ThumbnailIdea } from "@media/schema";
import {
  thumbnailLayout,
  ThumbnailSettings,
  type ThumbnailLayoutName,
} from "./layouts.js";
import { mix, paintOf, styleOf, type ThumbnailStyle } from "./tone.js";
import { lineEm } from "../clear.js";
import { arrange, FACES, typeOf, type Face } from "./type.js";

// Where the words of each layout stand and how large they are, as data: the
// drawing reads it, and so do the checks, in the browser and in the worker.

/** One text on the image. */
export interface ThumbnailBlock {
  /** Which of `words` it is; null for the idea's small note. */
  line: number | null;
  lines: string[];
  size: number;
  face: Face;
  align: "left" | "center" | "right";
  x: number;
  y: number;
  width: number;
  height: number;
  colour: string;
  /** The flat colour under it; null on a picture, which only the drawn image can tell. */
  on: string | null;
  /** It stands on a label or in a bubble of this colour, with this much room around it. */
  label?: { colour: string; padX: number; padY: number };
}

export type ThumbnailWish = Pick<
  ThumbnailIdea,
  "layout" | "settings" | "pictures" | "words" | "credit"
>;

export interface ThumbnailDrawn {
  layout: ThumbnailLayoutName;
  settings: ThumbnailSettings;
  style: ThumbnailStyle;
  blocks: ThumbnailBlock[];
}

/** The middle square, with a little air. */
const TOP = 440;
const BOTTOM = 1484;
const LEFT = 80;
const WIDTH = 920;

interface Ask {
  face?: Face;
  x?: number;
  width?: number;
  /** The most it may take of the height, and its largest size. */
  tall: number;
  max: number;
  align?: ThumbnailBlock["align"];
  colour: string;
  on: string | null;
  upper?: boolean;
  label?: ThumbnailBlock["label"];
}
type Where = { top: number } | { bottom: number } | { middle: number };

function block(
  text: string,
  line: number | null,
  where: Where,
  ask: Ask,
): ThumbnailBlock {
  const { face = "sans", x = LEFT, width = WIDTH, label } = ask;
  const padX = label?.padX ?? 0;
  const padY = label?.padY ?? 0;
  const said = ask.upper ? text.toLocaleUpperCase() : text;
  const { lines, size } = arrange(
    said,
    width - 2 * padX,
    ask.tall - 2 * padY,
    ask.max,
    face,
  );
  const height = lines.length * size * FACES[face].leading + 2 * padY;
  const y =
    "top" in where
      ? where.top
      : "bottom" in where
        ? where.bottom - height
        : where.middle - height / 2;
  return {
    line,
    lines,
    size,
    face,
    align: ask.align ?? "left",
    x,
    y,
    width,
    height,
    colour: ask.colour,
    on: label?.colour ?? ask.on,
    ...(label && { label }),
  };
}

const endOf = (b: ThumbnailBlock) => b.y + b.height;

interface Words {
  words: readonly string[];
  settings: ThumbnailSettings;
  style: ThumbnailStyle;
  pictures: number;
}
type Place = (d: Words) => ThumbnailBlock[];

/** Two lines at the foot, or at the top, of a picture. */
const onPicture: Place = ({ words: [big = "", small], settings, style }) => {
  const { ink, accent } = style.tone;
  const face = settings.font ?? (style.sober ? "serif" : "sans");
  const ask = { face, on: null };
  const first = {
    ...ask,
    colour: ink,
    max: face === "serif" ? 280 : 250,
    tall: small ? 330 : 440,
  };
  const second = {
    ...ask,
    colour: accent,
    max: face === "serif" ? 190 : 170,
    tall: 220,
  };
  if (settings.place === "top") {
    const a = block(big, 0, { top: TOP }, first);
    return small ? [a, block(small, 1, { top: endOf(a) + 14 }, second)] : [a];
  }
  if (!small) return [block(big, 0, { bottom: BOTTOM }, first)];
  const b = block(small, 1, { bottom: BOTTOM }, second);
  return [block(big, 0, { bottom: b.y - 14 }, first), b];
};

const halves: Place = ({
  words: [a = "", b = ""],
  settings,
  style,
  pictures,
}) => {
  const { tone, sober } = style;
  const face = settings.font ?? (sober ? "serif" : "sans");
  if (pictures === 0) {
    const lower = halvesGround(style);
    const calm = mix(tone.ink, tone.ground, 0.62);
    const upper = block(
      a,
      0,
      { bottom: 915 },
      {
        face,
        colour: calm,
        on: tone.ground,
        max: 230,
        tall: settings.note ? 300 : 440,
      },
    );
    const note =
      settings.note &&
      block(
        settings.note,
        null,
        { bottom: upper.y - 20 },
        {
          face: "mono",
          colour: calm,
          on: tone.ground,
          max: 74,
          tall: 190,
        },
      );
    return [
      ...(note ? [note] : []),
      upper,
      block(
        b,
        1,
        { top: 1010 },
        {
          face,
          colour: tone.accent,
          on: lower,
          max: 420,
          tall: 460,
        },
      ),
    ];
  }
  const max = face === "serif" ? 230 : 240;
  const lowerOn = pictures === 1 ? halvesGround(style) : null;
  return [
    block(
      a,
      0,
      { bottom: 925 },
      { face, colour: tone.ink, on: null, max, tall: 330 },
    ),
    block(b, 1, pictures === 1 ? { top: 1020 } : { bottom: BOTTOM }, {
      face,
      colour: sober ? tone.ink : tone.accent,
      on: lowerOn,
      max: pictures === 1 ? 330 : max,
      tall: pictures === 1 ? 460 : 330,
    }),
  ];
};
/** The lower ground of two halves without a picture. */
export const halvesGround = ({ tone }: ThumbnailStyle): string =>
  mix(tone.ink, tone.ground, tone.side === "dark" ? 0.1 : 0.08);

const number: Place = ({
  words: [figure = "", what = ""],
  settings,
  style,
  pictures,
}) => {
  const paint = paintOf(style, pictures ? "ground" : settings.paint);
  const on = pictures ? null : paint.ground;
  if (pictures) {
    const b = block(
      what,
      1,
      { bottom: BOTTOM },
      { colour: paint.ink, on, max: 150, tall: 280 },
    );
    return [
      block(
        figure,
        0,
        { bottom: b.y - 6 },
        { colour: paint.strong, on, max: 480, tall: 480 },
      ),
      b,
    ];
  }
  const a = { colour: paint.strong, on, max: 760, tall: 660 };
  const b = { colour: paint.ink, on, max: 175, tall: 350 };
  const tall =
    block(figure, 0, { top: 0 }, a).height +
    block(what, 1, { top: 0 }, b).height;
  const first = block(figure, 0, { top: 960 - tall / 2 }, a);
  return [first, block(what, 1, { top: endOf(first) + 10 }, b)];
};

const poster: Place = ({ words: [head = "", foot], style }) => {
  const { tone } = style;
  const paper = {
    on: tone.ground,
    x: 120,
    width: 840,
    align: "center",
  } as const;
  return [
    block(
      head,
      0,
      { middle: 580 },
      {
        ...paper,
        face: "serif",
        colour: tone.ink,
        upper: true,
        max: 330,
        tall: 280,
      },
    ),
    ...(foot
      ? [
          block(
            foot,
            1,
            { middle: 1412 },
            {
              ...paper,
              colour: style.sober ? tone.ink : tone.alert,
              max: 150,
              tall: 170,
            },
          ),
        ]
      : []),
  ];
};

const BUBBLE = { padX: 62, padY: 40 };
const message: Place = ({ words, style, pictures }) => {
  const { tone } = style;
  const bubble = (i: number, where: Where, tall: number): ThumbnailBlock => {
    const mine = i % 2 === 0;
    const wide = block(words[i]!, i, where, {
      colour: mine ? tone.onAccent : tone.onCard,
      on: null,
      max: 190,
      tall,
      width: 860,
      label: { ...BUBBLE, colour: mine ? tone.accent : tone.card },
    });
    // A bubble is as wide as what it says.
    const width = tight(wide);
    return { ...wide, width, x: mine ? LEFT + WIDTH - width : LEFT };
  };
  if (pictures > 0) {
    const first = bubble(0, { top: TOP }, 360);
    return words[1]
      ? [
          first,
          block(
            words[1],
            1,
            { top: endOf(first) + 40 },
            {
              colour: tone.ink,
              on: null,
              max: 190,
              tall: 380,
            },
          ),
        ]
      : [first];
  }
  const tall = words.length === 1 ? 620 : words.length === 2 ? 480 : 310;
  const gap = 44;
  const made = words.map((_, i) => bubble(i, { top: 0 }, tall));
  const all = made.reduce((n, b) => n + b.height + gap, -gap);
  let y = 960 - all / 2;
  return made.map((b) => {
    const at = { ...b, y };
    y += b.height + gap;
    return at;
  });
};

const underShape: Place = ({ words: [big = "", small], settings, style }) => {
  const paint = paintOf(style, settings.paint);
  const face = settings.font ?? (style.sober ? "serif" : "sans");
  const ask = { face, align: "center", on: paint.ground } as const;
  const a = block(
    big,
    0,
    { top: 1112 },
    {
      ...ask,
      colour: paint.ink,
      max: 200,
      tall: small ? 230 : 372,
    },
  );
  return small
    ? [
        a,
        block(
          small,
          1,
          { top: endOf(a) + 10 },
          { ...ask, colour: paint.strong, max: 120, tall: 130 },
        ),
      ]
    : [a];
};

const band: Place = ({ words: [big = "", small], style }) => {
  const ground = bandGround(style);
  const ask = { align: "center", on: ground } as const;
  const a = {
    ...ask,
    colour: style.tone.ink,
    max: 260,
    tall: small ? 300 : 440,
  };
  const b = { ...ask, colour: style.tone.accent, max: 150, tall: 150 };
  const tall =
    block(big, 0, { top: 0 }, a).height +
    (small ? block(small, 1, { top: 0 }, b).height + 14 : 0);
  const first = block(big, 0, { top: 960 - tall / 2 }, a);
  return small
    ? [first, block(small, 1, { top: endOf(first) + 14 }, b)]
    : [first];
};
export const bandGround = ({ tone }: ThumbnailStyle): string => tone.ground;

const labels: Place = ({ words, settings, style }) => {
  const { tone, sober } = style;
  const label = (i: number): Ask => ({
    colour: i === 0 ? (sober ? tone.onCard : tone.onAlert) : tone.onCard,
    on: null,
    align: "center",
    max: i === 0 ? 220 : 175,
    tall: i === 0 ? 290 : 230,
    label: {
      colour: i === 0 && !sober ? tone.alert : tone.card,
      padX: 34,
      padY: 22,
    },
  });
  const both = words.slice(0, 2);
  const made = both.map((w, i) => {
    const b = block(w, i, { top: 0 }, label(i));
    const width = tight(b);
    return { ...b, width, x: 540 - width / 2 };
  });
  const all = made.reduce((n, b) => n + b.height, 0);
  let y = settings.place === "top" ? TOP : BOTTOM - all;
  return made.map((b) => {
    const at = { ...b, y };
    y += b.height;
    return at;
  });
};

const underFrame: Place = ({ words: [big = "", small], style }) => {
  const { tone } = style;
  const ask = { face: "serif", on: tone.ground } as const;
  const a = block(
    big,
    0,
    { top: 1118 },
    {
      ...ask,
      colour: tone.ink,
      max: 210,
      tall: small ? 240 : 366,
    },
  );
  return small
    ? [
        a,
        block(
          small,
          1,
          { top: endOf(a) + 12 },
          {
            ...ask,
            colour: mix(tone.ink, tone.ground, 0.66),
            max: 112,
            tall: 112,
          },
        ),
      ]
    : [a];
};

export const BANNER = { top: 1280, bottom: 700 } as const;
const banner: Place = ({ words: [word = ""], settings, style }) => {
  const paint = bannerPaint(settings, style);
  const middle =
    settings.place === "top" ? BANNER.bottom - 60 : BANNER.top - 40;
  return [
    block(
      word,
      0,
      { middle },
      {
        align: "center",
        colour: paint.ink,
        on: paint.ground,
        x: 100,
        width: 880,
        max: 290,
        tall: 380,
      },
    ),
  ];
};
export const bannerPaint = (
  settings: ThumbnailSettings,
  style: ThumbnailStyle,
) =>
  settings.paint === "alert" && !style.sober
    ? paintOf(style, "alert")
    : { ground: style.tone.accent, ink: style.tone.onAccent };

const quoted: Place = ({ words: [said = "", who], style }) => {
  const { tone } = style;
  const ask = { on: tone.ground } as const;
  const bare = said.replace(/^["“«\s]+|["”»\s]+$/g, "");
  const a = block(
    `“${bare}”`,
    0,
    { top: 850 },
    {
      ...ask,
      face: "serif",
      colour: tone.ink,
      max: 230,
      tall: who ? 500 : 620,
    },
  );
  return who
    ? [
        a,
        block(
          who,
          1,
          { top: endOf(a) + 20 },
          { ...ask, colour: tone.accent, max: 104, tall: 110 },
        ),
      ]
    : [a];
};

/** Where the keys or the shape of a plain card stand. */
export const CARD_ART = { top: 440, size: 430 } as const;
const card: Place = ({ words: [big = "", small], settings, style }) => {
  const paint = paintOf(style, settings.paint);
  const art = settings.keys !== undefined || settings.glyph !== undefined;
  const face = settings.font ?? (style.sober ? "serif" : "sans");
  const ask = {
    face,
    on: paint.ground,
    align: art ? "center" : "left",
  } as const;
  const a: Ask = {
    ...ask,
    colour: paint.ink,
    max: art ? 200 : 330,
    tall: art ? (small ? 330 : 460) : small ? 660 : 860,
  };
  const b: Ask = {
    ...ask,
    colour: paint.strong,
    max: art ? 130 : 200,
    tall: art ? 140 : 230,
  };
  const note = (y: number): ThumbnailBlock[] =>
    settings.note
      ? [
          block(
            settings.note,
            null,
            { bottom: y - 26 },
            {
              face: "mono",
              on: paint.ground,
              align: ask.align,
              colour: mix(paint.ink, paint.ground, 0.72),
              max: 74,
              tall: 100,
            },
          ),
        ]
      : [];
  if (art) {
    const first = block(big, 0, { top: 1010 }, a);
    return small
      ? [first, block(small, 1, { top: endOf(first) + 14 }, b)]
      : [first];
  }
  const tall =
    block(big, 0, { top: 0 }, a).height +
    (small ? block(small, 1, { top: 0 }, b).height + 20 : 0);
  const from = Math.max(settings.note ? 560 : TOP, 960 - tall / 2);
  const first = block(big, 0, { top: from }, a);
  return [
    ...note(from),
    first,
    ...(small ? [block(small, 1, { top: endOf(first) + 20 }, b)] : []),
  ];
};

const PLACES: Record<ThumbnailLayoutName, Place> = {
  "full-picture": onPicture,
  "two-halves": halves,
  "big-number": number,
  poster,
  message,
  shape: underShape,
  pattern: band,
  "close-up": labels,
  "film-frame": underFrame,
  banner,
  quote: quoted,
  "plain-card": card,
};

/** A label holds its longest line, and no more. */
function tight(b: ThumbnailBlock): number {
  const type = typeOf(b.face);
  const longest = Math.max(...b.lines.map((l) => lineEm(l, type)));
  return Math.min(b.width, longest * b.size + 2 * (b.label?.padX ?? 0));
}

/** The side a layout is printed on, whatever the video opens on. */
const OWN_SIDE: Partial<Record<ThumbnailLayoutName, "dark" | "light">> = {
  poster: "light",
  "film-frame": "dark",
};

/** A design as it is drawn. A layout this version does not know becomes a plain card. */
export function drawnThumbnail(
  design: ThumbnailWish,
  plan: StoryboardPlan,
  brandKit: BrandKit,
): ThumbnailDrawn {
  const known = thumbnailLayout(design.layout);
  const layout = known?.name ?? "plain-card";
  const info = known ?? thumbnailLayout("plain-card")!;
  const read = ThumbnailSettings.parse(design.settings);
  const own = OWN_SIDE[layout];
  const settings = {
    ...(Object.fromEntries(
      Object.entries(read).filter(([k]) =>
        (info.settings as readonly string[]).includes(k),
      ),
    ) as ThumbnailSettings),
    ...(own && !read.side && { side: own }),
  };
  const style = styleOf(plan, brandKit, settings);
  return {
    layout,
    settings,
    style,
    blocks: PLACES[layout]({
      words: design.words.slice(0, info.words.length),
      settings,
      style,
      pictures: Math.min(design.pictures.length, info.pictures.max),
    }),
  };
}
