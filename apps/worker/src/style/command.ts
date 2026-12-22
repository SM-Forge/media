import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Exec } from "@media/agents";
import { AGENT_IDS, type AgentId } from "@media/schema";
import type { Runners } from "../agent.js";
import { generateStyle } from "./generate.js";

export const STYLE_USAGE =
  "usage: node dist/main.js style --out <STYLE.md> [--agents claude-cli,codex-cli] <video> <video> <video> [<video> <video>]";

export interface StyleArgs {
  out: string;
  files: string[];
  agentOrder: AgentId[];
}

/** `style --out <file> [--agents a,b] <video>…`; throws the usage on anything else. */
export function parseStyleArgs(argv: readonly string[]): StyleArgs {
  let out: string | undefined;
  let agentOrder: AgentId[] = ["claude-cli", "codex-cli"];
  const files: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--out") out = argv[++i];
    else if (arg === "--agents") {
      const ids = (argv[++i] ?? "").split(",");
      if (!ids.every((id) => (AGENT_IDS as readonly string[]).includes(id)))
        throw new Error(`unknown agent in --agents\n${STYLE_USAGE}`);
      agentOrder = ids as AgentId[];
    } else if (arg.startsWith("--"))
      throw new Error(`unknown option ${arg}\n${STYLE_USAGE}`);
    else files.push(resolve(arg));
  }
  if (!out) throw new Error(`--out is required\n${STYLE_USAGE}`);
  return { out: resolve(out), files, agentOrder };
}

/**
 * The `style` command (PRD FR-CH-3): generates STYLE.md from local reference
 * videos, writes it to `--out` and returns a summary (measures, no
 * transcript). The work folder is private and deleted afterwards.
 */
export async function runStyleCommand(
  args: StyleArgs,
  tools: { exec: Exec; runners: Runners; whisperModel: string | undefined },
  tmp: string,
): Promise<Record<string, unknown>> {
  if (!tools.whisperModel)
    throw new Error("WHISPER_MODEL is required (the whisper.cpp model file)");
  const workdir = await mkdtemp(join(tmp, "style-"));
  try {
    const started = Date.now();
    const result = await generateStyle(
      {
        exec: tools.exec,
        runners: tools.runners,
        whisperModel: tools.whisperModel,
      },
      { files: args.files, workdir, agentOrder: args.agentOrder },
    );
    await writeFile(args.out, result.styleMd, { mode: 0o600 });
    return {
      out: args.out,
      agent: result.agent,
      seconds: Math.round((Date.now() - started) / 1000),
      rules: result.guide.rules.length,
      droppedRules: result.dropped,
      neverDo: result.guide.neverDo.length + 1,
      structureOverride: result.guide.structure !== null,
      references: result.analyses.map((a) => ({
        name: a.name,
        durationS: a.durationS,
        shots: a.shots,
        integratedLufs: a.integratedLufs,
        language: a.speech.language,
        wordsPerMinute: a.speech.wordsPerMinute,
        sheets: a.sheets.length,
      })),
    };
  } finally {
    await rm(workdir, { recursive: true, force: true });
  }
}
