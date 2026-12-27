// These run inside the page, sent there as text: each must stand alone, with
// no import and no helper outside itself.

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Hides what covers the page (cookie questions, sign-up boxes) without
 * answering anything, and the pictures that did not load, and says what is left to read: a site that refuses a
 * browser shows a few words only.
 */
export function clearTheWay(): string {
  const asks =
    /cookie|consent|privacy|notification|newsletter|subscribe|sign up|log in|install|open in app|advert/i;
  for (const element of document.querySelectorAll<HTMLElement>("body *")) {
    const { position } = getComputedStyle(element);
    if (position !== "fixed" && position !== "sticky") continue;
    const { width, height } = element.getBoundingClientRect();
    const share = (width * height) / (innerWidth * innerHeight);
    if (share > 0.3 || asks.test((element.textContent ?? "").slice(0, 2000)))
      element.style.setProperty("display", "none", "important");
  }
  for (const image of document.querySelectorAll("img")) {
    // The ones that wait to be scrolled to are asked for now.
    image.loading = "eager";
    // One without any address is a place that the page fills later.
    if (
      image.complete &&
      image.naturalWidth === 0 &&
      (image.currentSrc || image.hasAttribute("src"))
    )
      image.style.setProperty("display", "none", "important");
  }
  for (const dialog of document.querySelectorAll<HTMLElement>("dialog[open]"))
    dialog.style.setProperty("display", "none", "important");
  for (const root of [document.documentElement, document.body])
    if (getComputedStyle(root).overflowY === "hidden")
      root.style.setProperty("overflow", "visible", "important");
  return (document.body.innerText ?? document.body.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 4000);
}

/** How many of the pictures on the screen are still on their way. */
export function stillLoading(): number {
  return [...document.querySelectorAll("img")].filter((image) => {
    if (image.complete) return false;
    const { top, bottom, left, right } = image.getBoundingClientRect();
    return bottom > 0 && right > 0 && top < innerHeight && left < innerWidth;
  }).length;
}

/**
 * Where some words stand on the page, line by line, once they are scrolled
 * into the upper third. Only words that can be seen count: pages hide copies
 * of their text for other screens. Null when the page does not show them.
 */
export function findWords(quote: string): Box[] | null {
  // Spaces do not count: some pages draw them without writing them.
  const plain = (letter: string) =>
    letter
      .toLowerCase()
      .replace(/[\u2018\u2019\u201b]/, "'")
      .replace(/[\u201c\u201d]/, '"')
      .replace(/[\u2010-\u2015\u2212]/, "-")
      .replace(/[\s\u200b-\u200d\u2060\u00ad]/, "");
  const wanted = Array.from(quote, plain).join("");
  if (!wanted) return null;
  let text = "";
  const at: [Text, number][] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const { data, parentElement: parent } = node as Text;
    if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName))
      continue;
    // A footnote mark, such as [4], is not part of the sentence.
    const mark = parent.closest("sup")?.textContent ?? "";
    if (/^\s*(\[[^\]]{1,12}\]\s*)+$/.test(mark)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const seen = [...range.getClientRects()].some(
      (r) => r.width > 0 && r.height > 0,
    );
    if (!seen || getComputedStyle(parent).visibility === "hidden") continue;
    for (let i = 0; i < data.length; i += 1)
      for (const letter of plain(data[i]!)) {
        text += letter;
        at.push([node as Text, i]);
      }
  }
  const start = text.indexOf(wanted);
  if (start < 0) return null;
  const [first, last] = [at[start]!, at[start + wanted.length - 1]!];
  const range = document.createRange();
  range.setStart(first[0], first[1]);
  range.setEnd(last[0], last[1] + 1);
  // At once: a page may ask for a slow scroll, and the places are read next.
  scrollTo({
    top: scrollY + range.getBoundingClientRect().top - innerHeight / 3,
    behavior: "instant",
  });
  const lines: Box[] = [];
  for (const r of range.getClientRects()) {
    if (r.width < 1 || r.height < 1) continue;
    const line = lines.find(
      (l) => Math.abs(l.y + l.height / 2 - (r.y + r.height / 2)) < l.height / 2,
    );
    if (!line) {
      lines.push({ x: r.x, y: r.y, width: r.width, height: r.height });
      continue;
    }
    const right = Math.max(line.x + line.width, r.x + r.width);
    const bottom = Math.max(line.y + line.height, r.y + r.height);
    line.x = Math.min(line.x, r.x);
    line.y = Math.min(line.y, r.y);
    line.width = right - line.x;
    line.height = bottom - line.y;
  }
  return lines.length > 0 ? lines : null;
}
