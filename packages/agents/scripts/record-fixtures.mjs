/* global process, console, URL */
// Records real CLI outputs for the AgentRunner fixture tests (TS-4). Run by
// hand, never in CI: it makes 6 small subscription calls (a success, a web
// search and a bad-model error per CLI). Outputs are sanitised before saving:
// ids and paths are replaced, and what an event says about this machine, its
// login or a page it read is left out.
//   npm run build -w @media/schema -w @media/agents && node packages/agents/scripts/record-fixtures.mjs
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ClaudeCliRunner, CodexCliRunner, execProcess } from "../dist/index.js";

const out = new URL("../test/fixtures/", import.meta.url).pathname;
const schema = z.strictObject({ word: z.string(), letters: z.number().int() });
const prompt = 'Reply with the word "git" and its number of letters.';

const ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const sanitise = (text, cwd) =>
  text
    .replaceAll(cwd, "/work")
    .replaceAll(process.env.HOME, "/home/user")
    .replace(ID, "00000000-0000-4000-8000-000000000000")
    .replace(/("credential_expires_at":")[^"]*/g, "$12000-01-01T00:00:00.000Z");

/** Of each event only what an adapter may read. */
const KEEP = ["type", "subtype", "is_error", "result", "structured_output"];
const only = (o, keys) =>
  Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));
function slim(line) {
  let e;
  try {
    e = JSON.parse(line);
  } catch {
    return line;
  }
  const out = only(e, [...KEEP, "message", "error"]);
  if (e.message?.content) {
    out.message = {
      content: [e.message.content]
        .flat()
        .map((c) => only(c, ["type", "name", "text", "input"])),
    };
  }
  if (e.event) {
    out.event = only(e.event, ["type"]);
    if (e.event.content_block)
      out.event.content_block = only(e.event.content_block, ["type", "name"]);
  }
  if (e.item) out.item = only(e.item, ["type", "text", "query", "action"]);
  return JSON.stringify(out);
}
const slimmed = (text) => text.split("\n").map(slim).join("\n");

async function record(Runner, agent, name, extraArgs = [], task = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "rec-"));
  let captured;
  const exec = async (req) => {
    const args = [req.args[0], ...extraArgs, ...req.args.slice(1)];
    const r = await execProcess({ ...req, args });
    captured = {
      code: r.code,
      stdout: slimmed(sanitise(r.stdout, cwd)),
      stderr: sanitise(r.stderr, cwd),
      timedOut: false,
      durationMs: r.durationMs,
    };
    const o = args.indexOf("-o");
    if (o > 0) {
      try {
        captured.lastMessage = readFileSync(args[o + 1], "utf8");
      } catch {
        captured.lastMessage = null;
      }
    }
    return r;
  };
  const result = await new Runner(exec).run({
    kind: "fixture",
    prompt,
    cwd,
    outputSchema: schema,
    timeoutMs: 120_000,
    ...task,
  });
  mkdirSync(join(out, agent), { recursive: true });
  writeFileSync(
    join(out, agent, `${name}.json`),
    `${JSON.stringify(captured, null, 2)}\n`,
  );
  console.log(agent, name, JSON.stringify(result).slice(0, 200));
}

const web = {
  web: true,
  prompt:
    'Search the web once for the Git homepage, open https://git-scm.com/, then answer with the word "git" and its number of letters.',
};
await Promise.all([
  record(ClaudeCliRunner, "claude", "web", [], web),
  record(CodexCliRunner, "codex", "web", [], web),
]);
await record(ClaudeCliRunner, "claude", "success");
await record(ClaudeCliRunner, "claude", "bad-model", [
  "--model",
  "no-such-model",
]);
await record(CodexCliRunner, "codex", "success");
await record(CodexCliRunner, "codex", "bad-model", ["-m", "no-such-model"]);
