// Reads the Studio's CSS and names what causes most layout faults (docs/DESIGN.md).
//
//   npm run check:css -w @media/studio [-- --list <rule> | --write]
//
// known-css.json has how often each file breaks each rule today. More fails, and
// so does less, until --write stores it: the count can only fall. It ends with 1
// when a count changed, and 2 when it could not look.
import console from "node:console";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    list: { type: "string" },
    known: { type: "string" },
    write: { type: "boolean", default: false },
  },
});
const root = positionals[0];
if (!root || !existsSync(root)) {
  console.error("Say where the CSS is: css-rules.js <folder>");
  process.exit(2);
}

const SIZES = ["11", "12", "13", "14", "15", "16", "18", "22", "26"];
const RULES = {
  "grid-1fr": "a column of 1fr grows with its content: write minmax(0, 1fr)",
  "nowrap-alone":
    "nowrap without what happens when it does not fit (ellipsis, clip or a scroll box in the same rule)",
  colour: "a colour that is not a token",
  "font-size": `a size outside the scale (${SIZES.join(", ")} px)`,
  breakpoint:
    "a window width other than 768 or 1280: ask the room with @container",
  "side-panel":
    "a fixed column of 200 px or more, in a rule that no @container or @media holds",
  "z-index": "a layer above 9 that is not a token",
};

/** Rules with their line, and the at-rules around them. */
function* parse(text) {
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, (c) =>
    c.replace(/[^\n]/g, " "),
  );
  const stack = [];
  let start = 0,
    line = 1,
    from = 1;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c === "\n") line++;
    if (c === "{") {
      stack.push({
        head: clean.slice(start, i).trim(),
        line: from,
        body: i + 1,
      });
      start = i + 1;
      from = line;
    } else if (c === "}") {
      const top = stack.pop();
      if (top && !top.head.startsWith("@"))
        yield {
          selector: top.head,
          line: top.line,
          body: clean.slice(top.body, i),
          around: stack.map((s) => s.head),
        };
      start = i + 1;
      from = line;
    } else if (c === ";") {
      start = i + 1;
      from = line;
    } else if (start === i && /\s/.test(c)) {
      start = i + 1;
      from = line;
    }
  }
}
function* look(text) {
  for (const { selector, line, body, around } of parse(text)) {
    const say = (rule, what) => ({
      rule,
      line: line,
      what: `${selector.split("\n")[0]} { ${what} }`,
    });
    const tokens = /^(:root|\[data-theme)/.test(selector);
    for (const [, prop, value] of body.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)) {
      const v = value.replace(/\s+/g, " ").trim();
      if (/^grid-template(-columns)?$/.test(prop)) {
        if (
          /(^|\s)[\d.]*1?fr\b/.test(
            v.replace(/minmax\([^()]*(\([^()]*\)[^()]*)*\)/g, ""),
          )
        )
          yield say("grid-1fr", `${prop}: ${v}`);
        const fixed = [
          ...v
            .replace(/repeat\(.*?\)\)?|minmax\([^)]*\)/g, "")
            .matchAll(/(\d+)px/g),
        ].some(([, n]) => Number(n) >= 200);
        if (fixed && !around.some((a) => /@(container|media)/.test(a)))
          yield say("side-panel", `${prop}: ${v}`);
      }
      if (
        prop === "white-space" &&
        v === "nowrap" &&
        !/text-overflow|overflow(-x)?\s*:\s*(auto|scroll)|clip-path/.test(body)
      )
        yield say("nowrap-alone", v);
      if (
        !tokens &&
        !prop.startsWith("--") &&
        /#[0-9a-f]{3,8}\b|\brgba?\(\s*\d/i.test(v) &&
        !/url\(/.test(v)
      )
        yield say("colour", `${prop}: ${v.slice(0, 60)}`);
      if (prop === "font-size") {
        const m = /^([\d.]+)px$/.exec(v);
        if (m && !SIZES.includes(m[1])) yield say("font-size", v);
      }
      if (prop === "z-index" && Number(v) > 9) yield say("z-index", v);
    }
  }
  for (const m of text.matchAll(/@media[^{]*/g))
    for (const [, n] of m[0].matchAll(/(\d+)px/g))
      if (/width/.test(m[0]) && !["767", "768", "1279", "1280"].includes(n))
        yield {
          rule: "breakpoint",
          line: text.slice(0, m.index).split("\n").length,
          what: m[0].trim(),
        };
}

const files = readdirSync(root, { recursive: true })
  .filter((f) => f.endsWith(".css"))
  .sort();
const now = {},
  all = [];
for (const file of files)
  for (const hit of look(readFileSync(join(root, file), "utf8"))) {
    all.push({ file, ...hit });
    (now[file] ??= {})[hit.rule] ??= 0;
    now[file][hit.rule]++;
  }
if (values.list)
  for (const h of all.filter((h) => h.rule === values.list))
    console.log(`${h.file}:${h.line}  ${h.what}`);
else
  for (const [rule, why] of Object.entries(RULES))
    console.log(
      `${String(all.filter((h) => h.rule === rule).length).padStart(4)}  ${rule}: ${why}`,
    );
if (values.known && values.write) {
  writeFileSync(values.known, JSON.stringify(now, null, 2) + "\n");
} else if (values.known) {
  const before = JSON.parse(readFileSync(values.known, "utf8"));
  for (const file of new Set([...Object.keys(before), ...Object.keys(now)]))
    for (const [rule, why] of Object.entries(RULES)) {
      const [was, is] = [before[file]?.[rule] ?? 0, now[file]?.[rule] ?? 0];
      if (is === was) continue;
      process.exitCode = 1;
      if (is < was) {
        console.log(
          `✗ ${file}: ${rule} fell from ${was} to ${is}. Good: store it with --write.`,
        );
        continue;
      }
      console.log(`✗ ${file}: ${rule} rose from ${was} to ${is}. ${why}`);
      for (const h of all.filter((h) => h.file === file && h.rule === rule))
        console.log(`    ${h.file}:${h.line}  ${h.what}`);
    }
  if (!process.exitCode) console.log("✓ nothing new");
}
