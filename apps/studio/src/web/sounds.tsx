import {
  CLOSING_SOUND,
  PreviewOutput,
  SoundMemory,
  timecode,
  type PlacedSound,
  type SoundAbout,
  type SoundChoice,
  type Step,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import type { Playback } from "./playback.js";
import { pickAll, playingSounds, type Picks } from "./sound-picks.js";
import { useUi } from "./ui.js";

// PRD FR-SD-4: the owner swaps, silences or bans each sound of a preview, and
// hears it at once. The page keeps the picks until the preview is approved.

/** Played this long before a sound, so that it is heard in its place. */
const BEFORE_MS = 1_500;

const aboutOf = (choice: SoundChoice): SoundAbout => {
  const { sound, title, collection, source, licence, credit, page } = choice;
  return { sound, title, collection, source, licence, credit, page };
};

/** Bans a recording in every video, or takes that back. */
export function useBan() {
  const api = useApi();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ban: { about: SoundAbout; banned: boolean }) =>
      api.banSound(ban),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["library"] }),
  });
}

/**
 * The sounds of a preview as they play now; null for another step, and for a
 * preview without any.
 */
export function useSounds(
  step: Step,
  { atGate, changeable }: { atGate: boolean; changeable: boolean },
) {
  const api = useApi();
  const { toast } = useUi();
  const output = useMemo(
    () =>
      step.kind === "preview"
        ? PreviewOutput.safeParse(step.output).data
        : undefined,
    [step],
  );
  const made = output?.sounds;
  const [picks, setPicks] = useState<Picks>({});
  const [bannedHere, setBannedHere] = useState<readonly string[]>([]);
  const library = useQuery({
    queryKey: ["library", "sounds"],
    queryFn: () => api.library({ kind: "sfx" }),
    enabled: changeable && !!made?.length,
  });
  const banned = useMemo(
    () =>
      new Set(
        library.data
          ?.filter((i) => SoundMemory.safeParse(i.meta).data?.banned)
          .map((i) => i.key),
      ),
    [library.data],
  );
  const ban = useBan();
  const placed = useMemo(
    () =>
      made &&
      playingSounds(
        made,
        picks,
        // An approved preview stays what the owner approved, but for what they ban on this page.
        atGate
          ? banned
          : new Set(bannedHere.filter((sound) => banned.has(sound))),
      ),
    [made, picks, banned, bannedHere, atGate],
  );
  if (!output || !made?.length || !placed) return null;
  const changed = placed.some((s, i) => s.chosen !== made[i]!.chosen);
  return {
    placed,
    banned,
    changeable,
    error: ban.error ?? library.error,
    pending: ban.isPending,
    /** The preview with the owner's choices; null when they changed nothing. */
    edited: changed ? { ...output, sounds: placed } : null,
    pick: (id: string, chosen: number | null) =>
      setPicks((was) => ({ ...was, [id]: chosen })),
    pickAll: (sounds: readonly PlacedSound[], heard: boolean) =>
      setPicks((was) =>
        pickAll(
          was,
          made.filter((m) => sounds.some((s) => s.id === m.id)),
          heard,
        ),
      ),
    ban: (choice: SoundChoice, to: boolean, then: () => void) =>
      ban.mutate(
        { about: aboutOf(choice), banned: to },
        {
          onSuccess: () => {
            setBannedHere((was) => [...was, choice.sound]);
            toast({
              text: to
                ? "You will never hear this sound again"
                : "This sound may play again",
              detail: choice.title,
            });
            then();
          },
        },
      ),
  };
}
export type Sounds = NonNullable<ReturnType<typeof useSounds>>;

const SILENT = "silent";

function Row({
  sound,
  sounds,
  playback,
}: {
  sound: PlacedSound;
  sounds: Sounds;
  playback: Playback;
}) {
  const { id, hear, atMs, choices, chosen } = sound;
  const closing = id === CLOSING_SOUND;
  const label = closing ? "Sound before the closing words" : hear;
  const playing = chosen === null ? undefined : choices[chosen];
  const listen = () => playback.playFrom(atMs - BEFORE_MS);
  const never = choices.filter((c) => sounds.banned.has(c.sound));
  return (
    <li className={playing ? undefined : "silent"}>
      <button
        type="button"
        className="comment-time mono"
        aria-label={`Listen at ${timecode(atMs)}: ${label}`}
        onClick={listen}
      >
        {timecode(atMs)}
      </button>
      <div>
        <p>{label}</p>
        {closing && (
          <small>Without this sound, there is a short silence.</small>
        )}
        {sounds.changeable ? (
          <>
            <div className="sound-pick">
              <select
                className="input"
                name={`sound-${id}`}
                aria-label={`What plays for: ${label}`}
                value={chosen ?? SILENT}
                onChange={(e) => {
                  const { value } = e.target;
                  sounds.pick(id, value === SILENT ? null : Number(value));
                  listen();
                }}
              >
                {choices.map((c, i) => (
                  <option key={i} value={i} disabled={never.includes(c)}>
                    {c.title}
                  </option>
                ))}
                <option value={SILENT}>Silent</option>
              </select>
              {playing && (
                <button
                  type="button"
                  className="btn ghost sm"
                  aria-label={`Never play again: ${playing.title}`}
                  title="Never play this recording again, in any video"
                  disabled={sounds.pending}
                  onClick={() => sounds.ban(playing, true, listen)}
                >
                  Never again
                </button>
              )}
            </div>
            {never.map((c) => (
              <small key={c.sound} className="sound-banned">
                <s title={c.title}>{c.title}</s>
                <button
                  type="button"
                  className="btn ghost sm"
                  aria-label={`Allow again: ${c.title}`}
                  disabled={sounds.pending}
                  onClick={() => sounds.ban(c, false, listen)}
                >
                  Undo
                </button>
              </small>
            ))}
          </>
        ) : (
          <small>{playing?.title ?? "Silent"}</small>
        )}
      </div>
    </li>
  );
}

/** Every sound of the preview: when, what, and what else could play. */
export function SoundList({
  sounds,
  playback,
}: {
  sounds: Sounds;
  playback: Playback;
}) {
  const by = (kind: PlacedSound["by"]) =>
    sounds.placed.filter((s) => s.by === kind);
  const [moments, small] = [by("moment"), by("movement")];
  const heard = small.some((s) => s.chosen !== null);
  const rows = (all: readonly PlacedSound[]) => (
    <ul className="sounds">
      {all.map((s) => (
        <Row key={s.id} sound={s} sounds={sounds} playback={playback} />
      ))}
    </ul>
  );
  return (
    <section className="sub">
      <h3>
        Sounds <span className="muted">{sounds.placed.length}</span>
      </h3>
      {sounds.changeable && (
        <p className="muted">
          Change one and it plays at once. The next videos learn from what you
          keep.
        </p>
      )}
      <Problems error={sounds.error} />
      {rows(moments)}
      {small.length > 0 && (
        <details className="small-sounds">
          <summary>
            {small.length} small movement{" "}
            {small.length === 1 ? "sound" : "sounds"}
            {!heard && ", silent"}
          </summary>
          {sounds.changeable && (
            <button
              type="button"
              className="btn sm"
              onClick={() => sounds.pickAll(small, !heard)}
            >
              {heard ? "Silence them all" : "Play them again"}
            </button>
          )}
          {rows(small)}
        </details>
      )}
    </section>
  );
}
