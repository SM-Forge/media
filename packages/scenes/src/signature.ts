import { z } from "zod";
import { CUE_KEYS, VISUAL_KEYS } from "@media/schema";
import { GLYPH_NAMES } from "./glyphs.js";

// V12-28: a scene's props in short, for the agent that fills them in. The
// same as their JSON Schema, in a fifth of the words: every storyboard sends
// the whole catalogue.

interface Node {
  type?: string;
  description?: string;
  anyOf?: Node[];
  enum?: unknown[];
  const?: unknown;
  properties?: Record<string, Node>;
  items?: Node;
  minItems?: number;
  maxItems?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
}

const jsonOf = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Node;

/** The names a signature uses for what many scenes share, and what they are. */
export const SHARED_PROPS = {
  Word: 'a word of the script, spoken while the scene is on screen, exactly as written: "burst", "35 miles", or "the #2" for its second time in the scene. What it is on lands when the voice says it; left out: as the scene opens',
  Visual: "the name of one of the research's visuals below: v1",
  Box: "{x, y, width, height}, each from 0 to 1 of the picture's sides, from its top left corner",
  Label:
    "{text: text≤34, on?: Word}, a small label stuck on the picture: it adds what the voice does not say",
  Stamp:
    "{text: text≤14, on?: Word}, a stamp slammed across the shot: once in a video at most, never in a sober one",
  Icon: `one of ${GLYPH_NAMES.join(", ")}`,
} as const;

const has = (list: readonly string[], key: string) => list.includes(key);
const isNull = (n: Node) => n.type === "null";

/** The name of a shared type, by the key it is under or by what it is. */
function shared(key: string, n: Node): keyof typeof SHARED_PROPS | undefined {
  if (has(CUE_KEYS, key)) return "Word";
  if (has(VISUAL_KEYS, key)) return "Visual";
  if (key === "label") return "Label";
  if (key === "stamp") return "Stamp";
  if (n.enum?.length === GLYPH_NAMES.length) return "Icon";
  const { x, y, width, height } = n.properties ?? {};
  return x && y && width && height ? "Box" : undefined;
}

function range({ minimum = -Infinity, maximum = Infinity }: Node): string {
  // JSON Schema bounds every integer; those say nothing.
  const real = (n: number) => Math.abs(n) < 1e6;
  if (real(minimum) && real(maximum)) return ` ${minimum}–${maximum}`;
  return "";
}

function typeOf(n: Node): string {
  if (n.anyOf) return n.anyOf.map(typeOf).join(" | ");
  if (n.const !== undefined) return JSON.stringify(n.const);
  if (n.enum) return n.enum.map((v) => JSON.stringify(v)).join("|");
  switch (n.type) {
    case "object":
      return `{${Object.entries(n.properties ?? {})
        .map(([key, p]) => propertyOf(key, p))
        .join(", ")}}`;
    case "array":
      return `[${n.minItems ?? 0}–${n.maxItems ?? "any"} of ${itemOf(n.items ?? {})}]`;
    case "string":
      return n.maxLength ? `text≤${n.maxLength}` : "text";
    case "number":
    case "integer":
      return `${n.type}${range(n)}`;
    default:
      return n.type ?? "any";
  }
}

const itemOf = (n: Node) => shared("", n) ?? typeOf(n);

function propertyOf(key: string, node: Node): string {
  const options = node.anyOf?.filter((o) => !isNull(o)) ?? [node];
  const optional = options.length < (node.anyOf?.length ?? 1);
  const inner: Node = options.length === 1 ? options[0]! : { anyOf: options };
  const name = shared(key, inner);
  const about =
    name === "Label" || name === "Stamp" ? undefined : node.description;
  // The words every cue comes with are said once, in SHARED_PROPS.
  const said = about && !/^the exact word of the script/.test(about);
  return `${key}${optional ? "?" : ""}: ${name ?? typeOf(inner)}${said ? ` (${about})` : ""}`;
}

/** `{visual: Visual, title?: {text: text≤26, on?: Word}}`: a `?` may be left out. */
export const signatureOf = (schema: z.ZodType): string =>
  typeOf(jsonOf(schema));

function filled(n: Node, value: unknown): unknown {
  if (Array.isArray(value))
    return n.items ? value.map((v) => filled(n.items!, v)) : value;
  if (typeof value !== "object" || value === null) return value;
  const own = n.anyOf?.find((o) => o.properties) ?? n;
  if (!own.properties) return value;
  const given = value as Record<string, unknown>;
  const all: Record<string, unknown> = { ...given };
  for (const [key, p] of Object.entries(own.properties)) {
    if (key in given) all[key] = filled(p, given[key]);
    else if (p.anyOf?.some(isNull)) all[key] = null;
  }
  return all;
}

/** What an agent gave, with `null` for the props it left out and may. */
export const withNulls = (schema: z.ZodType, value: unknown): unknown =>
  filled(jsonOf(schema), value);
