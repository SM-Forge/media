import {
  DEFAULT_VOICE_SETTINGS,
  LIBRARY_VOICES,
  libraryVoice,
  sameVoice,
  type LibraryVoice,
  type SampleQuality,
  type VoiceSample,
  type VoiceTake,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useApi } from "./api.js";
import { Icon } from "./icons.js";
import { duration, moment, useNow, useLinuxVoices } from "./live.js";
import {
  checkSample,
  record,
  RECORDING_MAX_MS,
  type Recording,
} from "./recording.js";
import { QueryState } from "./status.js";
import { player } from "./take-player.js";
import { Segmented, useUi } from "./ui.js";
import {
  configOf,
  inLanguage,
  previewText,
  TO_READ,
  type Draft,
} from "./voice-draft.js";
import { isActive, PlayButton, Progress, usePlay } from "./voice-takes.js";

// Step 1 of the Voice Lab: an AI voice, or the owner's from samples.

type Change = (part: Partial<Draft>) => void;

export function WhoSpeaks({
  draft,
  change,
  takes,
  languageFixed,
}: {
  draft: Draft;
  change: Change;
  takes: VoiceTake[];
  /** A saved voice keeps its language: its channels count on it. */
  languageFixed: boolean;
}) {
  const linux = useLinuxVoices();
  return (
    <>
      <h3 className="lab-step">
        <i>1</i>Who speaks
        <span className="actions">
          {!languageFixed && (
            <Segmented
              label="Language"
              value={draft.language}
              options={[
                ["en", "English"],
                ["fr", "French"],
              ]}
              onChange={(language) => change(inLanguage(draft, language))}
            />
          )}
          {linux ? (
            <small>Cloned voices speak on the Mac only.</small>
          ) : (
            <Segmented
              label="Who speaks"
              value={draft.source}
              options={[
                ["library", "AI voice"],
                ["clone", "My voice"],
              ]}
              onChange={(source) => change({ source })}
            />
          )}
        </span>
      </h3>
      {draft.source === "library" ? (
        <LibraryPicker draft={draft} change={change} takes={takes} />
      ) : linux ? (
        <button type="button" onClick={() => change({ source: "library" })}>
          Choose an AI voice
        </button>
      ) : (
        <>
          <Samples draft={draft} change={change} />
          {draft.language === "en" && (
            <Delivery draft={draft} change={change} />
          )}
        </>
      )}
    </>
  );
}

/** The ones to hear first: two of each kind. */
const FEATURED = [
  "aiden",
  "af_heart",
  "af_bella",
  "am_michael",
  "am_fenrir",
  "bf_emma",
  "bm_george",
  "ff_siwis",
];
const KIND = ({ gender, accent, engine }: LibraryVoice) =>
  `${gender === "woman" ? "Woman" : "Man"} · ${accent}${engine === "qwen3" ? " · acts each line" : ""}`;

export function LibraryPicker({
  draft,
  change,
  takes,
}: {
  draft: Draft;
  change: Change;
  takes: VoiceTake[];
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const play = usePlay();
  const [all, setAll] = useState(false);
  /** The preview the owner waits for. */
  const [wanted, setWanted] = useState<string | null>(null);
  const voices = LIBRARY_VOICES.filter((v) => v.language === draft.language);
  const chosen = all
    ? voices
    : voices.filter((v) => FEATURED.includes(v.id) || v.id === draft.voice);
  // The voice that acts comes first; the others keep their order.
  const shown = [...chosen].sort(
    (a, b) => Number(b.engine === "qwen3") - Number(a.engine === "qwen3"),
  );

  const plain = (id: string) =>
    configOf({ ...draft, source: "library", voice: id, settings: {} });
  const previewOf = (id: string) =>
    takes.find(
      (t) =>
        t.voiceId === null &&
        t.status !== "failed" &&
        t.text === previewText(id) &&
        sameVoice(t.voice, plain(id), t.language),
    );
  const failed = (detail: string) =>
    toast({ kind: "error", text: "This voice cannot be heard now", detail });
  const ask = useMutation({
    mutationFn: (id: string) =>
      api.createVoiceTake({
        language: draft.language,
        text: previewText(id),
        voice: plain(id),
        voiceId: null,
      }),
    onSuccess: async (take) => {
      setWanted(take.id);
      await queryClient.invalidateQueries({ queryKey: ["voice-takes"] });
    },
    onError: (error) => failed(error.message),
  });

  const awaited = takes.find((t) => t.id === wanted);
  const listen = (id: string, take: VoiceTake) =>
    play(`ai-${id}`, take.output!.audioAssetId);
  useEffect(() => {
    if (!awaited || isActive(awaited)) return;
    setWanted(null);
    if (awaited.status === "failed")
      failed(
        awaited.failure?.detail.startsWith("Aiden on Modal ")
          ? awaited.failure.detail
          : "The worker could not make it.",
      );
    // The owner may be listening to something else by now.
    else if (player.state.key === null && awaited.voice.source === "library")
      listen(awaited.voice.voice, awaited);
  });

  return (
    <>
      <ul className="voice-cards">
        {shown.map((v) => {
          const preview = previewOf(v.id);
          const sound = `ai-${v.id}`;
          return (
            <li key={v.id} className={v.id === draft.voice ? "on" : undefined}>
              <PlayButton
                sound={sound}
                label={v.name}
                busy={
                  (preview !== undefined && isActive(preview)) ||
                  (ask.isPending && ask.variables === v.id)
                }
                onClick={() => {
                  if (preview?.output) return listen(v.id, preview);
                  player.wake();
                  if (preview) setWanted(preview.id);
                  else if (!ask.isPending) ask.mutate(v.id);
                }}
              />
              <button
                type="button"
                aria-pressed={v.id === draft.voice}
                onClick={() => change({ voice: v.id })}
              >
                <b>{v.name}</b>
                <small>{KIND(v)}</small>
                <Progress sound={sound} />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="hint">
        {draft.language === "fr" ? (
          "The free engine has one French voice."
        ) : (
          <>
            The first time, a voice needs a few seconds before you hear it;
            Aiden, who acts, needs about half a minute.{" "}
            <button
              type="button"
              className="text-button"
              onClick={() => setAll(!all)}
            >
              {all ? "Show fewer" : `Show all ${voices.length} English voices`}
            </button>
          </>
        )}
      </p>
    </>
  );
}

const QUALITY: Record<SampleQuality, string> = {
  clean: "Clean",
  quiet: "Too quiet: go closer to the microphone",
  clipped: "Distorted: too loud, go further away",
  noisy: "Noisy: find a quieter room",
};

function Samples({ draft, change }: { draft: Draft; change: Change }) {
  const api = useApi();
  const samples = useQuery({
    queryKey: ["voice-samples"],
    queryFn: api.voiceSamples,
  });
  const chosen = draft.samples;
  return (
    <div className="card samples">
      {samples.data ? (
        <ul className="rows">
          {samples.data.map((s) => (
            <Sample
              key={s.id}
              sample={s}
              chosen={chosen.includes(s.id)}
              onChoose={(yes) =>
                change({
                  samples: yes
                    ? [...chosen, s.id]
                    : chosen.filter((id) => id !== s.id),
                })
              }
            />
          ))}
        </ul>
      ) : (
        <QueryState
          pending={samples.isPending}
          error={samples.error}
          retry={samples.refetch}
        />
      )}
      <AddSample
        draft={draft}
        onAdded={(s) => change({ samples: [...chosen, s.id] })}
      />
    </div>
  );
}

function Sample({
  sample,
  chosen,
  onChoose,
}: {
  sample: VoiceSample;
  chosen: boolean;
  onChoose: (yes: boolean) => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { confirm, toast } = useUi();
  const play = usePlay();
  const { id, durationMs, quality, usedBy } = sample;
  const name = sample.name ?? `Sample of ${moment(sample.createdAt)}`;
  const sound = `sample-${id}`;
  const remove = useMutation({
    mutationFn: () => api.deleteVoiceSample(id),
    onSuccess: async () => {
      if (player.state.key === sound) player.stop();
      if (chosen) onChoose(false);
      await queryClient.invalidateQueries({ queryKey: ["voice-samples"] });
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The sample was not removed",
        detail: error.message,
      }),
  });
  const askToRemove = async () => {
    const yes = await confirm({
      title: `Remove ${name}?`,
      body: "The recording is deleted from your private storage for good.",
      confirm: "Remove the sample",
      danger: true,
    });
    if (yes) remove.mutate();
  };
  return (
    <li className="row">
      <PlayButton sound={sound} label={name} onClick={() => play(sound, id)} />
      <span className="row-text">
        <b title={name}>{name}</b>
        <small className={quality && quality !== "clean" ? "warn" : undefined}>
          {[
            durationMs && duration(durationMs),
            quality && QUALITY[quality],
            usedBy.length > 0 && `Used by ${usedBy.join(", ")}`,
          ]
            .filter(Boolean)
            .join(" · ") || "Added before the Voice Lab"}
        </small>
        <Progress sound={sound} />
      </span>
      <button
        type="button"
        className={chosen ? "btn sm" : "btn ghost sm"}
        aria-pressed={chosen}
        aria-label={`Use ${name} as reference`}
        onClick={() => onChoose(!chosen)}
      >
        {chosen && <Icon name="check" size={12} />}
        {chosen ? "Reference" : "Use as reference"}
      </button>
      <button
        type="button"
        className="btn ghost sm icon-only"
        aria-label={`Remove ${name}`}
        title={usedBy.length > 0 ? "A voice needs it" : "Remove"}
        disabled={usedBy.length > 0 || remove.isPending}
        onClick={() => void askToRemove()}
      >
        <Icon name="trash" size={13} />
      </button>
    </li>
  );
}

function AddSample({
  draft,
  onAdded,
}: {
  draft: Draft;
  onAdded: (sample: VoiceSample) => void;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [recording, setRecording] = useState<Recording | null>(null);
  const add = useMutation({
    mutationFn: async (from: { name: string; sound: () => Promise<Blob> }) => {
      const sound = await from.sound();
      const about = await checkSample(sound);
      const assetId = await api.uploadAsset("voice_sample", sound);
      return api.addVoiceSample({
        assetId,
        name: from.name.trim().slice(0, 80) || "Sample",
        ...about,
      });
    },
    onSuccess: async (sample) => {
      onAdded(sample);
      await queryClient.invalidateQueries({ queryKey: ["voice-samples"] });
    },
  });
  const start = useMutation({
    mutationFn: record,
    onMutate: () => {
      player.stop();
      add.reset();
    },
    onSuccess: setRecording,
  });
  const finish = (from: Recording) => {
    setRecording(null);
    const at = new Date().toISOString();
    add.mutate({ name: `Recording, ${moment(at)}`, sound: from.stop });
  };
  // Leaving the page turns the microphone off.
  useEffect(() => () => recording?.cancel(), [recording]);

  if (recording)
    return (
      <RecordingNow
        text={TO_READ[draft.language]}
        language={draft.language}
        onStop={() => finish(recording)}
        onCancel={() => {
          recording.cancel();
          setRecording(null);
        }}
      />
    );
  const problem = start.error ?? add.error;
  return (
    <div className="sample-new">
      <div className="row-text">
        <b>Add a sample</b>
        <small>
          {add.isPending
            ? "Checking and saving it…"
            : "30 seconds in a quiet room is enough to start"}
        </small>
        {problem && (
          <small role="alert" className="error">
            {problem.message}
          </small>
        )}
      </div>
      <input
        ref={file}
        type="file"
        name="sample"
        accept="audio/*"
        aria-label="A recording of your voice"
        hidden
        onChange={(e) => {
          const [picked] = e.target.files ?? [];
          if (picked) {
            start.reset();
            add.mutate({
              name: picked.name.replace(/\.[^.]+$/, ""),
              sound: () => Promise.resolve(picked),
            });
          }
          // The same file can be picked again after a problem.
          e.target.value = "";
        }}
      />
      <button
        type="button"
        className="btn sm"
        disabled={add.isPending}
        onClick={() => file.current?.click()}
      >
        <Icon name="upload" size={12} />
        Upload
      </button>
      <button
        type="button"
        className="btn sm"
        disabled={add.isPending || start.isPending}
        onClick={() => start.mutate()}
      >
        <Icon name="mic" size={12} />
        Record
      </button>
    </div>
  );
}

function RecordingNow({
  text,
  language,
  onStop,
  onCancel,
}: {
  text: string;
  language: Draft["language"];
  onStop: () => void;
  onCancel: () => void;
}) {
  const [since] = useState(() => Date.now());
  const elapsed = useNow() - since;
  const latestStop = useRef(onStop);
  useEffect(() => {
    latestStop.current = onStop;
  });
  useEffect(() => {
    const timer = setTimeout(() => latestStop.current(), RECORDING_MAX_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="sample-new recording">
      <div className="row-text">
        <b>
          <span className="rec-dot" />
          Recording, {duration(elapsed)}. Read this aloud, as you speak in a
          video
        </b>
        <p lang={language}>{text}</p>
      </div>
      <button type="button" className="btn ghost sm" onClick={onCancel}>
        Cancel
      </button>
      <button type="button" className="btn sm primary" onClick={onStop}>
        <Icon name="stop" size={11} />
        Stop and keep
      </button>
    </div>
  );
}

function Delivery({ draft, change }: { draft: Draft; change: Change }) {
  const { settings } = draft;
  const base = settings.baseVoice ?? DEFAULT_VOICE_SETTINGS.baseVoice;
  const english = LIBRARY_VOICES.filter(
    (v) => v.language === "en" && v.engine === "kokoro",
  );
  return (
    <>
      <div className="choices" role="group" aria-label="Your accent">
        <button
          type="button"
          aria-pressed={draft.delivery === "native"}
          onClick={() => change({ delivery: "native" })}
        >
          <b>Native accent</b>
          <small>
            Sounds like you, with the accent of {libraryVoice(base)?.name}
          </small>
        </button>
        <button
          type="button"
          aria-pressed={draft.delivery === "clone"}
          onClick={() => change({ delivery: "clone" })}
        >
          <b>My own accent</b>
          <small>
            You, as you speak English. You can also set how expressive it is
          </small>
        </button>
      </div>
      {draft.delivery === "native" && (
        <label className="inline">
          The accent comes from
          <select
            className="input"
            name="baseVoice"
            value={base}
            onChange={(e) =>
              change({ settings: { ...settings, baseVoice: e.target.value } })
            }
          >
            {english.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} ({KIND(v)})
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );
}
