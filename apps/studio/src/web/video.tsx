import {
  hasJob,
  isEditable,
  ScriptOutput,
  STEP_KINDS,
  StoryboardOutput,
  VOICE_TARGETS,
  VoiceOutput,
  FinalOutput,
  type GateAction,
  type Mode,
  type Step,
  STEP_LABELS,
  type StepKind,
  type VideoDetail,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { PublishPack } from "./publish-pack.js";
import { QueryState } from "./status.js";
import { PageHead, useUi } from "./ui.js";

const route = getRouteApi("/videos/$videoId");

/** Remotion is loaded only at a preview gate, in its own chunk. */
const Preview = lazy(() =>
  import("./preview.js").then((m) => ({ default: m.Preview })),
);

export { STEP_LABELS };

export const STEP_STATUS_LABELS: Record<Step["status"], string> = {
  pending: "Pending",
  running: "Running",
  waiting_owner: "Waiting for you",
  approved: "Approved",
  failed: "Failed",
  paused_usage_limit: "Paused (usage limit)",
  stale: "Stale",
};

const FAILURE_LABELS: Record<NonNullable<Step["failure"]>["reason"], string> = {
  usage_limit: "every agent reached its usage limit",
  invalid_output: "the output did not meet the rules",
  timeout: "it took too long",
  error: "an error",
  cancelled: "you cancelled it",
};

const VIDEO_STATUS_LABELS: Record<VideoDetail["status"], string> = {
  in_progress: "In progress",
  done: "Done",
  rejected: "Rejected",
};

/** The latest version of each step, in pipeline order. */
function latestSteps(video: VideoDetail): Step[] {
  const latest = new Map<StepKind, Step>();
  for (const s of video.steps) {
    const seen = latest.get(s.kind);
    if (!seen || s.version > seen.version) latest.set(s.kind, s);
  }
  return STEP_KINDS.flatMap((k) => latest.get(k) ?? []);
}

const busy = (s: Step) => s.status === "pending" || s.status === "running";
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

/** FR-PL-8: the agent's reason for its choices, from the step or its output. */
function rationaleOf(s: Step): string | null {
  const fromOutput =
    s.output && typeof s.output === "object" && "rationale" in s.output
      ? (s.output as { rationale: unknown }).rationale
      : null;
  return typeof fromOutput === "string" ? fromOutput : s.rationale;
}

/** FR-UI-2: what is happening, and what the owner does next. */
function whatNow(video: VideoDetail, steps: Step[]): string {
  if (video.status === "done")
    return "Finished: its files and texts are below, ready to publish.";
  if (video.status === "rejected")
    return "You rejected this video: nothing more runs for it.";
  const at = (...statuses: Step["status"][]) => {
    const step = steps.find((s) => statuses.includes(s.status));
    return step && STEP_LABELS[step.kind].toLowerCase();
  };
  const failed = at("failed");
  if (failed) return `The ${failed} failed: read why below, then retry it.`;
  const waiting = at("waiting_owner");
  if (waiting) return `It is your turn: check the ${waiting} below and decide.`;
  const paused = at("paused_usage_limit");
  if (paused)
    return `The ${paused} is paused: every agent reached its usage limit. It resumes by itself.`;
  const running = at("running", "pending");
  if (running)
    return `The ${running} is being made. This page updates by itself.`;
  return "Nothing is running right now.";
}

export function VideoPage() {
  const api = useApi();
  const { videoId } = route.useParams();
  const video = useQuery({
    queryKey: ["video", videoId],
    queryFn: () => api.video(videoId),
    // Follow a running job until it reaches its gate.
    refetchInterval: (q) =>
      q.state.data && latestSteps(q.state.data).some(busy) ? 5_000 : false,
  });
  const v = video.data;
  const steps = v ? latestSteps(v) : [];
  const open = v?.status === "in_progress";
  const atGate = steps.find((s) => s.status === "waiting_owner");
  const [revising, setRevising] = useState<string | null>(null);
  // Once its new version exists, the revised step is no longer the latest.
  const revised = open
    ? steps.find((s) => s.id === revising && s.status === "approved")
    : undefined;
  const failed = steps.find((s) => s.status === "failed");
  const pack = steps.find(
    (s) => s.kind === "publish_pack" && s.status === "approved",
  );

  return (
    <section>
      <PageHead title={v?.title ?? "Video"}>{v && whatNow(v, steps)}</PageHead>
      <QueryState
        pending={video.isPending}
        error={video.error}
        retry={video.refetch}
      />
      {v && (
        <>
          <p>
            <span className={`status status-${v.status}`}>
              {VIDEO_STATUS_LABELS[v.status]}
            </span>
          </p>
          <table>
            <thead>
              <tr>
                <th scope="col">Step</th>
                <th scope="col">Version</th>
                <th scope="col">Status</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {steps.map((s) => (
                <tr key={s.id}>
                  <td>{STEP_LABELS[s.kind]}</td>
                  <td>v{s.version}</td>
                  <td>
                    <span className={`status status-${s.status}`}>
                      {STEP_STATUS_LABELS[s.status]}
                    </span>
                  </td>
                  <td>
                    {open && s.status === "approved" && hasJob(s.kind) && (
                      <button
                        type="button"
                        className="btn"
                        aria-label={`Revise the ${STEP_LABELS[s.kind].toLowerCase()}`}
                        onClick={() => setRevising(s.id)}
                      >
                        Revise
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {revised ? (
            <Gate
              key={revised.id}
              video={v}
              step={revised}
              onClose={() => setRevising(null)}
            />
          ) : (
            open && atGate && <Gate key={atGate.id} video={v} step={atGate} />
          )}
          {open && failed && <Failed key={failed.id} video={v} step={failed} />}
          {v.status === "done" && pack && <PublishPack video={v} step={pack} />}
          {v.status === "rejected" && atGate?.comment && (
            <p>Rejected: {atGate.comment}</p>
          )}
        </>
      )}
    </section>
  );
}

/** A script output, when the step is a script with a valid one. */
function scriptOf(s: Step): ScriptOutput | null {
  if (s.kind !== "script") return null;
  const parsed = ScriptOutput.safeParse(s.output);
  return parsed.success ? parsed.data : null;
}

/** FR-SC-1: the owner's pick of a hook, saved as an edit that also opens the script with it. */
function withHook(script: ScriptOutput, hook: number): ScriptOutput {
  return {
    ...script,
    chosenHook: hook,
    sections: script.sections.map((s, i) =>
      i === 0 && s.kind === "hook"
        ? { ...s, text: script.hooks[hook]!.text }
        : s,
    ),
  };
}

/**
 * PRD FR-PL-3, FR-PL-7, FR-PL-8: inputs, output, diff and rationale, then
 * approve, edit, regenerate or reject. With `onClose`, the step is already
 * approved and the owner revises it (FR-PL-6): an edit or a regeneration
 * makes a new version, and its approval makes every later step stale.
 */
function Gate({
  video,
  step,
  onClose,
}: {
  video: VideoDetail;
  step: Step;
  onClose?: () => void;
}) {
  const revising = onClose !== undefined;
  const api = useApi();
  const queryClient = useQueryClient();
  const { confirm } = useUi();
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState(() => pretty(step.output));
  const [comment, setComment] = useState("");
  const [reason, setReason] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const script = scriptOf(step);
  const requests =
    step.kind === "storyboard"
      ? StoryboardOutput.safeParse(step.output).data?.sceneRequests
      : undefined;
  const [hook, setHook] = useState(script?.chosenHook ?? 0);
  const act = useMutation({
    mutationFn: (action: GateAction) => api.gate(step.id, action),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["video", video.id], updated);
      await queryClient.invalidateQueries({ queryKey: ["videos"] });
    },
  });
  const mode = useMutation({
    mutationFn: (m: Mode | null) => api.setStepMode(step.id, m),
    onSuccess: (updated) =>
      queryClient.setQueryData(["video", video.id], updated),
  });
  const diff = useQuery({
    queryKey: ["diff", step.id],
    queryFn: () => api.stepDiff(step.id),
    enabled: step.version > 1,
  });
  const rationale = rationaleOf(step);

  const askToReject = async () => {
    const yes = await confirm({
      title: "Reject this video?",
      body: "It stops here for good. Its steps stay readable, and you can start a new video on the same topic.",
      confirm: "Yes, reject it",
      danger: true,
    });
    if (yes) act.mutate({ action: "reject", reason: reason.trim() || null });
  };
  const saveEdit = () => {
    let output: unknown;
    try {
      output = JSON.parse(edited);
    } catch {
      act.reset();
      setEditError("The edit is not valid JSON.");
      return;
    }
    setEditError(null);
    act.mutate({ action: "edit", output });
  };

  return (
    <section aria-labelledby="gate" className="gate">
      <h2 id="gate">
        {STEP_LABELS[step.kind]} v{step.version}:{" "}
        {revising ? "revise" : "your review"}
      </h2>
      {revising && (
        <p>
          Edit or regenerate this approved step. Its new approved version makes
          every later step stale, and they run again from it.
        </p>
      )}
      {step.comment && (
        <p>
          <strong>Your comment for this version:</strong> {step.comment}
        </p>
      )}
      {rationale && (
        <p>
          <strong>Rationale:</strong> {rationale}
        </p>
      )}
      <details>
        <summary>Inputs</summary>
        <pre>{pretty(step.input)}</pre>
      </details>
      {script && !editing && (
        <fieldset>
          <legend>Hook</legend>
          {script.hooks.map((h, i) => (
            <label key={i} className="inline">
              <input
                type="radio"
                name="hook"
                value={i}
                checked={hook === i}
                onChange={() => setHook(i)}
              />
              <span>
                {h.text} <span className="muted">({h.why})</span>
                {i === script.chosenHook && (
                  <span className="muted"> · recommended</span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {requests && requests.length > 0 && (
        <>
          <h3>Scene requests</h3>
          <p className="muted">
            No library scene fitted these moments; the closest one is used. Each
            request can become a scene task (FR-SB-2).
          </p>
          <ul>
            {requests.map((r, i) => (
              <li key={i}>
                Section {r.section + 1}: {r.description}{" "}
                <span className="muted">(closest: {r.closestScene})</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {step.kind === "voice" && !editing && <Take step={step} />}
      {step.kind === "final" && !editing && <FinalVideo step={step} />}
      {step.kind === "publish_pack" && (
        <PublishPack video={video} step={step} />
      )}
      {step.kind === "preview" && (
        <Suspense fallback={<p className="muted">Loading the player…</p>}>
          <Preview video={video} step={step} />
        </Suspense>
      )}
      <h3>Output</h3>
      {editing ? (
        <label className="field">
          <span>Edited output (JSON)</span>
          <textarea
            name="output"
            rows={16}
            value={edited}
            onChange={(e) => setEdited(e.target.value)}
          />
        </label>
      ) : (
        <pre>{pretty(step.output)}</pre>
      )}
      {diff.data && diff.data.previousVersion && (
        <>
          <h3>Changes since v{diff.data.previousVersion}</h3>
          <pre className="diff">
            {diff.data.lines.map((l, i) => (
              <span key={i} className={`diff-${l.op}`}>
                {l.op === "add" ? "+ " : l.op === "remove" ? "- " : "  "}
                {l.text}
                {"\n"}
              </span>
            ))}
          </pre>
        </>
      )}
      {editError && (
        <div role="alert" className="error">
          <p>{editError}</p>
        </div>
      )}
      <Problems error={act.error} />
      <div className="actions">
        {editing ? (
          <>
            <button
              type="button"
              className="btn"
              onClick={saveEdit}
              disabled={act.isPending}
            >
              Save edit
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
          </>
        ) : (
          <>
            {!revising && (
              <button
                type="button"
                className="btn primary"
                onClick={() =>
                  act.mutate(
                    script && hook !== script.chosenHook
                      ? { action: "edit", output: withHook(script, hook) }
                      : { action: "approve" },
                  )
                }
                disabled={act.isPending}
              >
                Approve
              </button>
            )}
            {revising && script && hook !== script.chosenHook && (
              <button
                type="button"
                className="btn"
                onClick={() =>
                  act.mutate({ action: "edit", output: withHook(script, hook) })
                }
                disabled={act.isPending}
              >
                Use this hook
              </button>
            )}
            {hasJob(step.kind) && isEditable(step.kind) && (
              <button
                type="button"
                className="btn"
                onClick={() => setEditing(true)}
              >
                Edit
              </button>
            )}
            {revising && (
              <button type="button" className="btn" onClick={onClose}>
                Close
              </button>
            )}
          </>
        )}
      </div>
      {hasJob(step.kind) && (
        <fieldset>
          <legend>Regenerate</legend>
          <label className="field">
            <span>Comment for the agent</span>
            <textarea
              name="comment"
              rows={2}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn"
            onClick={() => act.mutate({ action: "regenerate", comment })}
            disabled={act.isPending}
          >
            Regenerate
          </button>
        </fieldset>
      )}
      <label className="field">
        <span>Mode of this step&apos;s next versions</span>
        <select
          name="mode"
          value={step.modeOverride ?? ""}
          disabled={mode.isPending}
          onChange={(e) =>
            mode.mutate(e.target.value === "" ? null : (e.target.value as Mode))
          }
        >
          <option value="">The channel&apos;s default</option>
          <option value="manual">Manual: stop at the gate</option>
          <option value="auto">Auto: approve with no gate</option>
        </select>
      </label>
      <Problems error={mode.error} />
      {!revising && (
        <fieldset>
          <legend>Reject</legend>
          <label className="field">
            <span>Reason (optional)</span>
            <input
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="btn danger"
            onClick={() => void askToReject()}
            disabled={act.isPending}
          >
            Reject video
          </button>
        </fieldset>
      )}
    </section>
  );
}

/** TRD §6: a step that used up its retries waits for the owner to retry it. */
/** The voice take at its gate: the audio, its measurements (FR-VO-2) and the timed words (FR-VO-5). */
function Take({ step }: { step: Step }) {
  const api = useApi();
  const take = VoiceOutput.safeParse(step.output).data;
  const url = useQuery({
    queryKey: ["asset-url", take?.audioAssetId],
    queryFn: () => api.assetUrl(take!.audioAssetId),
    enabled: take !== undefined,
    staleTime: 5 * 60_000,
  });
  if (!take) return null;
  const { integratedLufs, lufsTolerance, maxGapMs } = VOICE_TARGETS;
  return (
    <>
      <h3>Take</h3>
      {url.data && (
        <audio controls preload="none" src={url.data} aria-label="Voice take" />
      )}
      <Problems error={url.error} />
      <p className="muted">
        {(take.durationMs / 1000).toFixed(1)} s · {take.integratedLufs} LUFS
        (target {integratedLufs} ±{lufsTolerance}) · longest gap{" "}
        {take.longestGapMs} ms (at most {maxGapMs}) · {take.words.length}{" "}
        {take.words.length === 1 ? "word" : "words"} timed
      </p>
    </>
  );
}

/** The final MP4 at its gate (FR-RD-2), with what TRD §8 measured. */
function FinalVideo({ step }: { step: Step }) {
  const api = useApi();
  const final = FinalOutput.safeParse(step.output).data;
  const url = useQuery({
    queryKey: ["asset-url", final?.videoAssetId],
    queryFn: () => api.assetUrl(final!.videoAssetId),
    enabled: final !== undefined,
    staleTime: 5 * 60_000,
  });
  if (!final) return null;
  return (
    <>
      <h3>Final video</h3>
      {url.data && (
        <video
          className="player"
          controls
          preload="metadata"
          src={url.data}
          aria-label="Final video"
        />
      )}
      <Problems error={url.error} />
      <p className="muted">
        {(final.durationMs / 1000).toFixed(1)} s · 1080×1920 H.264 ·{" "}
        {final.integratedLufs} LUFS · true peak {final.truePeakDb} dBTP
      </p>
    </>
  );
}

function Failed({ video, step }: { video: VideoDetail; step: Step }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const retry = useMutation({
    mutationFn: () => api.retryStep(step.id),
    onSuccess: async (updated) => {
      queryClient.setQueryData(["video", video.id], updated);
      await queryClient.invalidateQueries({ queryKey: ["videos"] });
    },
  });
  return (
    <section aria-labelledby="failed">
      <h2 id="failed">
        {STEP_LABELS[step.kind]} v{step.version} failed
      </h2>
      <p>
        The job failed after its automatic retries
        {step.failure && <>: {FAILURE_LABELS[step.failure.reason]}</>}.
      </p>
      {step.failure && <pre>{step.failure.detail}</pre>}
      <Problems error={retry.error} />
      <button
        type="button"
        className="btn"
        onClick={() => retry.mutate()}
        disabled={retry.isPending}
      >
        Retry
      </button>
    </section>
  );
}
