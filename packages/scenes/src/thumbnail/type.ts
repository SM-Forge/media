import { lineEm, sized, type Lines, type Type } from "../clear.js";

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

/** Every way to put words on one, two or three lines. */
function splits(words: readonly string[]): string[][] {
  const join = (from: number, to?: number) => words.slice(from, to).join(" ");
  const all = [[join(0)]];
  for (let i = 1; i < words.length; i += 1) {
    all.push([join(0, i), join(i)]);
    for (let k = i + 1; k < words.length; k += 1)
      all.push([join(0, i), join(i, k), join(k)]);
  }
  return all;
}

/** A line more has to make the words this much larger. */
const WORTH_A_LINE = 1.12;
/** Sizes this close look the same: the more even lines are better then. */
const SAME = 0.97;

/**
 * The largest size at which a text fits its box. Its own line breaks are kept;
 * without any, it breaks where that makes it larger, on three lines at most,
 * as even as they can be.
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
  const ways = own.length > 1 ? [own] : splits((own[0] ?? "").split(/\s+/));
  const made = ways.map((lines) => {
    const ems = lines.map((l) => lineEm(l, type));
    return {
      lines,
      size: sized(
        lines,
        width,
        Math.min(max, height / lines.length / type.leading!),
        type,
      ),
      uneven: Math.max(...ems) - Math.min(...ems),
    };
  });
  let best = made[0]!;
  for (const count of [2, 3]) {
    const some = made.filter((m) => m.lines.length === count);
    if (some.length === 0) continue;
    const top = Math.max(...some.map((m) => m.size));
    const [even] = some
      .filter((m) => m.size >= top * SAME)
      .sort((a, b) => a.uneven - b.uneven);
    if (even!.size > best.size * WORTH_A_LINE) best = even!;
  }
  return { lines: best.lines, size: best.size };
}
