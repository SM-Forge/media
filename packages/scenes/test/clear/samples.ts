import type { z } from "zod";
import type { SceneDefinition } from "../../src/index.js";

// V12-98: props for every scene, made from its own schema, so that a new scene
// is measured without anybody adding it here.

/** The picture every sample shows, where a scene can show one. */
export const PICTURE = "example";

export const KINDS = ["example", "short", "long", "word"] as const;
type Kind = (typeof KINDS)[number];

const LONG =
  "Everyone knows warehouse workers who remember the whole summer programme when machines went wrong somewhere between Washington and Copenhagen";
/** One word as long as names get, in wide capitals. */
const WORD = "MICROELECTRONICS";
const NUMBER = /^[^\p{L}]*\d/u;

/** As many whole words as `max` letters hold, starting somewhere else each time. */
function words(max: number, nth: number): string {
  const all = LONG.split(" ");
  const from = (nth * 3) % 9;
  let line = all[from]!.slice(0, max);
  for (const w of all.slice(from + 1)) {
    if (line.length + 1 + w.length > max) break;
    line += ` ${w}`;
  }
  return line[0]!.toUpperCase() + line.slice(1);
}

interface Def {
  type: string;
  innerType?: z.ZodType;
  element?: z.ZodType;
  shape?: Record<string, z.ZodType>;
  options?: z.ZodType[];
}
const defOf = (schema: z.ZodType) => schema.def as unknown as Def;

/** `value` with every text of its schema at the length `kind` asks for. */
function filled(
  schema: z.ZodType,
  value: unknown,
  kind: Kind,
  count: { n: number; inside?: true },
): unknown {
  const def = defOf(schema);
  if (def.type === "nullable" || def.type === "optional") {
    if (kind === "short") return def.type === "nullable" ? null : undefined;
    const made = filled(def.innerType!, value ?? undefined, kind, count);
    return schema.safeParse(made).success ? made : value;
  }
  if (def.type === "string") {
    const max = (schema as z.ZodString).maxLength;
    if (max === null) return value ?? PICTURE;
    // Code or a drawing: its example says more than any words.
    if (max > 200) return value;
    count.n += 1;
    const text =
      kind === "short"
        ? "Why".slice(0, max)
        : // A number stays one, as long as it may be.
          typeof value === "string" && NUMBER.test(value)
          ? "$88,888,888 million".slice(0, max).trim()
          : kind === "word"
            ? WORD.slice(0, max)
            : words(max, count.n);
    // A code of its own, such as a country's, stays what it is.
    return schema.safeParse(text).success ? text : value;
  }
  if (def.type === "object") {
    const whole = !count.inside;
    count.inside = true;
    const made = Object.fromEntries(
      Object.entries(def.shape!).map(([key, inner]) => [
        key,
        filled(inner, (value as Record<string, unknown>)?.[key], kind, count),
      ]),
    );
    // Parts that must agree with each other, as in a drawing: its example.
    const agrees = schema.safeParse(made).success;
    return !whole && !agrees && schema.safeParse(value).success ? value : made;
  }
  if (def.type === "array") {
    const list = (value ?? []) as unknown[];
    const check = (name: string) =>
      (schema as unknown as { _zod: { bag: Record<string, number> } })._zod.bag[
        name
      ];
    const most = kind === "short" ? check("minimum") : check("maximum");
    return Array.from({ length: most ?? list.length }, (_, i) =>
      filled(def.element!, list[i % Math.max(1, list.length)], kind, count),
    );
  }
  if (value !== undefined) return value;
  // A part the example leaves out: the first thing its schema takes.
  if (def.type === "number") return (schema as z.ZodNumber).minValue ?? 0.5;
  if (def.type === "enum") return (schema as z.ZodEnum).options[0];
  if (def.type === "boolean") return false;
  return value;
}

/** Each value of a scene's own `style`-like choices; the texts of one look differ from the next. */
function choices(scene: SceneDefinition): Record<string, unknown>[] {
  const shape = defOf(scene.propsSchema).shape ?? {};
  const styled = ["style", "keep"];
  return Object.entries(shape).reduce<Record<string, unknown>[]>(
    (all, [key, inner]) =>
      defOf(inner).type === "enum" && styled.includes(key)
        ? all.flatMap((one) =>
            (inner as z.ZodEnum).options.map((o) => ({ ...one, [key]: o })),
          )
        : all,
    [{}],
  );
}

/** What a schema cannot say about its own values. */
const TRUE_TO: Record<string, (p: Record<string, unknown>) => object> = {
  ending: (p) => ({
    keyword: p.style === "keyword" ? (p.keyword ?? "GUIDE") : null,
  }),
};

export interface Sample {
  id: string;
  scene: string;
  props: object;
  seconds: number;
  presenter: boolean;
  side: "dark" | "light";
}

export function samplesOf(scene: SceneDefinition): Sample[] {
  const ref = `${scene.key}@${scene.version}`;
  const found: Sample[] = [];
  for (const choice of choices(scene))
    for (const [k, kind] of KINDS.entries()) {
      const base = { ...(scene.defaultProps as object), ...choice };
      const made =
        kind === "example"
          ? base
          : {
              ...(filled(scene.propsSchema, base, kind, { n: 0 }) as object),
              ...choice,
            };
      const props = { ...made, ...TRUE_TO[scene.key]?.(made as never) };
      const read = scene.propsSchema.safeParse(props);
      if (!read.success)
        // The example always counts; other props need what only TRUE_TO knows.
        throw new Error(
          `${ref} has no ${kind} sample (add it to TRUE_TO): ${read.error.message}`,
        );
      for (const presenter of scene.requires === "avatar"
        ? [false]
        : [false, true])
        found.push({
          id: [ref, ...Object.values(choice), kind, presenter && "presenter"]
            .filter(Boolean)
            .join(" "),
          scene: ref,
          props,
          seconds: scene.maxMs / 1000,
          presenter,
          side: k % 2 ? "light" : "dark",
        });
    }
  return found;
}
