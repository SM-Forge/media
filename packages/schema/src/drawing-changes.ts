import { z } from "zod";
import { Drawing } from "./drawing.js";
import {
  nodesOf,
  readSvg,
  UnreadableDrawing,
  writeSvg,
  type DrawnNode,
} from "./svg.js";

// V12-67 (FR-SB-6): the second run of a drawing may answer with changes to
// the first version instead of the whole drawing again. Elements of the svg
// are named by their id, entries of the lists by their place (`m3`: the third
// move); an element or an entry nobody names stays as it is, where it is.

const LISTS = {
  moves: "m",
  loops: "l",
  finish: "f",
  particles: "p",
  words: "w",
  camera: "c",
} as const;
type List = keyof typeof LISTS;
const LIST_NAMES = Object.keys(LISTS) as List[];

const name = z.string().min(1).max(60);
// Every property is required and none is a union: the CLIs' strict modes.
const listChanges = <T extends z.ZodType>(value: T) =>
  z
    .strictObject({
      replace: z.array(z.strictObject({ key: name, value })),
      add: z.array(
        z.strictObject({
          before: name.nullable(),
          after: name.nullable(),
          value,
        }),
      ),
      remove: z.array(name),
    })
    .nullable();

export const DrawingChanges = z.strictObject({
  /** Nothing to correct: everything else is null. */
  done: z.boolean(),
  idea: Drawing.shape.idea.nullable(),
  ground: Drawing.shape.ground.nullable(),
  light: Drawing.shape.light.nullable(),
  svg: z
    .strictObject({
      replace: z.array(z.strictObject({ id: name, svg: z.string().min(1) })),
      add: z.array(
        z.strictObject({
          before: name.nullable(),
          after: name.nullable(),
          svg: z.string().min(1),
        }),
      ),
      remove: z.array(name),
    })
    .nullable(),
  moves: listChanges(Drawing.shape.moves.element),
  loops: listChanges(Drawing.shape.loops.element),
  finish: listChanges(Drawing.shape.finish.element),
  particles: listChanges(Drawing.shape.particles.element),
  words: listChanges(Drawing.shape.words.element),
  camera: listChanges(Drawing.shape.camera.element),
});
export type DrawingChanges = z.infer<typeof DrawingChanges>;

/** A list of changes that cannot be applied, in words for the log. */
export class UnusableChanges extends Error {}

const unusable = (why: string): never => {
  throw new UnusableChanges(why);
};

/** Gives every element below the root an id; returns those that were given one. */
function nameElements(root: DrawnNode): DrawnNode[] {
  const nodes = [...nodesOf(root)].slice(1);
  const taken = new Set(nodes.map((n) => n.attrs.id));
  const named: DrawnNode[] = [];
  let next = 0;
  for (const node of nodes) {
    if (node.attrs.id !== undefined) continue;
    do next += 1;
    while (taken.has(`n${next}`));
    node.attrs.id = `n${next}`;
    named.push(node);
  }
  return named;
}

/**
 * The drawing as the agent is shown it, with all that a change can name: an id
 * on every element of the svg, a `key` on every entry of the lists.
 */
export function namedDrawing(drawing: Drawing): Record<string, unknown> {
  const { root } = readSvg(drawing.svg);
  nameElements(root);
  return {
    ...drawing,
    svg: writeSvg(root),
    ...Object.fromEntries(
      LIST_NAMES.map((list) => [
        list,
        drawing[list].map((entry, i) => ({
          key: `${LISTS[list]}${i + 1}`,
          ...entry,
        })),
      ]),
    ),
  };
}

interface Edit<T> {
  replace: Map<string, T[]>;
  before: Map<string, T[]>;
  after: Map<string, T[]>;
}

/** What is to happen at each name; a removed thing is replaced by nothing. */
function editOf<T>(
  what: string,
  known: ReadonlySet<string>,
  replace: readonly (readonly [string, T[]])[],
  add: readonly { before: string | null; after: string | null; with: T[] }[],
  remove: readonly string[],
): Edit<T> & { atEnd: T[] } {
  const there = (target: string) =>
    known.has(target) ? target : unusable(`there is no ${what} ${target}`);
  const edit = {
    replace: new Map<string, T[]>(),
    before: new Map<string, T[]>(),
    after: new Map<string, T[]>(),
    atEnd: [] as T[],
  };
  const gone = remove.map((target) => [target, [] as T[]] as const);
  for (const [target, by] of [...replace, ...gone]) {
    if (edit.replace.has(there(target)))
      unusable(`the ${what} ${target} is changed twice`);
    edit.replace.set(target, by);
  }
  for (const { before, after, with: added } of add) {
    if (before !== null && after !== null)
      unusable(`a new ${what} has both a before and an after`);
    const anchor = before ?? after;
    if (anchor === null) {
      edit.atEnd.push(...added);
      continue;
    }
    const at = before !== null ? edit.before : edit.after;
    at.set(there(anchor), [...(at.get(anchor) ?? []), ...added]);
  }
  return edit;
}

const edited = <T>(
  items: readonly T[],
  nameOf: (item: T, i: number) => string | undefined,
  edit: Edit<T>,
): T[] =>
  items.flatMap((item, i) => {
    const key = nameOf(item, i) ?? "";
    return [
      ...(edit.before.get(key) ?? []),
      ...(edit.replace.get(key) ?? [item]),
      ...(edit.after.get(key) ?? []),
    ];
  });

/** The elements a change brings, read as any svg of an agent. */
function elementsOf(source: string, refused: string[]): DrawnNode[] {
  try {
    const read = readSvg(`<svg>${source}</svg>`);
    refused.push(...read.refused);
    const nodes = read.root.children.filter((c) => typeof c !== "string");
    return nodes.length > 0 ? nodes : unusable("a change brings no element");
  } catch (error) {
    if (error instanceof UnreadableDrawing)
      unusable(`a change: ${error.message}`);
    throw error;
  }
}

function changedSvg(
  drawing: Drawing,
  changes: DrawingChanges,
  lists: Pick<Drawing, "moves" | "loops" | "finish">,
  refused: string[],
): string {
  const { root } = readSvg(drawing.svg);
  const named = nameElements(root);
  const nodes = [...nodesOf(root)].slice(1);
  const svg = changes.svg ?? { replace: [], add: [], remove: [] };
  const edit = editOf<DrawnNode | string>(
    "element",
    new Set(nodes.map((n) => n.attrs.id!)),
    svg.replace.map((r) => [r.id, elementsOf(r.svg, refused)] as const),
    svg.add.map((a) => {
      if (a.before === null && a.after === null)
        unusable("a new element has no place");
      return { ...a, with: elementsOf(a.svg, refused) };
    }),
    svg.remove,
  );
  // A change inside something that goes away would be lost without a word.
  const touched = [edit.replace, edit.before, edit.after].flatMap((m) => [
    ...m.keys(),
  ]);
  for (const gone of nodes.filter((n) => edit.replace.has(n.attrs.id!))) {
    const inside = new Set([...nodesOf(gone)].slice(1).map((n) => n.attrs.id!));
    const lost = touched.find((t) => inside.has(t));
    if (lost)
      unusable(`${lost} is inside ${gone.attrs.id}, which is changed too`);
  }
  const apply = (node: DrawnNode) => {
    for (const child of node.children)
      if (typeof child !== "string") apply(child);
    node.children = edited(
      node.children,
      (c) => (typeof c === "string" ? undefined : c.attrs.id),
      edit,
    );
  };
  apply(root);

  const used = new Set<string>();
  const wanted = new Set<string>(
    [...lists.moves, ...lists.loops, ...lists.finish].map((e) => e.id),
  );
  for (const node of nodesOf(root))
    for (const [key, value] of Object.entries(node.attrs)) {
      const target = /^url\(#(.+)\)$/.exec(value)?.[1];
      if (target !== undefined) wanted.add(target);
      if (key !== "id") continue;
      if (used.has(value)) unusable(`the id ${value} is used twice`);
      used.add(value);
    }
  // A name given here stays only if something now needs it.
  for (const node of named)
    if (!wanted.has(node.attrs.id!)) delete node.attrs.id;
  return writeSvg(root);
}

/**
 * The first drawing with the changes, or `UnusableChanges`. Pure. The result
 * still has to pass `checkDrawing`; `refused` is what the new elements had
 * that is not allowed and is left out.
 */
export function applyDrawingChanges(
  drawing: Drawing,
  changes: DrawingChanges,
): { drawing: Drawing; refused: string[] } {
  const { done, ...rest } = changes;
  if (done) {
    if (Object.values(rest).some((v) => v !== null))
      unusable("it says done, and has changes");
    return { drawing, refused: [] };
  }
  const lists = Object.fromEntries(
    LIST_NAMES.map((list) => {
      const change = changes[list];
      const entries: unknown[] = drawing[list];
      if (!change) return [list, entries];
      const keys = entries.map((_, i) => `${LISTS[list]}${i + 1}`);
      const edit = editOf<unknown>(
        `entry of ${list}`,
        new Set(keys),
        change.replace.map((r) => [r.key, [r.value]] as const),
        change.add.map((a) => ({ ...a, with: [a.value] })),
        change.remove,
      );
      return [
        list,
        [...edited(entries, (_, i) => keys[i], edit), ...edit.atEnd],
      ];
    }),
  ) as Pick<Drawing, List>;
  const refused: string[] = [];
  const result = Drawing.safeParse({
    idea: changes.idea ?? drawing.idea,
    ground: changes.ground ?? drawing.ground,
    light: changes.light ?? drawing.light,
    // A new move may name an element that had no id of its own.
    svg:
      changes.svg || changes.moves || changes.loops || changes.finish
        ? changedSvg(drawing, changes, lists, refused)
        : drawing.svg,
    ...lists,
  });
  if (!result.success)
    unusable(`the changed drawing is not valid: ${result.error.message}`);
  return { drawing: result.data!, refused: [...new Set(refused)] };
}
