/** One line of text as it stands on the frame, in pixels of the film. */
export interface Line {
  text: string;
  /** Which of the same texts, in the order of the page. */
  nth: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** The size of its letters. */
  size: number;
}

/** Fainter than this it is decoration, or not there yet. */
const READ = 0.45;

const alpha = (colour: string) =>
  Number(
    /(?:\/|rgba\([^)]*,)\s*([\d.]+)\s*\)$/.exec(colour)?.[1] ??
      (colour === "transparent" ? 0 : 1),
  );

/** Every line that is there to be read, without the captions: those have a test of their own. */
export function linesOnScreen(root: Element): Line[] {
  const found: Line[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const times = new Map<string, number>();
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue!.replaceAll(/\s+/g, " ").trim();
    const parent = node.parentElement!;
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    if (parent.closest("[data-caption-zone], [data-fine-print]")) continue;
    const style = getComputedStyle(parent);
    const ink = parent instanceof SVGElement ? style.fill : style.color;
    let opacity = alpha(ink);
    let seen = { left: 0, top: 0, right: 1080, bottom: 1920 };
    for (let e: Element | null = parent; e && e !== root; e = e.parentElement) {
      const s = getComputedStyle(e);
      opacity *= Number(s.opacity || 1);
      if (
        s.overflow !== "visible" &&
        !(e instanceof SVGElement && e.parentElement instanceof SVGElement)
      ) {
        const b = e.getBoundingClientRect();
        seen = {
          left: Math.max(seen.left, b.left),
          top: Math.max(seen.top, b.top),
          right: Math.min(seen.right, b.right),
          bottom: Math.min(seen.bottom, b.bottom),
        };
      }
    }
    if (opacity < READ || style.visibility === "hidden") continue;
    const nth = times.get(text) ?? 0;
    times.set(text, nth + 1);
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) {
      const middle = (box.top + box.bottom) / 2;
      // Scrolled away, or behind an edge.
      if (box.width === 0 || middle < seen.top || middle > seen.bottom)
        continue;
      if (box.right < seen.left || box.left > seen.right) continue;
      found.push({
        text,
        nth,
        left: Math.round(box.left),
        right: Math.round(box.right),
        // A line's box is taller than its letters.
        top: Math.round(middle - box.height * 0.3),
        bottom: Math.round(middle + box.height * 0.3),
        size: Math.round(box.height / 1.21),
      });
    }
  }
  return found;
}
