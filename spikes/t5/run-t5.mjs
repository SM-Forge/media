// T5 (TRD §12): N script→storyboard runs per CLI, trusted fixture input only.
// usage: node run-t5.mjs --agent claude|codex [--runs 10]
// Writes raw results to ../out/t5/<agent>/ (git-ignored) and a summary JSON.
import { spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { catalogueForAgent } from "./catalogue.mjs";
import {
  ScriptOutput,
  Storyboard,
  StoryboardAgentOutput,
  scriptJsonSchema,
  storyboardJsonSchema,
} from "./schema.mjs";
import { assemble, sectionTimings } from "./timing.mjs";

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .join(" ")
    .split("--")
    .filter(Boolean)
    .map((a) => a.trim().split(/\s+/)),
);
const agent = args.agent;
const runs = Number(args.runs ?? 10);
const from = Number(args.from ?? 1);
if (!["claude", "codex"].includes(agent))
  throw new Error("--agent claude|codex");
const outDir = path.resolve(
  process.env.T5_FAKE ? "../out/t5-fake" : "../out/t5",
  agent,
);
mkdirSync(outDir, { recursive: true });
const brief = JSON.parse(readFileSync("fixtures/brief.json", "utf8"));
const USAGE_LIMIT =
  /usage limit|rate limit|limit reached|too many requests|quota/i;

function exec(cmd, argv, input, cwd, timeoutMs = 300_000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, argv, {
      cwd,
      env: { ...process.env, GIT_CONFIG_COUNT: "0" },
    });
    let stdout = "",
      stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, ms: Date.now() - t0 });
    });
    child.stdin.end(input);
  });
}

async function callClaude(prompt, schema, cwd) {
  const r = await exec(
    "claude",
    [
      "-p",
      "--output-format",
      "json",
      "--json-schema",
      JSON.stringify(schema),
      "--tools",
      "",
      "--strict-mcp-config",
      "--setting-sources",
      "project",
      "--no-session-persistence",
    ],
    prompt,
    cwd,
  );
  let parsed = null,
    output = null;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    /* not JSON */
  }
  if (parsed) output = parsed.structured_output ?? tryJson(parsed.result);
  return {
    ms: r.ms,
    code: r.code,
    output,
    usageLimit:
      USAGE_LIMIT.test(r.stderr) ||
      (parsed?.is_error && USAGE_LIMIT.test(String(parsed?.result))),
    usage: parsed
      ? {
          input: parsed.usage?.input_tokens,
          output: parsed.usage?.output_tokens,
          cacheRead: parsed.usage?.cache_read_input_tokens,
          cacheWrite: parsed.usage?.cache_creation_input_tokens,
          apiEquivalentUsd: parsed.total_cost_usd,
          models: Object.keys(parsed.modelUsage ?? {}),
        }
      : null,
    raw: r.stdout.slice(0, 20000),
    stderr: r.stderr.slice(0, 2000),
  };
}

async function callCodex(prompt, schema, cwd) {
  const schemaFile = path.join(cwd, "schema.json"),
    lastFile = path.join(cwd, "last.txt");
  writeFileSync(schemaFile, JSON.stringify(schema));
  const r = await exec(
    "codex",
    [
      "exec",
      "--sandbox",
      "read-only",
      "--skip-git-repo-check",
      "--ephemeral",
      "--ignore-user-config",
      "--ignore-rules",
      "-C",
      cwd,
      "--output-schema",
      schemaFile,
      "--json",
      "-o",
      lastFile,
      "-",
    ],
    prompt,
    cwd,
  );
  let last = "";
  try {
    last = readFileSync(lastFile, "utf8");
  } catch {
    /* none */
  }
  const events = r.stdout.split("\n").map(tryJson).filter(Boolean);
  const done = events.filter((e) => e.type === "turn.completed").at(-1);
  const model = events.find((e) => e.model)?.model ?? null;
  return {
    ms: r.ms,
    code: r.code,
    output: tryJson(last),
    usageLimit:
      USAGE_LIMIT.test(r.stderr) ||
      events.some(
        (e) => e.type === "error" && USAGE_LIMIT.test(JSON.stringify(e)),
      ),
    usage: done?.usage
      ? {
          input: done.usage.input_tokens,
          output: done.usage.output_tokens,
          cacheRead: done.usage.cached_input_tokens,
          reasoning: done.usage.reasoning_output_tokens,
          models: model ? [model] : [],
        }
      : null,
    raw: r.stdout.slice(-20000),
    stderr: r.stderr.slice(0, 2000),
  };
}

function tryJson(s) {
  try {
    return typeof s === "string" ? JSON.parse(s) : (s ?? null);
  } catch {
    return null;
  }
}
// T5_FAKE=1: offline dry run of the harness with canned answers (no CLI call).
async function callFake(prompt) {
  const isScript = prompt.startsWith("You write the narration");
  const retry = prompt.includes("rejected by the validator");
  const script = {
    hooks: [
      { text: "Git never stored your changes.", why: "surprise" },
      { text: "What is inside .git?", why: "curiosity" },
    ],
    chosenHook: 0,
    rationale: "contrarian opener",
    sections: [
      "hook",
      "context",
      "point",
      "point",
      "point",
      "outcome",
      "cta",
    ].map((kind) => ({
      kind,
      text: "word ".repeat(kind === "hook" ? 5 : 14).trim(),
    })),
  };
  if (isScript)
    return {
      ms: 1,
      code: 0,
      output: script,
      usageLimit: false,
      usage: { input: 1, output: 1 },
    };
  const d = Number(/lasts exactly (\d+) ms/.exec(prompt)[1]);
  const scenes = [
    {
      id: "s1",
      scene: "title-card@1",
      startMs: 0,
      endMs: 3000,
      props: { title: "Git", subtitle: null },
    },
  ];
  let c = 3000;
  while (d - c > 5000) {
    scenes.push({
      id: `s${scenes.length + 1}`,
      scene: "kinetic-text@1",
      startMs: c,
      endMs: c + 3000,
      props: { words: "a b c", emphasis: null },
    });
    c += 3000;
  }
  scenes.push({
    id: `s${scenes.length + 1}`,
    scene: "cta-end@1",
    startMs: c,
    endMs: retry ? d : d + 1,
    props: { keyword: "GIT", line: "Comment GIT" },
  });
  return {
    ms: 1,
    code: 0,
    output: { rationale: "fake", scenes },
    usageLimit: false,
    usage: { input: 1, output: 1 },
  };
}
const call = process.env.T5_FAKE
  ? callFake
  : agent === "claude"
    ? callClaude
    : callCodex;
const errorsOf = (res) =>
  res.error.issues
    .map((i) => `- ${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("\n");

function scriptPrompt() {
  return `You write the narration script of a vertical short video (30–90 s) for the channel described below.
Language: ${brief.channel.language} only. Audience: ${brief.channel.audience}.
Use ONLY the facts in the brief; never add a number that is not in it; respect the "avoid" list.
Structure (in this order): 1 "hook" section (0–2 s), 1 "context" section, exactly 3 "point" sections, 1 "outcome" section, 1 "cta" section that asks viewers to comment the keyword "${brief.channel.ctaKeyword}".
Write 2 or 3 hook variants in "hooks", pick one in "chosenHook" (0-based) and explain why in "rationale". The "hook" section text must be the chosen hook.
Spoken text only: no stage directions, no emojis. Aim for 110–170 words in total.
Brief (trusted input):
${JSON.stringify(brief, null, 2)}
Answer with JSON matching the provided schema.`;
}

function storyboardPrompt(script, timings, durationMs) {
  return `You turn a narration script into a storyboard for a 1080×1920 vertical video, choosing scenes ONLY from the catalogue.
The narration audio lasts exactly ${durationMs} ms. Each section is spoken in the time window given below.
Hard rules (they are checked by code):
1. scenes are contiguous: the first starts at 0, each next one starts exactly where the previous ended, the last ends at exactly ${durationMs}.
2. every scene's duration (endMs − startMs) is within that scene's [minMs, maxMs] from the catalogue.
3. "scene" is a "key@version" from the catalogue; "props" validate against that scene's props schema (respect max lengths; at most 8 lines of code).
4. use only facts from the script; never invent numbers. Ids are "s1", "s2", ….
Prefer a cut every 1.5–4 s, align cuts with section boundaries, and put the cta-end scene last.
Explain your main choices in "rationale".
Script sections with their time windows:
${JSON.stringify(timings, null, 2)}
Scene catalogue:
${JSON.stringify(catalogueForAgent(), null, 2)}
Answer with JSON matching the provided schema.`;
}

async function attempt(
  kind,
  prompt,
  schema,
  zodSchema,
  cwd,
  extraCheck = (x) => ({ success: true, data: x }),
) {
  const tries = [];
  let p = prompt;
  for (let t = 1; t <= 2; t++) {
    const r = await call(p, schema, cwd);
    let res = zodSchema.safeParse(r.output);
    if (res.success) res = extraCheck(res.data);
    tries.push({
      try: t,
      ms: r.ms,
      code: r.code,
      valid: res.success,
      errors: res.success ? null : errorsOf(res),
      usage: r.usage,
      usageLimit: r.usageLimit,
      raw: res.success ? undefined : r.raw,
      stderr: r.code ? r.stderr : undefined,
    });
    if (r.usageLimit) return { ok: false, usageLimit: true, tries };
    if (res.success) return { ok: true, data: res.data, tries };
    p = `${prompt}\n\nYour previous answer was rejected by the validator:\n${errorsOf(res)}\nPrevious answer:\n${JSON.stringify(r.output)}\nFix every error and answer again.`;
  }
  return { ok: false, tries };
}

const results = [];
for (let i = from; i < from + runs; i++) {
  const cwd = mkdtempSync(path.join(tmpdir(), `t5-${agent}-`));
  const run = { run: i, agent };
  try {
    run.script = await attempt(
      "script",
      scriptPrompt(),
      scriptJsonSchema(),
      ScriptOutput,
      cwd,
    );
    if (run.script.ok) {
      const { timings, durationMs, words } = sectionTimings(
        run.script.data.sections,
      );
      run.durationMs = durationMs;
      run.storyboard = await attempt(
        "storyboard",
        storyboardPrompt(run.script.data, timings, durationMs),
        storyboardJsonSchema(),
        StoryboardAgentOutput,
        cwd,
        (data) => {
          const sb = assemble(data.scenes, durationMs, words, brief.channel);
          const full = Storyboard.safeParse(sb);
          return full.success ? { success: true, data: sb } : full;
        },
      );
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  run.valid = Boolean(run.script?.ok && run.storyboard?.ok);
  run.firstTry =
    run.valid &&
    run.script.tries.length === 1 &&
    run.storyboard.tries.length === 1;
  results.push(run);
  writeFileSync(
    path.join(outDir, `run-${String(i).padStart(2, "0")}.json`),
    JSON.stringify(run, null, 2),
  );
  console.log(
    JSON.stringify({
      run: i,
      valid: run.valid,
      firstTry: run.firstTry,
      scriptTries: run.script?.tries.length,
      storyboardTries: run.storyboard?.tries.length ?? 0,
    }),
  );
  if (run.script?.usageLimit || run.storyboard?.usageLimit) {
    console.log("usage limit hit: stopping");
    break;
  }
}
const all = readdirSync(outDir)
  .filter((f) => /^run-\d+\.json$/.test(f))
  .sort()
  .map((f) => JSON.parse(readFileSync(path.join(outDir, f), "utf8")));
writeFileSync(
  path.join(outDir, "summary.json"),
  JSON.stringify(
    all.map(({ run, valid, firstTry, durationMs, script, storyboard }) => ({
      run,
      valid,
      firstTry,
      durationMs,
      script: script?.tries.map(({ raw, ...t }) => t),
      storyboard: storyboard?.tries.map(({ raw, ...t }) => t),
    })),
    null,
    2,
  ),
);
