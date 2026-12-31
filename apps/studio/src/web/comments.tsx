import {
  commentContext,
  isCommentable,
  STEP_LABELS,
  timecode,
  type CommentUpdate,
  type Step,
  type Storyboard,
  type VideoComment,
  type VideoDetail,
} from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type KeyboardEvent } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { useKeys } from "./keys.js";
import { moment } from "./live.js";
import { usePhone } from "./phone.js";
import { usePlayback, type Playback } from "./playback.js";
import { useRemembered } from "./player.js";
import { useUi } from "./ui.js";

// PRD FR-PL-9: comments at a time of the video, left where it plays.

export const openComments = (video: VideoDetail) =>
  video.comments.filter((c) => !c.resolved);

/** `1 open comment`, `2 open comments` */
export const openCount = (n: number) =>
  `${n} open comment${n === 1 ? "" : "s"}`;

/** The open comments as marks over the timeline; a click jumps there. */
export function CommentMarks({
  comments,
  playback,
}: {
  comments: readonly VideoComment[];
  playback: Playback;
}) {
  const duration = usePlayback(playback, (s) => s.durationMs);
  if (duration <= 0) return null;
  return comments.map((c) => (
    <button
      key={c.id}
      type="button"
      className="comment-mark"
      style={{ left: `${Math.min(1, c.atMs / duration) * 100}%` }}
      aria-label={`Comment at ${timecode(c.atMs)}`}
      title={`${timecode(c.atMs)} ${c.text}`}
      onClick={() => playback.seek(c.atMs)}
    />
  ));
}

function CommentForm({
  label,
  initial = "",
  action,
  pending,
  error,
  onSave,
  onCancel,
}: {
  label: string;
  initial?: string;
  action: string;
  pending: boolean;
  error: Error | null;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const save = () => {
    if (!pending && text.trim()) onSave(text);
  };
  // Here, not `useKeys`: ⌘↵ in this box must not also approve the step.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") onCancel();
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
    else return;
    e.preventDefault();
  };
  return (
    <div className="comment-form" data-sends onKeyDown={onKeyDown}>
      <label className="field prose">
        <span>{label}</span>
        <textarea
          name="timecoded-comment"
          rows={3}
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <Problems error={error} />
      <div className="actions">
        <button type="button" className="btn ghost sm" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary sm"
          disabled={pending || !text.trim()}
          onClick={save}
        >
          {action}
          <kbd>⌘↵</kbd>
        </button>
      </div>
    </div>
  );
}

function NewButton({
  playback,
  onClick,
}: {
  playback: Playback;
  onClick: () => void;
}) {
  const ms = usePlayback(playback, (s) => s.ms);
  return (
    <button type="button" className="btn comment-new" onClick={onClick}>
      <Icon name="message" size={13} />
      Comment at <span className="mono">{timecode(ms)}</span>
      <kbd>C</kbd>
    </button>
  );
}

/** The comments beside the player: a new one at the playhead, and the list. */
export function Comments({
  video,
  step,
  playback,
  storyboard,
}: {
  video: VideoDetail;
  step: Step;
  playback: Playback;
  storyboard: Storyboard | undefined;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { confirm } = useUi();
  const phone = usePhone();
  // Where the new comment goes: the playhead when the owner started it.
  const [at, setAt] = useState<number | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [showResolved, toggleResolved] = useRemembered(
    "comments-resolved",
    false,
  );
  const onSuccess = (updated: VideoDetail) => {
    queryClient.setQueryData(["video", video.id], updated);
    setEditing(null);
  };
  const add = useMutation({
    mutationFn: ({ atMs, text }: { atMs: number; text: string }) =>
      api.addComment(step.id, {
        atMs,
        text,
        context: commentContext(storyboard, atMs),
      }),
    onSuccess: (updated) => {
      onSuccess(updated);
      setAt(null);
    },
  });
  const change = useMutation({
    mutationFn: ({ id, ...update }: CommentUpdate & { id: string }) =>
      api.updateComment(id, update),
    onSuccess,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteComment(id),
    onSuccess,
  });
  const writable = video.status === "in_progress" && isCommentable(step.kind);
  const start = () => {
    if (playback.state.playing) playback.toggle();
    add.reset();
    setAt(Math.round(playback.state.ms));
  };
  useKeys({ c: writable && at === null ? start : undefined });

  const open = openComments(video);
  const resolved = video.comments.length - open.length;
  const edit = (id: string | null) => {
    change.reset();
    setEditing(id);
  };
  const askRemove = async (c: VideoComment) => {
    if (
      await confirm({
        title: "Delete this comment?",
        body: `“${c.text}” at ${timecode(c.atMs)} is gone for good. Resolve it to keep it.`,
        confirm: "Delete it",
        danger: true,
      })
    )
      remove.mutate(c.id);
  };

  return (
    <section className="comments sub" aria-label="Comments">
      <h3>
        Comments <span className="muted">{open.length} open</span>
        {resolved > 0 && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={toggleResolved}
          >
            {showResolved ? "Hide" : "Show"} {resolved} resolved
          </button>
        )}
      </h3>
      {at !== null ? (
        <CommentForm
          label={`Comment at ${timecode(at)}`}
          action="Comment"
          pending={add.isPending}
          error={add.error}
          onSave={(text) => add.mutate({ atMs: at, text })}
          onCancel={() => setAt(null)}
        />
      ) : (
        writable && <NewButton playback={playback} onClick={start} />
      )}
      {editing === null && <Problems error={change.error ?? remove.error} />}
      <ul>
        {(showResolved ? video.comments : open).map((c) => (
          <li key={c.id} className={c.resolved ? "resolved" : undefined}>
            <button
              type="button"
              className="comment-time mono"
              title="Go there"
              onClick={() => playback.seek(c.atMs)}
            >
              {timecode(c.atMs)}
            </button>
            {editing === c.id ? (
              <CommentForm
                label={`Edit the comment at ${timecode(c.atMs)}`}
                initial={c.text}
                action="Save"
                pending={change.isPending}
                error={change.error}
                onSave={(text) => change.mutate({ id: c.id, text })}
                onCancel={() => edit(null)}
              />
            ) : (
              <div>
                <p>{c.text}</p>
                <small>
                  {moment(c.createdAt)}
                  {(c.kind !== step.kind || c.version !== step.version) &&
                    ` · on ${STEP_LABELS[c.kind].toLowerCase()} v${c.version}`}
                </small>
                <div className="actions">
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={change.isPending}
                    onClick={() =>
                      change.mutate({ id: c.id, resolved: !c.resolved })
                    }
                  >
                    {c.resolved ? "Reopen" : "Resolve"}
                  </button>
                  {!c.resolved && (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => edit(c.id)}
                    >
                      Edit
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={remove.isPending}
                    onClick={() => void askRemove(c)}
                  >
                    Delete
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {writable && video.comments.length === 0 && at === null && (
        <p className="muted">
          Pause where something is off and {phone ? "comment there" : "press C"}
          . Open comments go to the agent when you regenerate the script or the
          storyboard, or redo the sounds.
        </p>
      )}
    </section>
  );
}
