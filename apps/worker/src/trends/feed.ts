// A small RSS 2.0 / Atom reader for trend sources (PRD FR-TP-2): titles,
// links, summaries and dates, nothing else. It scans with indexOf so a
// hostile feed cannot make it backtrack, and never resolves entities other
// than the XML ones and numeric references (no DTD, no external entities).

export interface FeedItem {
  title: string;
  link: string | undefined;
  summary: string;
  /** ISO 8601, when the feed gives a date that parses. */
  published: string | undefined;
}

/** Items in feed order, at most `max`. */
export function parseFeed(xml: string, max = 50): FeedItem[] {
  const isAtom =
    findOpen(xml, "feed", 0) !== -1 && findOpen(xml, "entry", 0) !== -1;
  const blocks = elements(xml, isAtom ? "entry" : "item", max);
  return blocks
    .map((block) => (isAtom ? atomItem(block) : rssItem(block)))
    .filter((item) => item.title.length > 0);
}

function rssItem(block: string): FeedItem {
  return {
    title: text(child(block, "title")?.body),
    link: text(child(block, "link")?.body) || undefined,
    summary: summary(child(block, "description")?.body),
    published: date(
      text(child(block, "pubDate")?.body) ||
        text(child(block, "dc:date")?.body),
    ),
  };
}

function atomItem(block: string): FeedItem {
  return {
    title: text(child(block, "title")?.body),
    link: atomLink(block),
    summary: summary(
      child(block, "summary")?.body ?? child(block, "content")?.body,
    ),
    published: date(
      text(child(block, "published")?.body) ||
        text(child(block, "updated")?.body),
    ),
  };
}

/** The `alternate` link of an Atom entry (a link with no `rel` is one). */
function atomLink(block: string): string | undefined {
  let from = 0;
  let fallback: string | undefined;
  for (;;) {
    const start = findOpen(block, "link", from);
    if (start === -1) return fallback;
    const end = block.indexOf(">", start);
    if (end === -1) return fallback;
    const attrs = attributes(block.slice(start, end));
    const href = attrs.get("href");
    const rel = attrs.get("rel") ?? "alternate";
    if (href && rel === "alternate") return decode(href);
    fallback ??= href ? decode(href) : undefined;
    from = end;
  }
}

/** Index of `<name` followed by whitespace, `>` or `/`, from `from`; -1 when absent. */
function findOpen(xml: string, name: string, from: number): number {
  const open = `<${name}`;
  for (
    let at = xml.indexOf(open, from);
    at !== -1;
    at = xml.indexOf(open, at + 1)
  ) {
    const next = xml.charAt(at + open.length);
    if (next === ">" || next === "/" || /\s/.test(next)) return at;
  }
  return -1;
}

/** The inner text of each `<name>…</name>`, in order. */
function elements(xml: string, name: string, max: number): string[] {
  const out: string[] = [];
  const close = `</${name}>`;
  let from = 0;
  while (out.length < max) {
    const start = findOpen(xml, name, from);
    if (start === -1) break;
    const bodyStart = xml.indexOf(">", start);
    if (bodyStart === -1) break;
    const end = xml.indexOf(close, bodyStart);
    if (end === -1) break;
    out.push(xml.slice(bodyStart + 1, end));
    from = end + close.length;
  }
  return out;
}

/** The first `<name …>body</name>` (or `<name …/>`) inside `block`. */
function child(block: string, name: string): { body: string } | undefined {
  const start = findOpen(block, name, 0);
  if (start === -1) return undefined;
  const tagEnd = block.indexOf(">", start);
  if (tagEnd === -1) return undefined;
  if (block.charAt(tagEnd - 1) === "/") return { body: "" };
  const close = `</${name}>`;
  const end = block.indexOf(close, tagEnd);
  if (end === -1) return undefined;
  return { body: block.slice(tagEnd + 1, end) };
}

function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
    out.set(m[1]!, m[2] ?? m[3] ?? "");
  return out;
}

/** Element text: CDATA unwrapped, entities decoded, markup removed, spaces collapsed. */
function text(body: string | undefined): string {
  if (body === undefined) return "";
  return collapse(stripTags(decode(unwrapCdata(body))));
}

function summary(body: string | undefined): string {
  const t = text(body);
  return t.length > 300 ? `${t.slice(0, 299).trimEnd()}…` : t;
}

function unwrapCdata(body: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const start = body.indexOf("<![CDATA[", from);
    if (start === -1) return out + body.slice(from);
    const end = body.indexOf("]]>", start);
    if (end === -1) return out + body.slice(from);
    // Feeds put HTML in CDATA: its entities are decoded like the rest.
    out += body.slice(from, start) + body.slice(start + 9, end);
    from = end + 3;
  }
}

/** Removes `<…>` markup (feeds often carry HTML in summaries). */
function stripTags(value: string): string {
  let out = "";
  let depth = 0;
  for (const ch of value) {
    if (ch === "<") depth = 1;
    else if (ch === ">" && depth) {
      depth = 0;
      out += " ";
    } else if (!depth) out += ch;
  }
  return out;
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** XML entities and numeric references; an unknown name stays as written. */
export function decode(value: string): string {
  return value.replace(
    /&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z]{2,8});/g,
    (whole, ref: string) => {
      if (ref.startsWith("#")) {
        const code =
          ref[1] === "x" || ref[1] === "X"
            ? Number.parseInt(ref.slice(2), 16)
            : Number.parseInt(ref.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      }
      return NAMED[ref] ?? whole;
    },
  );
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function date(value: string): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}
