import {
  canVary,
  libraryVoice,
  sameSpeaker,
  VoiceInput,
  type Channel,
  type Language,
  type Step,
  type VideoDetail,
  type VideoVoiceChoice,
  type VoiceConfig,
} from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { useLinuxVoices } from "./live.js";
import { Problems } from "./channel-form.js";
import { VoiceFields } from "./channel-parts.js";
import { Icon } from "./icons.js";
import { Modal, useUi } from "./ui.js";
import { useVoices } from "./voices.js";

// PRD FR-VO-11: who speaks a video. It has the channel's voice until the
// owner picks another one, for this video only.

const voiceName = (voice: VoiceConfig) =>
  voice.source === "clone"
    ? "A cloned voice"
    : `${libraryVoice(voice.voice)?.name ?? voice.voice} (AI voice)`;

/** What a voice is called: the name it was saved under, if it was. */
export function useVoiceName(): (
  voice: VoiceConfig,
  language: Language,
) => string {
  const voices = useVoices().data ?? [];
  return (voice, language) => {
    for (const { name, language: speaks, versions } of voices) {
      const saved = versions.find((v) =>
        sameSpeaker(v.config, voice, language),
      );
      if (saved && speaks === language) return `${name} v${saved.version}`;
    }
    return voiceName(voice);
  };
}

/** The voice a take was made with, or is being made with. */
const spokenBy = (step: Step | undefined): VoiceConfig | undefined =>
  VoiceInput.safeParse(step?.input).data?.voice;

const takeOf = (video: VideoDetail): Step | undefined =>
  video.steps
    .filter((s) => s.kind === "voice")
    .reduce<Step | undefined>(
      (a, b) => (a && a.version > b.version ? a : b),
      undefined,
    );

/** Who speaks in the video, and who would if its voice were made now. */
export function voicesOf(video: VideoDetail, channel: Channel) {
  const now = video.voice?.config ?? channel.voice;
  const take = spokenBy(takeOf(video)) ?? now;
  return { now, take, changed: !sameSpeaker(take, now, channel.language) };
}

interface About {
  video: VideoDetail;
  channel: Channel;
}

/** In the column of the steps: the voice of the video, and another one. */
export function VoiceRow({
  video,
  channel,
  onChange,
}: About & {
  /** Without it, the voice cannot change any more. */
  onChange: (() => void) | undefined;
}) {
  const nameOf = useVoiceName();
  const { now, take, changed } = voicesOf(video, channel);
  return (
    <div>
      <dt>Voice</dt>
      <dd>
        {nameOf(take, channel.language)}
        {changed && onChange && (
          <small>Next take: {nameOf(now, channel.language)}</small>
        )}
        {onChange && (
          <button type="button" className="text-button" onClick={onChange}>
            Change the voice
          </button>
        )}
      </dd>
    </div>
  );
}

/** On the voice step: the take is not in the voice the video has now. */
export function VoiceChanged({
  video,
  channel,
  onChange,
}: About & { onChange: () => void }) {
  const nameOf = useVoiceName();
  const { now, take, changed } = voicesOf(video, channel);
  if (!changed) return null;
  const name = nameOf(now, channel.language);
  return (
    <p className="note">
      <Icon name="mic" size={14} />
      <span>
        This take was spoken by {nameOf(take, channel.language)}.{" "}
        {video.voice
          ? `This video's voice is now ${name}.`
          : `The channel's voice is now ${name}.`}{" "}
        <button type="button" className="text-button" onClick={onChange}>
          Speak it again
        </button>
      </span>
    </p>
  );
}

/** Before the voice step: who will speak. */
export function VoiceToCome({
  video,
  channel,
  onChange,
}: About & { onChange: () => void }) {
  const nameOf = useVoiceName();
  const { now } = voicesOf(video, channel);
  return (
    <p className="note">
      <Icon name="mic" size={14} />
      <span>
        It will be spoken by {nameOf(now, channel.language)},{" "}
        {video.voice ? "your choice for this video" : "the channel's voice"}.{" "}
        <button type="button" className="text-button" onClick={onChange}>
          Change the voice
        </button>
      </span>
    </p>
  );
}

/** What the dialog's button does, from where the voice step is. */
type Next = "save" | "restart" | "again" | "retry";
const BUTTONS: Record<Next, string> = {
  save: "Use this voice",
  restart: "Stop and speak it again",
  again: "Speak it again",
  retry: "Speak it again",
};

function nextOf(step: Step | undefined, same: boolean): Next {
  switch (step?.status) {
    case "pending":
    case "running":
      return same ? "save" : "restart";
    case "waiting_owner":
    case "approved":
      return "again";
    case "failed":
      return "retry";
    default:
      return "save";
  }
}

function consequence(
  next: Next,
  step: Step | undefined,
  same: boolean,
  varies: boolean,
): string {
  if (next === "save")
    return step
      ? "The next take speaks with it."
      : "It speaks when the video gets to its voice.";
  if (next === "restart")
    return "The take that is being made is dropped, and starts again with this voice.";
  const stays =
    step?.status === "approved"
      ? "The script and the storyboard stay. Once you approve the new take, the later steps that use it run again."
      : "The script and the storyboard stay.";
  if (!same || next === "retry") return stays;
  return varies
    ? `The same voice says it in another way. ${stays}`
    : "This voice says the same text the same way each time. Choose another one to hear a difference.";
}

/** Nothing picked among the saved and the AI voices. */
const NOBODY: VoiceConfig = { source: "library", engine: "kokoro", voice: "" };

/** Who speaks this video: the channel's voice, a saved one or an AI voice; and the take is made again. */
export function VoiceChoice({
  video,
  channel,
  onClose,
  onSpeaking,
}: About & {
  onClose: () => void;
  /** A new take is on its way. */
  onSpeaking: () => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const nameOf = useVoiceName();
  const { language } = channel;
  // Null: the channel's voice.
  const [pick, setPick] = useState(video.voice);
  const step = takeOf(video);
  const voice = pick?.config ?? channel.voice;
  const linux = useLinuxVoices();
  const spoken = spokenBy(step);
  const same = spoken !== undefined && sameSpeaker(spoken, voice, language);
  const next = nextOf(step, same);

  const use = useMutation({
    mutationFn: async () => {
      const updated = await api.setVoice(video.id, choiceOf(pick));
      if (next === "again")
        return api.gate(step!.id, { action: "regenerate", comment: "" });
      if (next === "retry") return api.retryStep(step!.id);
      return updated;
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(["video", video.id], updated);
      const name = nameOf(voice, language);
      toast({
        text:
          next === "save"
            ? `This video speaks with ${name}`
            : `${name} speaks it again`,
      });
      onClose();
      if (next !== "save") onSpeaking();
    },
    // The choice may be saved, with the take still to be made.
    onSettled: () =>
      Promise.all(
        [["video", video.id], ["videos"], ["status"], ["events"]].map(
          (queryKey) => queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });

  return (
    <Modal className="voice-choice" labelledBy="voice-choice" onClose={onClose}>
      <div className="modal-body">
        <h2 id="voice-choice">Who speaks this video?</h2>
        <p>For this video only: the channel keeps its voice.</p>
        <div className="choices">
          <button
            type="button"
            data-autofocus
            disabled={linux && channel.voice.source === "clone"}
            aria-pressed={pick === null}
            onClick={() => setPick(null)}
          >
            <b>The channel&apos;s voice</b>
            <small>
              {linux && channel.voice.source === "clone"
                ? "Cloned voices speak on the Mac only."
                : nameOf(channel.voice, language)}
            </small>
          </button>
        </div>
        <VoiceFields
          draft={{
            language,
            voice: pick?.config ?? NOBODY,
            voiceVersionId: pick?.versionId ?? null,
          }}
          set={({ voice, voiceVersionId }) =>
            setPick({ config: voice, versionId: voiceVersionId })
          }
        />
      </div>
      <div className="modal-foot">
        <div className="gate-note">
          {use.error ? (
            <Problems error={use.error} />
          ) : (
            <p>{consequence(next, step, same, canVary(voice, language))}</p>
          )}
        </div>
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={use.isPending || (linux && voice.source === "clone")}
          onClick={() => use.mutate()}
        >
          {BUTTONS[next]}
        </button>
      </div>
    </Modal>
  );
}

/** An own voice is a saved version, or an AI voice as it is. */
function choiceOf(pick: VideoDetail["voice"]): VideoVoiceChoice | null {
  if (!pick) return null;
  const { config, versionId } = pick;
  if (versionId) return { versionId };
  return { libraryVoice: config.source === "library" ? config.voice : "" };
}
