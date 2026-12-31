import {
  effectiveMode,
  ThumbnailOutput,
  VoiceInput,
  type Channel,
  type DiffLine,
  type Mode,
  type Step,
  type StepKind,
  type VideoDetail,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { pretty } from "./editors.js";
import { STEP_STATE_LABELS, stepState } from "./labels.js";
import { moment } from "./live.js";
import { Facts } from "./step-views.js";
import { useVoiceName } from "./video-voice.js";

// The right side of the review page: why the step is as it is, what changed,
// its versions and what the agent was given (PRD FR-PL-3, FR-PL-7, FR-PL-8).

export const MODE_LABELS: Record<Mode, string> = {
  manual: "Waits for you",
  auto: "Passes on its own",
};

/** What a step was given, without the earlier drawings (V12-52): the version before shows them. */
export function withoutDrawings(input: unknown): unknown {
  if (!input || typeof input !== "object" || !("drawn" in input)) return input;
  const { drawn, ...rest } = input;
  return Array.isArray(drawn)
    ? { ...rest, drawn: `${drawn.length} not shown` }
    : rest;
}

/** The video was rejected at this step: at its gate, or because it failed. */
export const rejectedAt = (video: VideoDetail, latest: Step) =>
  video.status === "rejected" &&
  ["rejected", "failed"].includes(stepState(video, latest));

/** FR-PL-4: the mode a step runs in, and who decided it. */
export function modeOf(
  video: VideoDetail,
  kind: StepKind,
  channel: Channel | undefined,
): { mode: Mode; from: string } {
  const own = video.modes[kind];
  const channelDefault = channel?.defaultModes[kind];
  return {
    mode: effectiveMode({ stepOverride: own, channelDefault }),
    from: own
      ? "set for this video"
      : channelDefault
        ? "the channel's default"
        : "the default",
  };
}

/** FR-PL-8: the agent's reason for its choices, from the step or its output. */
function rationaleOf(s: Step): string | null {
  const fromOutput =
    s.output && typeof s.output === "object" && "rationale" in s.output
      ? s.output.rationale
      : null;
  if (s.kind === "thumbnail") {
    const made = ThumbnailOutput.safeParse(s.output).data;
    if (made?.type === "options") return made.tip.reason;
  }
  return typeof fromOutput === "string" ? fromOutput : s.rationale;
}

/** A gate that a newer version closed is not waiting any more. */
export const versionStatus = (video: VideoDetail, s: Step, latest: boolean) =>
  !latest && s.status === "waiting_owner"
    ? "Replaced"
    : STEP_STATE_LABELS[stepState(video, s)];

const CONTEXT = 1;
/** Only the lines that changed, with the one around them. */
export function changedLines(lines: readonly DiffLine[]): (DiffLine | null)[] {
  const near = lines.map((_, i) =>
    lines
      .slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1)
      .some((l) => l.op !== "same"),
  );
  return lines.flatMap((l, i) =>
    near[i] ? [l] : i > 0 && near[i - 1] ? [null] : [],
  );
}

const SIGNS = { add: ["+", "New: "], remove: ["−", "Gone: "], same: ["", ""] };

/** Why two versions have nothing to compare; null when both made something. */
function nothingToCompare(step: Step, before: Step): string | null {
  if (step.output === null)
    return step.status === "failed"
      ? "This version made nothing, so there is nothing to compare."
      : "This version is not made yet. What changed is shown here once it is.";
  return before.output === null
    ? `Version ${before.version} made nothing, so there is nothing to compare.`
    : null;
}

/** FR-PL-7: what is new in this version, in words. */
function Changes({ step, before }: { step: Step; before: Step }) {
  const nothing = nothingToCompare(step, before);
  return (
    <Section title={`Changes since v${before.version}`}>
      {nothing ? <p>{nothing}</p> : <Difference step={step} before={before} />}
    </Section>
  );
}

function Difference({ step, before }: { step: Step; before: Step }) {
  const api = useApi();
  const nameOf = useVoiceName();
  const diff = useQuery({
    queryKey: ["diff", step.id],
    queryFn: () => api.stepDiff(step.id),
  });
  if (diff.error) return <Problems error={diff.error} />;
  if (!diff.data) return null;
  if (!diff.data.lines)
    return (
      <p>
        One of the two versions has an older form, so they cannot be compared.
      </p>
    );
  // Who speaks is in what the step was given, and only this page knows the name.
  const [was, is] = [before, step].map(({ input }) => {
    const asked = VoiceInput.safeParse(input).data;
    return asked && `Voice: ${nameOf(asked.voice, asked.language)}`;
  });
  const lines = [
    ...(was && is && was !== is
      ? [
          { op: "remove" as const, text: was },
          { op: "add" as const, text: is },
        ]
      : []),
    ...changedLines(diff.data.lines),
  ];
  if (lines.length === 0)
    return (
      <p>
        {JSON.stringify(step.output) === JSON.stringify(before.output)
          ? "Nothing changed."
          : "Nothing you can read changed: only a file or a small detail."}
      </p>
    );
  return (
    <ul className="diff">
      {lines.map((l, i) => {
        if (!l) return <li key={i}>…</li>;
        const [sign, says] = SIGNS[l.op];
        return (
          <li key={i} className={`diff-${l.op}`}>
            {sign && <span aria-hidden="true">{sign} </span>}
            {says && <span className="sr-only">{says}</span>}
            {l.text}
          </li>
        );
      })}
    </ul>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

export function Details({
  video,
  step,
  versions,
  mode,
}: {
  video: VideoDetail;
  step: Step;
  /** Every version of the step, the newest first. */
  versions: Step[];
  mode: { mode: Mode; from: string } | null;
}) {
  const rationale = rationaleOf(step);
  const before = versions.find((v) => v.version === step.version - 1);
  // There the comment is the reason it was rejected.
  const asked =
    step.id === versions[0]?.id && rejectedAt(video, step)
      ? null
      : step.comment;
  return (
    <>
      {rationale && (
        <Section title="Why the agent chose this">
          <p className="rationale">{rationale}</p>
        </Section>
      )}
      {asked && (
        <Section title="You asked for this version">
          <p>{asked}</p>
        </Section>
      )}
      <Section title="Run">
        <Facts
          rows={[
            ["Status", versionStatus(video, step, step === versions[0])],
            ...(mode
              ? [
                  ["Mode", `${MODE_LABELS[mode.mode]} (${mode.from})`] as [
                    string,
                    ReactNode,
                  ],
                ]
              : []),
            ["Started", moment(step.createdAt)],
          ]}
        />
      </Section>
      {before && <Changes step={step} before={before} />}
      <Section title="Versions">
        <ol className="versions">
          {versions.map((v, i) => (
            <li key={v.id}>
              <Link
                to="/videos/$videoId"
                params={{ videoId: video.id }}
                search={
                  i === 0 ? { step: v.kind } : { step: v.kind, v: v.version }
                }
                className={v.id === step.id ? "version on" : "version"}
                aria-current={v.id === step.id ? "true" : undefined}
              >
                <span className="mono">v{v.version}</span>
                <span>
                  {versionStatus(video, v, i === 0)}
                  {v.comment && <small>{v.comment}</small>}
                </span>
                <time dateTime={v.createdAt}>{moment(v.createdAt)}</time>
              </Link>
            </li>
          ))}
        </ol>
      </Section>
      <Section title="More">
        <Link className="btn sm" to="/activity" search={{ video: video.id }}>
          This video&apos;s activity
        </Link>
        <details>
          <summary>What the step was given</summary>
          <pre>{pretty(withoutDrawings(step.input))}</pre>
        </details>
        <details>
          <summary>What it made, as data</summary>
          <pre>{pretty(step.output)}</pre>
        </details>
      </Section>
    </>
  );
}
