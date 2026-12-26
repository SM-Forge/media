// V12-47: what the film writes on screen, as the browser that draws it lays it
// out. The pixels of a film do not say what is text.

/** A piece of text as the film shows it on one frame, in pixels of the film. */
export interface ShownText {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** How large its letters are drawn, whatever its scene is scaled by. */
  size: number;
  /** How much of it is inside what cuts it off: 1 is all of it. */
  whole: number;
  opacity: number;
  /** Its colour; null when it is not a plain one. */
  ink: readonly [number, number, number] | null;
  /** A caption, a line that only has to be there (a credit, an address), or what the scene says. */
  role: "caption" | "fine" | "scene";
}

/** Every text on one frame of the film. */
export interface TextSample {
  frame: number;
  texts: ShownText[];
}

/** The film reports its texts on every so many frames. */
export const TEXTS_EVERY = 5;
const MARK = "@@texts ";

export const textsLine = (sample: TextSample): string =>
  MARK + JSON.stringify(sample);

/** The sample in a line of the browser's console, if it is one. */
export function readTextsLine(line: string): TextSample | undefined {
  return line.startsWith(MARK)
    ? (JSON.parse(line.slice(MARK.length)) as TextSample)
    : undefined;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const area = (b: Box) =>
  Math.max(0, b.right - b.left) * Math.max(0, b.bottom - b.top);
const common = (a: Box, b: Box): Box => ({
  left: Math.max(a.left, b.left),
  top: Math.max(a.top, b.top),
  right: Math.min(a.right, b.right),
  bottom: Math.min(a.bottom, b.bottom),
});
const hundredths = (n: number) => Math.round(n * 100) / 100;

/** An element narrower than this gives no exact scale: its width is a whole number. */
const WIDE = 40;

/** How much larger an element is drawn than its own styles say. */
function scaleOf(element: Element): number {
  if (element instanceof SVGGraphicsElement) {
    const m = element.getScreenCTM();
    return m ? Math.hypot(m.a, m.b) : 1;
  }
  for (let e: Element | null = element; e; e = e.parentElement)
    if (e instanceof HTMLElement && e.offsetWidth > WIDE)
      return e.getBoundingClientRect().width / e.offsetWidth;
  return 1;
}

/** The colour of the letters; undefined when there is none, as for an outline behind a scene. */
function inkOf(
  element: Element,
  style: CSSStyleDeclaration,
): ShownText["ink"] | undefined {
  const plain = element instanceof SVGElement ? style.fill : style.color;
  const rgb = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(plain);
  if (!rgb) return plain === "none" ? undefined : null;
  if (Number(rgb[4] ?? 1) === 0) return undefined;
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
}

/** An inner part of a drawing cuts nothing off, whatever the browser says of it. */
const cuts = (element: Element, style: CSSStyleDeclaration) =>
  style.overflow !== "visible" &&
  !(
    element instanceof SVGElement && element.parentElement instanceof SVGElement
  );

function roleOf(element: Element): ShownText["role"] {
  if (element.closest("[data-caption-zone]")) return "caption";
  return element.closest("[data-source], [data-fine-print]") ? "fine" : "scene";
}

/** Every piece of text under `root` that is on the screen. */
export function shownTexts(root: Element, screen: Box): ShownText[] {
  const found: ShownText[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue!.replaceAll(/\s+/g, " ").trim();
    const parent = node.parentElement!;
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    range.selectNodeContents(node);
    const box = range.getBoundingClientRect();
    const style = getComputedStyle(parent);
    const ink = inkOf(parent, style);
    if (area(box) === 0 || style.visibility === "hidden" || ink === undefined)
      continue;
    let opacity = 1;
    let seen = common(box, screen);
    for (let e: Element | null = parent; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      opacity *= Number(s.opacity || 1);
      if (cuts(e, s)) seen = common(seen, e.getBoundingClientRect());
      if (e === root) break;
    }
    found.push({
      text,
      x: Math.round(box.left),
      y: Math.round(box.top),
      width: Math.round(box.width),
      height: Math.round(box.height),
      size: Math.round(Number.parseFloat(style.fontSize) * scaleOf(parent)),
      whole: hundredths(area(seen) / area(box)),
      opacity: hundredths(opacity),
      ink,
      role: roleOf(parent),
    });
  }
  return found;
}
