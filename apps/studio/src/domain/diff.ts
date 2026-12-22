import type { DiffLine } from "@media/schema";

/** Above this many lines on each side the diff is not computed line by line (quadratic table). */
export const MAX_DIFF_LINES = 2000;

/**
 * PRD FR-PL-7: what changed between the previous version of a step and this
 * one. A longest-common-subsequence line diff; removed lines come before the
 * added lines that replace them. Past MAX_DIFF_LINES on either side it falls
 * back to "all removed, all added".
 */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before === "" ? [] : before.split("\n");
  const b = after === "" ? [] : after.split("\n");
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES)
    return [
      ...a.map((text) => ({ op: "remove" as const, text })),
      ...b.map((text) => ({ op: "add" as const, text })),
    ];
  // lcs[i][j]: length of the longest common subsequence of a[i..] and b[j..].
  const lcs = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      lcs[i]![j] =
        a[i] === b[j]
          ? lcs[i + 1]![j + 1]! + 1
          : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: "same", text: a[i]! });
      i += 1;
      j += 1;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      out.push({ op: "remove", text: a[i]! });
      i += 1;
    } else {
      out.push({ op: "add", text: b[j]! });
      j += 1;
    }
  }
  for (; i < a.length; i += 1) out.push({ op: "remove", text: a[i]! });
  for (; j < b.length; j += 1) out.push({ op: "add", text: b[j]! });
  return out;
}

/** Sorts object keys at every level, so equal values print the same (jsonb does not keep key order). */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort((a, b) => a.localeCompare(b))
        .map((k) => [k, sorted((value as Record<string, unknown>)[k])]),
    );
  return value;
}

/** The text a step output is diffed as: indented JSON with sorted keys. */
export function outputText(output: unknown): string {
  return output === null || output === undefined
    ? ""
    : JSON.stringify(sorted(output), null, 2);
}
