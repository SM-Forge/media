import {
  markOf,
  TrendScanInput,
  TOPIC_SCORE_VERSION,
  topicKeys,
  trendPicksFor,
  weightedPoints,
  weightedScore,
  type ClaimedJob,
  type CompleteRequest,
  type MarkedText,
  type TopicSource,
  type TrendCandidate,
  type TrendScanOutput,
  type TrendSourceReport,
  type TrendTopic,
} from "@media/schema";
import { runAgent, withLastFailure, type Runners } from "../agent.js";
import { JobFailure, validInput, type JobContext } from "../handlers.js";
import { trendPrompt } from "../prompts/trends.js";
import type { Fetch } from "./http.js";
import { SourceSkipped, fetchSource } from "./sources.js";

/** Scoring is one short agent run. */
export const TREND_SCAN_TIMEOUT_MS = 10 * 60 * 1000;
/** Most candidates one agent run scores (taken in turn from each source). */
export const MAX_CANDIDATES = 100;

export interface TrendDeps {
  fetch: Fetch;
  youtubeApiKey?: string | undefined;
  now?: () => Date;
}

/**
 * The `trend_scan` job (PRD FR-TP-2, TRD §7). Worker code fetches the
 * channel's sources (TRD §10.2, AR-2); one failing source is reported and the
 * scan goes on. Candidates the channel already used or was shown are dropped,
 * then an agent with no tools scores the rest. A topic is always a fetched
 * candidate: the agent only names indexes, so it cannot invent a link.
 */
export function trendScanHandler(runners: Runners, deps: TrendDeps) {
  const now = deps.now ?? (() => new Date());
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(TrendScanInput.safeParse(job.input), "trend scan");
    ctx.report({ phase: "sources" });
    const fetched = await Promise.all(
      input.sources.map((source) =>
        fetchSource(source, {
          fetch: deps.fetch,
          now,
          youtubeApiKey: deps.youtubeApiKey,
          language: input.channel.language,
          signal: ctx.signal,
        }).then(
          (items) => ({ source, items }) as const,
          (error: unknown) => ({ source, error }) as const,
        ),
      ),
    );
    const failed = fetched.filter(
      (f) => "error" in f && !(f.error instanceof SourceSkipped),
    );
    // Nothing fetched and something failed: likely the network, so retry.
    if (failed.length > 0 && fetched.every((f) => "error" in f))
      throw new JobFailure(
        "error",
        `no source answered: ${fetched.map((f) => `${f.source.type}: ${message("error" in f ? f.error : undefined)}`).join("; ")}`,
      );

    const seen = new Set(input.exclude);
    const reports: TrendSourceReport[] = [];
    const perSource: TrendCandidate[][] = [];
    for (const f of fetched) {
      if ("error" in f) {
        reports.push(
          report(
            f.source,
            f.error instanceof SourceSkipped ? "skipped" : "failed",
            0,
            message(f.error),
          ),
        );
        continue;
      }
      const fresh = f.items.filter((c) => {
        const keys = topicKeys(c);
        if (keys.some((k) => seen.has(k))) return false;
        for (const k of keys) seen.add(k);
        return true;
      });
      perSource.push(fresh);
      reports.push(
        report(
          f.source,
          "ok",
          fresh.length,
          `${f.items.length - fresh.length} already seen`,
        ),
      );
    }

    const candidates = interleave(perSource).slice(0, MAX_CANDIDATES);
    if (candidates.length === 0)
      return { output: result([], 0, reports), assetIds: [] };

    const texts = input.check?.texts ?? [];
    const never = input.check?.never ?? [];
    const { output, agent } = await runAgent(runners, input.agentOrder, ctx, {
      kind: "trend_scan",
      prompt: withLastFailure(trendPrompt(input, candidates), job),
      cwd: ctx.workdir,
      outputSchema: trendPicksFor(candidates.length),
      timeoutMs: TREND_SCAN_TIMEOUT_MS,
    });
    // Best first, the order being the rank: by the unrounded total, then the
    // criteria by weight, then the candidate, never by the answer's order.
    const ranked = [...output.picks].sort(
      (a, b) =>
        weightedPoints(b.criteria) - weightedPoints(a.criteria) ||
        b.criteria.relevance.score - a.criteria.relevance.score ||
        b.criteria.momentum.score - a.criteria.momentum.score ||
        b.criteria.shortVideo.score - a.criteria.shortVideo.score ||
        a.candidate - b.candidate,
    );
    const topics = ranked
      .slice(0, input.resultLimit)
      .map((pick): TrendTopic => {
        const c = candidates[pick.candidate]!;
        return {
          source: c.source,
          title: c.title,
          summary: c.summary,
          url: c.url,
          signal: c.signal,
          publishedAt: c.publishedAt,
          score: weightedScore(pick.criteria),
          scoring: {
            version: TOPIC_SCORE_VERSION,
            criteria: pick.criteria,
            agent,
          },
          why: pick.why,
          angle: pick.angle,
          keys: keysOf(c),
          // A Studio that did not ask would refuse the answer.
          ...(input.check && {
            mark: markOf(
              pick.mark,
              [c.title, c.summary, pick.why, pick.angle].join("\n"),
              never,
            ),
          }),
        };
      });
    // Two answers about one text: neither is to be trusted.
    const marks = texts.flatMap((text, index): MarkedText[] => {
      const [its, again] = output.texts.filter((t) => t.text === index);
      return its && !again
        ? [{ text, mark: markOf(its.mark, text, never) }]
        : [];
    });
    return {
      output: {
        ...result(topics, candidates.length, reports),
        ...(input.check && { marks }),
      },
      assetIds: [],
    };
  };
}

/** A candidate always has its URL key, so `keys` is never empty. */
function keysOf(c: TrendCandidate): string[] {
  const keys = topicKeys(c);
  return keys.length > 0 ? keys : [`url:${c.url}`];
}

/** One from each source in turn, so a large source cannot crowd out the others. */
export function interleave<T>(lists: readonly (readonly T[])[]): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++)
    for (const l of lists) if (i < l.length) out.push(l[i]!);
  return out;
}

function report(
  source: TopicSource,
  status: TrendSourceReport["status"],
  items: number,
  detail: string,
): TrendSourceReport {
  return { source, status, items, detail: detail.slice(0, 300) };
}

function result(
  topics: TrendTopic[],
  candidates: number,
  sources: TrendSourceReport[],
): TrendScanOutput {
  return { topics, candidates, sources };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}
