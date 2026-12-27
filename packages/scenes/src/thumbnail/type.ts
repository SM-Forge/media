import { largest, sized, type Lines, type Type } from "../clear.js";

// How large the words of a thumbnail can be. Worked out from the width of the
// letters, with no browser: the page, the checks and the worker agree.

export type Face = "sans" | "serif" | "mono";

/** Instrument Serif, upright: letters by their width, in hundredths of an em. */
const UPRIGHT_WIDTHS: readonly (readonly [number, string])[] = [
  [18, " ’‘"],
  [22, "l.,j:;"],
  [24, "'!i"],
  [26, "tIJ1/"],
  [30, "f"],
  [32, "s“”?r"],
  [34, "c()"],
  [36, "ez"],
  [38, '37"_'],
  [40, "45vax"],
  [42, "goyFLS269$«»"],
  [44, "Z8-"],
  [46, "bqßdkpAEV0*u"],
  [48, "hBCPTYn"],
  [50, "K€"],
  [52, "–R£"],
  [54, "GDNOQU+=<>…"],
  [56, "HX"],
  [58, "&æ"],
  [60, "%w"],
  [64, "#œ"],
  [66, "W@"],
  [68, "M"],
  [72, "—m"],
  [76, "Œ"],
  [78, "Æ"],
];
const UPRIGHT_EM = new Map(
  UPRIGHT_WIDTHS.flatMap(([em, letters]) =>
    [...letters].map((l) => [l, em / 100]),
  ),
);
const MONO_EM = 0.6;

export const FACES: Record<
  Face,
  { weight: number; tracking: number; leading: number }
> = {
  sans: { weight: 900, tracking: -0.045, leading: 0.96 },
  serif: { weight: 400, tracking: -0.02, leading: 0.94 },
  mono: { weight: 800, tracking: -0.04, leading: 1.2 },
};

export const typeOf = (face: Face): Type => {
  const { tracking, leading } = FACES[face];
  if (face === "sans") return { tracking, leading };
  const plain = (text: string) => [
    ...text.normalize("NFD").replace(/\p{M}/gu, ""),
  ];
  return {
    tracking,
    leading,
    em: (text) =>
      face === "mono"
        ? plain(text).length * MONO_EM
        : plain(text).reduce((n, l) => n + (UPRIGHT_EM.get(l) ?? 0.8), 0),
  };
};

/**
 * The largest size at which a text fits its box. Its own line breaks are kept;
 * without any, it breaks where that makes it larger, on three lines at most.
 */
export function arrange(
  text: string,
  width: number,
  height: number,
  max: number,
  face: Face,
): Lines {
  const type = typeOf(face);
  const own = text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (own.length < 2)
    return largest(
      own[0] ?? "",
      width,
      height,
      Math.min(max, height / type.leading!),
      type,
    );
  return {
    lines: own,
    size: sized(
      own,
      width,
      Math.min(max, height / own.length / type.leading!),
      type,
    ),
  };
}
