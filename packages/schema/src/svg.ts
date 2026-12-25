// V12-27 (ADR-M14): the only way a drawing gets on screen. The agent's SVG is
// read into plain nodes here, and what this file does not know does not get
// through: no script, no style, no link, no address, nothing to fetch.

export interface DrawnNode {
  name: string;
  attrs: Record<string, string>;
  children: (DrawnNode | string)[];
}

/** A drawing that cannot be read at all. */
export class UnreadableDrawing extends Error {}

export const MAX_SVG = 80_000;
export const MAX_SHAPES = 900;
const MAX_DEPTH = 24;

const SHAPES = new Set(
  "path rect circle ellipse line polyline polygon text".split(" "),
);
const ELEMENTS = new Set([
  ...SHAPES,
  ..."svg g tspan defs linearGradient radialGradient stop clipPath mask pattern".split(
    " ",
  ),
]);

const COLOUR =
  /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|hsl)a?\([\d\s.,%/-]{1,40}\)|[a-z]{3,22})$/i;
const REFERENCE = /^url\(\s*['"]?#([\w-]{1,60})['"]?\s*\)$/;
const NUMBER =
  /^[+-]?(?:\d{1,12}(?:\.\d{0,20})?|\.\d{1,20})(?:e[+-]?\d{1,3})?(?:px|%)?$/i;
const NUMBERS = /^[\d\s.,e+%-]{1,20000}$/i;
const PATH = /^[MmLlHhVvCcSsQqTtAaZz\d\s.,e+-]{1,20000}$/;
const TRANSFORM =
  /(?:translate|scale|rotate|skewX|skewY|matrix)\([\d\s.,e+-]{1,120}\)/gi;
const WORD = /^[a-z][\w-]{0,30}(?:\s[a-z][\w-]{0,30})?$/i;

type Check = (value: string) => string | null;
const like =
  (pattern: RegExp): Check =>
  (v) =>
    pattern.test(v) ? v : null;
/** Nothing but transforms, with spaces or commas between them. */
const transform: Check = (v) =>
  /^[\s,]*$/.test(v.replace(TRANSFORM, "")) ? v : null;
const reference: Check = (v) => {
  const id = REFERENCE.exec(v)?.[1];
  return id ? `url(#${id})` : v === "none" ? v : null;
};
const paint: Check = (v) => (COLOUR.test(v) ? v : reference(v));
const font: Check = (v) =>
  /^[\w\s"',-]{1,80}$/.test(v) ? (/mono/i.test(v) ? "mono" : "sans") : null;

const each = (names: string, check: Check) =>
  names.split(" ").map((n) => [n, check] as const);
/** What each attribute may hold; one that is not here is left out. */
const ATTRIBUTES = new Map<string, Check>([
  ["id", like(/^[\w-]{1,60}$/)],
  ["d", like(PATH)],
  ["transform", transform],
  ["gradientTransform", transform],
  ["patternTransform", transform],
  ["font-family", font],
  ...each("points viewBox stroke-dasharray", like(NUMBERS)),
  ...each("fill stroke", paint),
  ["stop-color", like(COLOUR)],
  ...each("clip-path mask", reference),
  ...each(
    "x y x1 y1 x2 y2 cx cy r rx ry fx fy width height dx dy offset opacity fill-opacity stroke-opacity stop-opacity stroke-width stroke-miterlimit stroke-dashoffset font-size letter-spacing data-depth",
    like(NUMBER),
  ),
  ...each(
    "fill-rule clip-rule stroke-linecap stroke-linejoin font-style text-anchor dominant-baseline spreadMethod gradientUnits clipPathUnits maskUnits maskContentUnits patternUnits patternContentUnits preserveAspectRatio",
    like(WORD),
  ),
  ["font-weight", like(/^(?:\d{3}|bold|normal)$/)],
]);
/** Says nothing about the picture. */
const IGNORED = /^(?:xmlns|xml:|version$|aria-|role$)/;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const decode = (text: string) =>
  text.replace(/&(#x[\da-f]{1,5}|#\d{1,6}|\w{2,5});/gi, (all, code: string) => {
    if (!code.startsWith("#")) return ENTITIES[code] ?? "";
    const n = /^#x/i.test(code)
      ? Number.parseInt(code.slice(2), 16)
      : Number(code.slice(1));
    return n >= 32 && n <= 0xffff && (n < 0xd800 || n > 0xdfff)
      ? String.fromCharCode(n)
      : all.slice(0, 0);
  });

// Each part of these can match in one way only, and an attribute's name is
// short: a hostile text is read in one pass too.
const TAG = /<(\/?)([A-Za-z][\w:-]{0,40})((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/g;
const ATTRIBUTE =
  /(?<![\w:-])([\w:-]{1,60})\s{0,9}=\s{0,9}(?:"([^"]*)"|'([^']*)')/g;

/** The text without its comments. */
function withoutComments(source: string): string {
  const [first = "", ...rest] = source.split("<!--");
  return (
    first +
    rest
      .map((part) => {
        const end = part.indexOf("-->");
        return end < 0 ? `<!--${part}` : part.slice(end + 3);
      })
      .join("")
  );
}

/**
 * Reads a drawing. `refused` names what was left out; a text that is not one
 * well-formed `<svg>` throws `UnreadableDrawing`.
 */
export function readSvg(source: string): {
  root: DrawnNode;
  shapes: number;
  refused: string[];
} {
  const bad = (why: string): never => {
    throw new UnreadableDrawing(`the svg ${why}`);
  };
  if (source.length > MAX_SVG)
    bad(`has ${source.length} characters, at most ${MAX_SVG}`);
  const refused = new Set<string>();
  /** `null`: inside something that is left out. */
  const open: { tag: string; node: DrawnNode | null }[] = [];
  let root: DrawnNode | undefined;
  let shapes = 0;
  let end = 0;
  const say = (text: string) => {
    if (/[<]/.test(text))
      bad(`is not well-formed near "${text.trim().slice(0, 60)}"`);
    const into = open.at(-1)?.node;
    if (into && (into.name === "text" || into.name === "tspan"))
      into.children.push(decode(text));
    else if (text.trim() && into !== null)
      refused.add("text outside a <text> element");
  };
  const text = withoutComments(source);
  for (const tag of text.matchAll(TAG)) {
    say(text.slice(end, tag.index));
    end = tag.index + tag[0].length;
    const closing = tag[1] !== "";
    const name = tag[2]!;
    const inside = tag[3]!.trim();
    const empty = inside.endsWith("/");
    const attributes = empty ? inside.slice(0, -1) : inside;
    if (attributes.replace(ATTRIBUTE, "").trim() || (closing && inside))
      bad(`is not well-formed near "${tag[0].slice(0, 60)}"`);
    if (closing) {
      const last = open.pop();
      if (last?.tag !== name)
        bad(`closes </${name}> where <${last?.tag ?? "nothing"}> is open`);
      continue;
    }
    if (root && open.length === 0) bad("has more than one root element");
    if (open.length >= MAX_DEPTH) bad(`is nested deeper than ${MAX_DEPTH}`);
    const parent = open.at(-1)?.node;
    const known =
      ELEMENTS.has(name) && (name === "svg") === (open.length === 0);
    if (!known) {
      if (open.length === 0) bad(`starts with <${name}>`);
      if (parent !== null) refused.add(`<${name}>`);
    }
    const node: DrawnNode | null =
      known && parent !== null ? { name, attrs: {}, children: [] } : null;
    if (node) {
      if (SHAPES.has(name) && (shapes += 1) > MAX_SHAPES)
        bad(`has more than ${MAX_SHAPES} shapes`);
      for (const [, key, double, single] of attributes.matchAll(ATTRIBUTE)) {
        if (IGNORED.test(key!)) continue;
        const value = decode(double ?? single ?? "").trim();
        const kept = ATTRIBUTES.get(key!)?.(value) ?? null;
        if (kept === null) refused.add(`${key} on <${name}>`);
        else node.attrs[key!] = kept;
      }
      if (parent) parent.children.push(node);
      else root = node;
    }
    if (!empty) open.push({ tag: name, node });
  }
  say(text.slice(end));
  if (open.length > 0) bad(`never closes <${open.at(-1)!.tag}>`);
  if (!root) return bad("is empty");
  return { root, shapes, refused: [...refused] };
}

const encode = (text: string) =>
  text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** The drawing as text again, with only what was let through. */
export function writeSvg(node: DrawnNode | string): string {
  if (typeof node === "string") return encode(node);
  const attrs = Object.entries(node.attrs)
    .map(([k, v]) => ` ${k}="${encode(v)}"`)
    .join("");
  return node.children.length === 0
    ? `<${node.name}${attrs}/>`
    : `<${node.name}${attrs}>${node.children.map(writeSvg).join("")}</${node.name}>`;
}

/** Every node, parents first. */
export function* nodesOf(node: DrawnNode): Generator<DrawnNode> {
  yield node;
  for (const child of node.children)
    if (typeof child !== "string") yield* nodesOf(child);
}

export const textOf = (node: DrawnNode): string =>
  node.children.map((c) => (typeof c === "string" ? c : textOf(c))).join("");
