// Builds the T4 60 s storyboard from hand-written scenes + whisper word timings,
// and validates it with the draft schema from T5 (same catalogue).
// usage: node build-storyboard.mjs <words.json> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { Storyboard } from "../t5/schema.mjs";

const [wordsFile, out] = process.argv.slice(2);
const src = "git-scm.com · Git Internals";
const cuts = [
  [0, "title-card@1", { title: "Git doesn't store changes", subtitle: null }],
  [
    2160,
    "kinetic-text@1",
    { words: "It stores snapshots.", emphasis: "snapshots" },
  ],
  [
    3880,
    "icon-callout@1",
    { icon: "search", text: "What really happens inside .git" },
  ],
  [
    7240,
    "kinetic-text@1",
    {
      words: "A content-addressable filesystem",
      emphasis: "content-addressable",
    },
  ],
  [
    10000,
    "icon-callout@1",
    { icon: "git", text: "Every object is named by the hash of its content" },
  ],
  [
    13200,
    "big-number@1",
    { value: "40", label: "hex characters in a SHA-1 name", sourceNote: src },
  ],
  [
    16840,
    "big-number@1",
    { value: "4", label: "object types", sourceNote: src },
  ],
  [
    19200,
    "kinetic-text@1",
    { words: "blob = one file's content", emphasis: "blob" },
  ],
  [
    21840,
    "code-snippet@1",
    {
      language: "text",
      code: "tree\n├─ blob  README.md\n├─ blob  main.ts\n└─ tree  src/",
      caption: "A tree is a directory",
    },
  ],
  [
    25520,
    "bullet-list@1",
    {
      heading: "A commit points to",
      items: ["one tree", "its parent", "the author"],
    },
  ],
  [
    29310,
    "icon-callout@1",
    { icon: "check", text: "An annotated tag points to a commit" },
  ],
  [
    31880,
    "icon-callout@1",
    { icon: "lock", text: "Stored zlib-compressed in .git/objects" },
  ],
  [
    35320,
    "code-snippet@1",
    {
      language: "bash",
      code: ".git/objects/\n  e6/\n    9de29bb2d1d6434b8b29ae775ad8c2e48c5391",
      caption: "First 2 characters = folder",
    },
  ],
  [
    39080,
    "code-snippet@1",
    {
      language: "bash",
      code: "$ git cat-file -p e69de29\n$ git cat-file -p HEAD\ntree 4b825dc\nauthor you",
      caption: "See any object",
    },
  ],
  [
    43320,
    "compare-split@1",
    {
      leftLabel: "Packfile",
      leftText: "Similar objects stored as deltas",
      rightLabel: "Commit",
      rightText: "Still points to a full snapshot",
    },
  ],
  [
    47320,
    "kinetic-text@1",
    { words: "Every commit = full snapshot", emphasis: "snapshot" },
  ],
  [
    50440,
    "icon-callout@1",
    { icon: "clock", text: "Checking out an old commit reads one tree" },
  ],
  [54440, "kinetic-text@1", { words: "Comment GIT", emphasis: "GIT" }],
  [
    56940,
    "cta-end@1",
    { keyword: "GIT", line: "Get the Git internals cheat sheet" },
  ],
];
const durationMs = 60000;
const scenes = cuts.map(([startMs, scene, props], i) => ({
  id: `s${i + 1}`,
  scene,
  startMs,
  endMs: cuts[i + 1]?.[0] ?? durationMs,
  props,
}));
const words = JSON.parse(readFileSync(wordsFile, "utf8"))
  .filter((w) => !w.text.startsWith("["))
  .map((w) => ({ ...w, highlight: false }));
const sb = {
  schemaVersion: 1,
  channelId: "sandbox",
  language: "en",
  width: 1080,
  height: 1920,
  fps: 30,
  audio: { assetId: "narration.wav", durationMs },
  captions: { style: "default", words },
  scenes,
};
const r = Storyboard.safeParse(sb);
if (!r.success) {
  console.error(
    r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n"),
  );
  process.exit(1);
}
writeFileSync(out, JSON.stringify(sb, null, 2));
console.log(
  `valid storyboard: ${scenes.length} scenes, ${words.length} caption words → ${out}`,
);
