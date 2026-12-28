import {
  sameVoice,
  speakingOf,
  TEST_TEXT_MAX_LENGTH,
  type VoiceConfig,
  type VoiceTake,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { Icon } from "./icons.js";
import { JobLine, useJobs } from "./jobs.js";
import { whyFailed } from "./labels.js";
import { moment } from "./live.js";
import { player, usePlaying } from "./take-player.js";
import { useUi } from "./ui.js";
import {
  AS_MADE,
  configOf,
  settingsLine,
  speakerLine,
  type Draft,
  type since,
  type Tone,
} from "./voice-draft.js";

// The Voice Lab's takes: a sentence, spoken with the settings of the moment,
// and the takes one under the other to compare them.

/** A take is made in seconds: a job page's pace would feel stuck. */
const TAKE_REFRESH_MS = 1_000;
export const isActive = (take: VoiceTake) =>
  take.status === "queued" || take.status === "running";
export const takeKey = (id: string) => `take-${id}`;

/** Every take that still exists, the newest first. */
export function useTakes() {
  const api = useApi();
  return useQuery({
    queryKey: ["voice-takes"],
    queryFn: api.voiceTakes,
    refetchInterval: (q) =>
      q.state.data?.some(isActive) ? TAKE_REFRESH_MS : false,
  });
}

/** Plays a stored sound, or says why it does not. */
export function usePlay() {
  const api = useApi();
  const { toast } = useUi();
  return (key: string, assetId: string, tone: Tone = AS_MADE) =>
    void player.toggle(key, () => api.assetUrl(assetId), {
      tone,
      onError: (error) =>
        toast({
          kind: "error",
          text: "This sound does not play",
          detail: error.message,
        }),
    });
}

export function PlayButton({
  sound,
  label,
  busy = false,
  onClick,
}: {
  /** The player's key for the sound. */
  sound: string;
  label: string;
  busy?: boolean;
  onClick: () => void;
}) {
  const on = usePlaying((s) => s.key === sound);
  const loading = usePlaying((s) => s.key === sound && s.loading);
  return (
    <button
      type="button"
      className={`listen${on ? " on" : ""}`}
      aria-label={on ? `Stop ${label}` : `Play ${label}`}
      aria-busy={busy || loading}
      onClick={onClick}
    >
      {busy || loading ? (
        <span className="spinner" />
      ) : (
        <Icon name={on ? "pause" : "play"} size={13} />
      )}
    </button>
  );
}

/** How far the sound is, while it plays. */
export function Progress({ sound }: { sound: string }) {
  const at = usePlaying((s) => (s.key === sound ? s.progress : null));
  return (
    <span className={at === null ? "played" : "played on"} aria-hidden="true">
      <i style={{ width: `${(at ?? 0) * 100}%` }} />
    </span>
  );
}

const waitFor = (draft: Draft) =>
  speakingOf(configOf(draft), draft.language) === "library"
    ? "about 10 seconds"
    : "about half a minute";

export function TryLine({
  draft,
  line,
  onLine,
  ready,
  disabled,
  onMake,
}: {
  draft: Draft;
  line: string;
  onLine: (line: string) => void;
  ready: boolean;
  disabled: boolean;
  onMake: () => void;
}) {
  return (
    <>
      <h3 className="lab-step">
        <i>2</i>Try a sentence
      </h3>
      <div className="try-line">
        <textarea
          className="input"
          name="testLine"
          aria-label="The sentence to try"
          lang={draft.language}
          rows={2}
          maxLength={TEST_TEXT_MAX_LENGTH}
          value={line}
          onChange={(e) => onLine(e.target.value)}
        />
        <button
          type="button"
          className="btn primary"
          disabled={disabled}
          onClick={onMake}
        >
          Make a take<kbd>⌘↵</kbd>
        </button>
      </div>
      <p className="hint">
        {ready
          ? `A take needs ${waitFor(draft)}, a little more the first time. Takes are kept for 14 days.`
          : "First choose at least one sample of your voice above."}
      </p>
    </>
  );
}

const STARS = "voice-stars";
/** The owner's favourite takes; they last as long as the takes do. */
function useStars(): [string[], (id: string) => void] {
  const [stars, setStars] = useState<string[]>(
    () => JSON.parse(localStorage.getItem(STARS) ?? "[]") as string[],
  );
  return [
    stars,
    (id) => {
      const next = stars.includes(id)
        ? stars.filter((x) => x !== id)
        : [...stars, id].slice(-200);
      localStorage.setItem(STARS, JSON.stringify(next));
      setStars(next);
    },
  ];
}

export function TakeList({
  takes,
  line,
  config,
  distance,
  onUse,
}: {
  /** The newest first. */
  takes: VoiceTake[];
  line: string;
  config: VoiceConfig;
  /** Between the newest finished take and the voice as it is set. */
  distance: ReturnType<typeof since> | undefined;
  onUse: (take: VoiceTake) => void;
}) {
  const [stars, toggleStar] = useStars();
  const newest = takes.find((t) => t.status === "done");
  return (
    <>
      <h3 className="lab-step">
        <i>3</i>Compare your takes
        {takes.length > 0 && <span className="mono">{takes.length}</span>}
      </h3>
      {takes.length === 0 && (
        <p className="hint">
          Each take appears here with its settings, so you can hear them one
          after the other and go back to the one you liked.
        </p>
      )}
      {distance && (
        <p className="hint" role="status">
          {distance.same
            ? "The newest take is the voice exactly as it is set now."
            : distance.tone
              ? "The newest take plays with your new tone and speed. Make a take to hear the exact result."
              : "You changed the voice since the newest take. Make a take to hear it."}
        </p>
      )}
      <ul className="takes">
        {takes.map((t, i) => (
          <Take
            key={t.id}
            take={t}
            name={`Take ${takes.length - i}`}
            otherText={t.text !== line.trim()}
            tone={t === newest ? (distance?.tone ?? AS_MADE) : AS_MADE}
            used={sameVoice(t.voice, config, t.language)}
            starred={stars.includes(t.id)}
            onStar={() => toggleStar(t.id)}
            onUse={() => onUse(t)}
          />
        ))}
      </ul>
    </>
  );
}

function Take({
  take,
  name,
  otherText,
  tone,
  used,
  starred,
  onStar,
  onUse,
}: {
  take: VoiceTake;
  name: string;
  otherText: boolean;
  tone: Tone;
  used: boolean;
  starred: boolean;
  onStar: () => void;
  onUse: () => void;
}) {
  const play = usePlay();
  const [job] = useJobs((j) => j.takeId === take.id);
  const key = takeKey(take.id);
  const { output } = take;
  return (
    <li className="take" aria-label={name}>
      {output ? (
        <PlayButton
          sound={key}
          label={name}
          onClick={() => play(key, output.audioAssetId, tone)}
        />
      ) : isActive(take) ? (
        <span className="spinner" />
      ) : (
        <Icon name="alert" />
      )}
      <div className="take-text">
        <b>{name}</b>
        <small>{speakerLine(take.voice, take.language)}</small>
        <small>{settingsLine(take.voice, take.language)}</small>
        {otherText && <small lang={take.language}>“{take.text}”</small>}
        {output && <Progress sound={key} />}
        {isActive(take) &&
          (job ? <JobLine job={job} /> : <small>Waiting for the worker</small>)}
        {take.status === "failed" && (
          <small className="error">
            {take.failure?.detail.startsWith("Aiden on Modal ") ? (
              take.failure.detail
            ) : (
              <>
                It did not work
                {take.failure &&
                  `: ${whyFailed(take.failure.reason, take.failure.cause)}`}
                .
              </>
            )}
          </small>
        )}
      </div>
      {output && (
        <small className="mono">
          {(output.durationMs / 1000).toFixed(1)} s
          <br />
          <time dateTime={take.createdAt}>{moment(take.createdAt)}</time>
        </small>
      )}
      {output && (
        <button
          type="button"
          className={`btn ghost sm icon-only star${starred ? " on" : ""}`}
          aria-label={`${name} is a favourite`}
          aria-pressed={starred}
          title="Favourite"
          onClick={onStar}
        >
          <Icon name="star" size={14} />
        </button>
      )}
      {!isActive(take) && <DeleteTake take={take} name={name} />}
      <button
        type="button"
        className="btn sm"
        disabled={used}
        aria-label={`Use the settings of ${name}`}
        onClick={onUse}
      >
        {used ? "In use" : "Use these settings"}
      </button>
    </li>
  );
}

function DeleteTake({ take, name }: { take: VoiceTake; name: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const remove = useMutation({
    mutationFn: () => api.deleteVoiceTake(take.id),
    onMutate: () => {
      if (player.state.key === takeKey(take.id)) player.stop();
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["voice-takes"] }),
    onError: (error) =>
      toast({
        kind: "error",
        text: "The take was not deleted",
        detail: error.message,
      }),
  });
  return (
    <button
      type="button"
      className="btn ghost sm icon-only"
      aria-label={`Delete ${name}`}
      title="Delete"
      disabled={remove.isPending}
      onClick={() => remove.mutate()}
    >
      <Icon name="trash" size={13} />
    </button>
  );
}
