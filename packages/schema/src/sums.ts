import { figuresIn } from "./figures.js";
import type { ScriptIssue } from "./script.js";
import { numbersIn, type ScriptOutput, type Sum } from "./steps.js";

// V12-35, PRD FR-SC-6: the calculations of a script, checked.

/** A spoken number is rounded, "nearly four cents" for 3.69: this far from the exact one is still true. */
const ROUNDING = 0.1;

/** From one unit to another: nobody needs a source for these. */
const CONVERSIONS: ReadonlySet<number> = new Set([
  ...[2, 7, 10, 12, 24, 30, 52, 60, 100, 365, 365.25, 1000, 1024, 3600],
  ...[1e6, 1e9, 1e12],
]);

const SCALES: Record<string, number> = {
  thousand: 1e3,
  mille: 1e3,
  million: 1e6,
  millions: 1e6,
  billion: 1e9,
  milliard: 1e9,
  milliards: 1e9,
  trillion: 1e12,
};
const QUANTITY = new RegExp(
  String.raw`(\d+(?:[.,]\d+)*)(?:\s*(${Object.keys(SCALES)
    .sort((a, b) => b.length - a.length)
    .join("|")})\b)?`,
  "gi",
);

/** `1,250,000` and `1.250.000` have thousands; `22.5` and `22,5` have decimals. */
function valueOf(figures: string): number {
  if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(figures))
    return Number(figures.replaceAll(",", ""));
  if (/^[1-9]\d{0,2}(?:\.\d{3}){2,}$/.test(figures))
    return Number(figures.replaceAll(".", ""));
  return Number(figures.replace(",", "."));
}

/** The amounts a text names: "15 billion miles" is 15000000000. */
export function quantitiesIn(text: string): number[] {
  return [...text.matchAll(QUANTITY)].map(
    ([, figures, scale]) =>
      valueOf(figures!) * (scale ? SCALES[scale.toLowerCase()]! : 1),
  );
}

/** The result of a calculation in + - * / and brackets, or null when it is not one. */
export function calculate(how: string): number | null {
  const plain = how
    .replaceAll(/[×x]/gi, "*")
    .replaceAll("÷", "/")
    .replaceAll("−", "-")
    .replaceAll(QUANTITY, (amount) => String(quantitiesIn(amount)[0]));
  const parts = plain.match(/\d+(?:\.\d+)?|[-+*/()]|[^\s]/g) ?? [];
  let at = 0;
  const value = (): number => {
    const part = parts[at++];
    if (part === "(") {
      const inside = total();
      return parts[at++] === ")" ? inside : Number.NaN;
    }
    return part !== undefined && /^\d/.test(part) ? Number(part) : Number.NaN;
  };
  const product = (): number => {
    let n = value();
    while (parts[at] === "*" || parts[at] === "/")
      n = parts[at++] === "*" ? n * value() : n / value();
    return n;
  };
  const total = (): number => {
    let n = product();
    while (parts[at] === "+" || parts[at] === "-")
      n = parts[at++] === "+" ? n + product() : n - product();
    return n;
  };
  const result = total();
  return at === parts.length && Number.isFinite(result) ? result : null;
}

/** The numbers a script may say on top of those of the facts: what it worked out, and what it took for granted. */
export const numbersOfSums = (sums: readonly Sum[]): string[] =>
  sums.flatMap((s) => numbersIn(`${s.number} ${s.assumes ?? ""}`));

/** The calculations a script really uses: one it does not say aloud is only noise for the owner. */
export function sumsSaid(script: Pick<ScriptOutput, "sections" | "sums">) {
  const text = script.sections.map((s) => s.text).join(" ");
  const figures = figuresIn(text);
  return (script.sums ?? []).filter((s) => {
    // A figure it takes for granted needs the calculation as much.
    const own = [...figuresIn(`${s.number} ${s.assumes ?? ""}`)];
    return own.length > 0
      ? own.some((n) => figures.has(n))
      : text.toLowerCase().includes(s.number.toLowerCase());
  });
}

/** Where a calculation is wrong, or starts from a number nobody gave (FR-SC-6). */
export function sumIssues(
  sums: readonly Sum[],
  facts: readonly string[],
): ScriptIssue[] {
  const known = new Set(
    facts.flatMap((f) => [
      ...quantitiesIn(f),
      ...[...figuresIn(f)].map(Number),
    ]),
  );
  return sums.flatMap((sum, i) => {
    const issue = (key: keyof Sum, message: string): ScriptIssue => ({
      path: ["sums", i, key],
      message,
    });
    const result = calculate(sum.how);
    if (result === null)
      return [
        issue("how", `"${sum.how}" is not a calculation: figures and + - * /`),
      ];
    const issues: ScriptIssue[] = [];
    const [said] = [
      ...quantitiesIn(sum.number),
      ...[...figuresIn(sum.number)].map(Number),
    ];
    if (said === undefined || Math.abs(said - result) > ROUNDING * result)
      issues.push(
        issue(
          "number",
          `"${sum.number}" is not what ${sum.how} gives: ${Number(result.toPrecision(4))}`,
        ),
      );
    const assumed = quantitiesIn(sum.assumes ?? "");
    const used = quantitiesIn(sum.how);
    const fromFacts = (n: number) => known.has(n);
    for (const n of used)
      if (!fromFacts(n) && !assumed.includes(n) && !CONVERSIONS.has(n))
        issues.push(
          issue(
            "how",
            `${n} in "${sum.how}" is in no fact of the brief, nor in what the calculation assumes`,
          ),
        );
    if (!used.some(fromFacts))
      issues.push(
        issue("how", `"${sum.how}" starts from no number of the facts`),
      );
    return issues;
  });
}
