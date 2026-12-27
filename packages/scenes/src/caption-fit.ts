// V12-96: a caption that fits between the platform's buttons keeps its size,
// and one that is too wide shrinks. A guess per letter cannot tell the two
// apart, so this knows how wide the letters of Inter are.

/** The width captions are laid out in, in px: where a group breaks and how large it asks to be. */
export const CAPTION_ROOM = 840;
/** 18 points on a phone that shows the video as tall as its screen. */
export const CAPTION_MIN_PX = 40;

/** Inter at the captions' weight (850): letters by their width, in hundredths of an em. */
const WIDTHS: readonly (readonly [number, string])[] = [
  [30, "ijlI"],
  [33, "’‘"],
  [36, "ft.,:;!'"],
  [39, "()[]"],
  [42, "r/"],
  [45, "1"],
  [48, "-_"],
  [51, "–"],
  [57, "sFL"],
  [60, 'acekxzEJ7?"“”*'],
  [63, "bdghnopquvy25"],
  [66, "BPRS3689$£#"],
  [69, "TZ04€&+=<>ß"],
  [72, "DU«»"],
  [75, "CGHKY"],
  [78, "NOQX"],
  [81, "AV"],
  [87, "w"],
  [90, "æ"],
  [93, "m"],
  [96, "M"],
  [99, "—œ"],
  [102, "Œ"],
  [105, "%@Æ"],
  [108, "W…"],
];
const EM = new Map(
  WIDTHS.flatMap(([em, letters]) => [...letters].map((l) => [l, em / 100])),
);
/** A letter it does not know: about the widest of the others. */
const OTHER_EM = 1;

/** How wide a text is, in em. An accent takes no room of its own. */
export function textEm(text: string): number {
  return [...text.normalize("NFD").replace(/\p{M}/gu, "")].reduce(
    (em, letter) => em + (EM.get(letter) ?? OTHER_EM),
    0,
  );
}

/**
 * `size` when the widest line fits in `room` px at that size; otherwise the
 * size at which it does, never below CAPTION_MIN_PX.
 */
export function fittingSize(size: number, lineEm: number, room: number) {
  if (size * lineEm <= room) return size;
  return Math.min(size, Math.max(CAPTION_MIN_PX, Math.floor(room / lineEm)));
}
