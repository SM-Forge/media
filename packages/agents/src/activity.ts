import { tryJson } from "./result.js";

/** What an agent is doing now, as its own CLI says it: never a guess. */
export type AgentActivity =
  | { doing: "searching" | "writing" | "checking" }
  /** A page of the web, or without `url` the local files it was given. */
  | { doing: "reading"; url?: string };

interface ClaudeBlock {
  type?: string;
  name?: string;
  input?: { url?: unknown };
}
interface ClaudeEvent {
  type?: string;
  event?: { type?: string; content_block?: ClaudeBlock };
  message?: { content?: ClaudeBlock[] };
}

const page = (url: unknown): AgentActivity =>
  typeof url === "string" && url
    ? { doing: "reading", url }
    : { doing: "reading" };

/**
 * One line of `claude --output-format stream-json`. A tool is named before it
 * runs; the answer is a tool too, and its block starts when the writing does.
 */
export function claudeActivity(line: string): AgentActivity | undefined {
  // Most lines are pieces of text: only a tool's are worth parsing.
  if (!line.includes('"tool_use"')) return undefined;
  const e = tryJson(line) as ClaudeEvent | undefined;
  if (e?.type === "stream_event") {
    const block = e.event?.content_block;
    return e.event?.type === "content_block_start" &&
      block?.name === "StructuredOutput"
      ? { doing: "writing" }
      : undefined;
  }
  if (e?.type !== "assistant") return undefined;
  const tool = e.message?.content?.findLast((c) => c.type === "tool_use");
  switch (tool?.name) {
    case "WebSearch":
      return { doing: "searching" };
    case "WebFetch":
      return page(tool.input?.url);
    case "Read":
    case "Glob":
    case "Grep":
      return { doing: "reading" };
    default:
      return undefined;
  }
}

interface CodexItem {
  type?: string;
  item?: { type?: string; action?: { type?: string; url?: unknown } };
}

/**
 * One line of `codex exec --json`. It names a search or a page once it has
 * it, and does not say when it starts to write.
 */
export function codexActivity(line: string): AgentActivity | undefined {
  const e = tryJson(line) as CodexItem | undefined;
  if (e?.item?.type === "command_execution") return { doing: "reading" };
  if (e?.type !== "item.completed" || e.item?.type !== "web_search")
    return undefined;
  switch (e.item.action?.type) {
    case "search":
      return { doing: "searching" };
    case "open_page":
      return page(e.item.action.url);
    default:
      return undefined;
  }
}
