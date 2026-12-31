import {
  sameVoice,
  type Channel,
  type ChannelSummary,
  type Language,
  type Voice,
  type VoiceConfig,
  type VoiceVersion,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getRouteApi,
  Link,
  Navigate,
  useBlocker,
  useNavigate,
} from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { useKeys } from "./keys.js";
import { moment, useLinuxVoices } from "./live.js";
import { Rail } from "./phone-rail.js";
import { Sheet } from "./sheet.js";
import { PanelButton, PanelOver, useSidePanels } from "./side-panels.js";
import { LoadingPage } from "./skeleton.js";
import { QueryState } from "./status.js";
import { player, usePlaying } from "./take-player.js";
import { EmptyState, Modal, PageHead, usePageHead, useUi } from "./ui.js";
import {
  AS_MADE,
  configOf,
  draftOf,
  FIRST_LINE,
  newDraft,
  settingsLine,
  since,
  speakerLine,
  withVoice,
  type Draft,
} from "./voice-draft.js";
import { Pronunciation, VoiceSliders } from "./voice-settings.js";
import { WhoSpeaks } from "./voice-speaker.js";
import { takeKey, TakeList, TryLine, useTakes } from "./voice-takes.js";

// The Voice Lab (PRD FR-VO-6 to FR-VO-8): who speaks, a sentence to try and
// the takes to compare in the middle, the settings on the right, and the
// saved voices on the left.

const newRoute = getRouteApi("/voices/new");
const voiceRoute = getRouteApi("/voices/$voiceId");

export function useVoices() {
  const api = useApi();
  return useQuery({ queryKey: ["voices"], queryFn: api.voices });
}

/** The channels whose voice was never saved here. */
function useOwnVoices(): ChannelSummary[] {
  const api = useApi();
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  return (channels.data ?? []).filter((c) => c.voiceVersionId === null);
}

export function VoicesPage() {
  const voices = useVoices();
  const own = useOwnVoices();
  const linux = useLinuxVoices();
  const first = voices.data?.[0];
  if (first)
    return (
      <Navigate to="/voices/$voiceId" params={{ voiceId: first.id }} replace />
    );
  if (voices.isPending) return <LoadingPage title="Voices" shape="voice" />;
  return (
    <section>
      <PageHead title="Voices">
        A voice is a speaker plus its settings. Tune one here, save it, then use
        it on any channel.
      </PageHead>
      {voices.data ? (
        <EmptyState
          icon="mic"
          title="No saved voice yet"
          action={
            <>
              <Link className="btn primary" to="/voices/new">
                Pick an AI voice
              </Link>
              {!linux && (
                <Link
                  className="btn"
                  to="/voices/new"
                  search={{ from: "clone" }}
                >
                  Clone your voice
                </Link>
              )}
            </>
          }
        >
          An AI voice needs no recording.{" "}
          {linux
            ? "Cloned voices speak on the Mac only."
            : "Your own needs 30 seconds of you, reading aloud in a quiet room."}
          {own.length > 0 && (
            <>
              {" "}
              Or start from the voice of{" "}
              {own.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && ", "}
                  <Link to="/voices/new" search={{ channel: c.id }}>
                    {c.name}
                  </Link>
                </span>
              ))}
              .
            </>
          )}
        </EmptyState>
      ) : (
        <QueryState
          pending={voices.isPending}
          error={voices.error}
          retry={voices.refetch}
        />
      )}
    </section>
  );
}

export function VoicePage() {
  const { voiceId } = voiceRoute.useParams();
  const voices = useVoices();
  const voice = voices.data?.find((v) => v.id === voiceId);
  if (voice)
    return (
      <Lab
        key={voice.id}
        voice={voice}
        start={draftOf(voice.versions[0]!.config, voice.language)}
      />
    );
  if (voices.isPending) return <LoadingPage title="Voice" shape="voice" />;
  return (
    <section>
      <PageHead title="Voice" />
      {voices.data ? (
        <EmptyState
          icon="mic"
          title="This voice does not exist"
          action={
            <Link className="btn" to="/voices">
              Your voices
            </Link>
          }
        >
          It was deleted, or the address is wrong.
        </EmptyState>
      ) : (
        <QueryState
          pending={voices.isPending}
          error={voices.error}
          retry={voices.refetch}
        />
      )}
    </section>
  );
}

export function NewVoicePage() {
  const { from = "library", channel: channelId } = newRoute.useSearch();
  const api = useApi();
  const channel = useQuery({
    queryKey: ["channel", channelId],
    queryFn: () => api.channel(channelId!),
    enabled: channelId !== undefined,
  });
  if (channelId === undefined)
    return <Lab key={from} start={newDraft(from, "en")} />;
  if (channel.data)
    return (
      <Lab
        key={channelId}
        channel={channel.data}
        start={draftOf(channel.data.voice, channel.data.language)}
      />
    );
  if (channel.isPending) return <LoadingPage title="New voice" shape="voice" />;
  return (
    <section>
      <PageHead title="New voice" />
      <QueryState
        pending={channel.isPending}
        error={channel.error}
        retry={channel.refetch}
      />
    </section>
  );
}

const KEPT_LINE = (language: Language) => `voice-line-${language}`;
/** The sentence to try, kept for the next visit; one per language. */
function useLine(language: Language): [string, (line: string) => void] {
  const [lines, setLines] = useState<Partial<Record<Language, string>>>({});
  const line =
    lines[language] ??
    localStorage.getItem(KEPT_LINE(language)) ??
    FIRST_LINE[language];
  return [
    line,
    (next) => {
      localStorage.setItem(KEPT_LINE(language), next);
      setLines((all) => ({ ...all, [language]: next }));
    },
  ];
}

const newName = (channel: Channel | undefined, draft: Draft) => {
  if (channel) return `The voice of ${channel.name}`;
  if (draft.source === "clone")
    return draft.language === "fr" ? "My voice, French" : "My voice, English";
  return speakerLine(configOf(draft), draft.language).replace(
    "AI voice · ",
    "",
  );
};

function Lab({
  voice,
  channel,
  start,
}: {
  /** Undefined: a voice that has no name yet. */
  voice?: Voice;
  /** The channel whose voice it starts from. */
  channel?: Channel;
  start: Draft;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { toast, confirm } = useUi();
  const [draft, setDraft] = useState(start);
  const [opened, setOpened] = useState(voice?.versions[0]);
  /** The takes made before the voice has a name. */
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const [dialog, setDialog] = useState<"save" | "rename" | "use" | null>(null);
  /** How to say a word, typed and not added yet. */
  const [word, setWord] = useState({ word: "", say: "" });
  const panels = useSidePanels(
    { left: "voices-list", right: "voices-settings" },
    voice?.id ?? "new",
  );
  const ask = (which: "save" | "rename" | "use") => {
    panels.close();
    setDialog(which);
  };
  const [line, setLine] = useLine(draft.language);
  const allTakes = useTakes().data ?? [];
  const title = voice?.name ?? "New voice";
  usePageHead(title);

  const { language } = draft;
  const config = configOf(draft);
  const linux = useLinuxVoices();
  const ready =
    config.source === "library" || (!linux && config.sampleAssetIds.length > 0);
  const current = voice?.versions.find((v) =>
    sameVoice(v.config, config, language),
  );
  const dirty = voice
    ? !current
    : unsaved.length > 0 ||
      language !== start.language ||
      !sameVoice(configOf(start), config, language);
  const takes = allTakes.filter((t) =>
    voice ? t.voiceId === voice.id : unsaved.includes(t.id),
  );
  const change = (part: Partial<Draft>) =>
    setDraft((was) => ({ ...was, ...part }));

  // The newest take follows the tone and the speed as they are set.
  const newest = takes.find((t) => t.status === "done");
  const distance = newest && since(newest, config);
  const playing = usePlaying((s) => s.key);
  const tone = distance?.tone ?? AS_MADE;
  useEffect(() => {
    if (newest && playing === takeKey(newest.id)) player.setTone(tone);
  });
  useEffect(() => player.stop, []);

  useBlocker({
    shouldBlockFn: async () =>
      !(await confirm({
        title: "Leave without saving?",
        body: voice
          ? `Your changes to ${voice.name} are lost. Its saved versions stay.`
          : "This voice has no name yet: its settings are lost.",
        confirm: "Leave",
        danger: true,
      })),
    enableBeforeUnload: dirty,
    disabled: !dirty,
  });

  const make = useMutation({
    mutationFn: (from: Draft) =>
      api.createVoiceTake({
        language: from.language,
        text: line,
        voice: configOf(from),
        voiceId: voice?.id ?? null,
      }),
    onSuccess: async (take) => {
      if (!voice) setUnsaved((ids) => [...ids, take.id]);
      await Promise.all(
        ["voice-takes", "status"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The take did not start",
        detail: error.message,
      }),
  });
  const canMake = ready && line.trim() !== "" && !make.isPending;
  const makeTake = () => {
    if (canMake) make.mutate(draft);
  };

  const keep = (saved: Voice) =>
    queryClient.setQueryData<Voice[]>(["voices"], (all = []) =>
      [...all.filter((v) => v.id !== saved.id), saved].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    );
  const save = useMutation({
    mutationFn: (name: string) =>
      voice
        ? api.addVoiceVersion(voice.id, config)
        : api.createVoice({
            name,
            language,
            voice: config,
            takeIds: unsaved.slice(-100),
          }),
    onSuccess: async (saved) => {
      keep(saved);
      setDialog(null);
      const [version] = saved.versions;
      const users = saved.channels.map((c) => c.name).join(", ");
      toast({
        text: `${saved.name} v${version!.version} is saved`,
        detail: users
          ? `${users} keeps the version it has until you change it`
          : "Use it on a channel when you are ready",
      });
      if (voice) setOpened(version);
      else {
        await queryClient.invalidateQueries({ queryKey: ["voice-takes"] });
        await navigate({
          to: "/voices/$voiceId",
          params: { voiceId: saved.id },
          ignoreBlocker: true,
        });
      }
    },
    onError: (error) => {
      if (voice)
        toast({
          kind: "error",
          text: "The voice was not saved",
          detail: error.message,
        });
    },
  });
  const startSaving = () => {
    if (!ready || save.isPending || (voice && !dirty)) return;
    if (voice) save.mutate(voice.name);
    else {
      save.reset();
      ask("save");
    }
  };
  const rename = useMutation({
    mutationFn: (name: string) => api.renameVoice(voice!.id, name),
    onSuccess: (saved) => {
      keep(saved);
      setDialog(null);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteVoice(voice!.id),
    onSuccess: async () => {
      queryClient.setQueryData<Voice[]>(["voices"], (all = []) =>
        all.filter((v) => v.id !== voice!.id),
      );
      toast({ text: `${voice!.name} is deleted` });
      await navigate({ to: "/voices", ignoreBlocker: true });
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The voice was not deleted",
        detail: error.message,
      }),
  });
  const askToDelete = async () => {
    const yes = await confirm({
      title: `Delete ${voice!.name}?`,
      body: "Its versions and settings are deleted for good. Your samples stay.",
      confirm: "Delete the voice",
      danger: true,
    });
    if (yes) remove.mutate();
  };
  useKeys({ "mod+enter": makeTake, "mod+s": startSaving });

  const version = current ?? opened;
  const rail = <VoiceRail voice={voice} onOpen={panels.close} />;
  const sliders = (
    <VoiceSliders
      draft={draft}
      change={change}
      canMake={canMake}
      onAnother={() => {
        const next = {
          ...draft,
          settings: {
            ...draft.settings,
            seed: ((draft.settings.seed ?? 0) + 1) % 10_000,
          },
        };
        setDraft(next);
        make.mutate(next);
      }}
    />
  );
  const rest = (
    <>
      <Pronunciation
        draft={draft}
        change={change}
        typed={word}
        onTyped={setWord}
      />
      {voice && (
        <>
          <section>
            <h3>Versions</h3>
            <Versions
              voice={voice}
              current={current}
              onOpen={(v) => {
                panels.close();
                setOpened(v);
                setDraft(withVoice(draft, v.config));
              }}
            />
            <p className="hint">
              A version never changes. Finished videos keep the voice they had.
            </p>
          </section>
          <section>
            <h3>This voice</h3>
            <div className="actions">
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  rename.reset();
                  ask("rename");
                }}
              >
                <Icon name="pencil" size={12} />
                Rename
              </button>
              {voice.channels.length === 0 && (
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={remove.isPending}
                  onClick={() => void askToDelete()}
                >
                  <Icon name="trash" size={12} />
                  Delete the voice
                </button>
              )}
            </div>
            {voice.channels.length > 0 && (
              <p className="hint">
                To delete it, first give{" "}
                {voice.channels.map((c) => c.name).join(", ")} another voice.
              </p>
            )}
          </section>
        </>
      )}
    </>
  );
  return (
    <div className={panels.folds ? "review lab panels-over" : "review lab"}>
      {!panels.folds && rail}
      <section className="stage" aria-labelledby="stage-title">
        <header className="stage-head">
          {panels.folds && (
            <>
              <h1 className="sr-only">Voices</h1>
              <PanelButton
                panels={panels}
                side="left"
                name="Your voices"
                hint="Show or hide your voices"
              />
            </>
          )}
          <div className="lab-title">
            <h2
              id="stage-title"
              className={panels.folds ? "two-lines" : undefined}
              title={title}
            >
              {title}
            </h2>
            <small title={speakerLine(config, language)}>
              {speakerLine(config, language)}
              {version && ` · v${version.version}`}
              {voice && dirty && " · unsaved changes"}
            </small>
          </div>
          {panels.folds && (
            <PanelButton
              panels={panels}
              side="right"
              name="More settings"
              hint="Pronunciation, and what a saved voice has"
            />
          )}
          <div className="actions">
            <Link className="btn ghost sm" to="/voices/blind-test">
              Blind test
            </Link>
            {voice && dirty && (
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  setDraft(withVoice(draft, (opened ?? version!).config))
                }
              >
                Discard
              </button>
            )}
            {current ? (
              <button
                type="button"
                className="btn sm primary"
                disabled={!ready}
                onClick={() => ask("use")}
              >
                <Icon name="broadcast" size={13} />
                Use on a channel
              </button>
            ) : (
              <button
                type="button"
                className="btn sm primary"
                disabled={!ready || save.isPending}
                onClick={startSaving}
              >
                <Icon name="check" size={13} />
                {voice
                  ? `Save as v${voice.versions[0]!.version + 1}`
                  : "Save this voice"}
              </button>
            )}
          </div>
        </header>
        <div className="stage-rest">
          <div className="stage-body">
            <WhoSpeaks
              draft={draft}
              change={change}
              takes={allTakes}
              languageFixed={voice !== undefined}
            />
            <TryLine
              draft={draft}
              line={line}
              onLine={setLine}
              ready={ready}
              disabled={!canMake}
              onMake={makeTake}
            />
            {panels.folds && <div className="lab-sliders">{sliders}</div>}
            <TakeList
              takes={takes}
              line={line}
              config={config}
              distance={distance}
              onUse={(take) => setDraft(withVoice(draft, take.voice))}
            />
          </div>
          <PanelOver
            panels={panels}
            left={{ name: "Your voices", content: rail }}
            right={{
              name: "More settings",
              content: <div className="details">{rest}</div>,
            }}
          />
        </div>
      </section>
      {!panels.folds && (
        <aside className="details" aria-label="Settings">
          {sliders}
          {rest}
        </aside>
      )}
      {dialog === "save" && (
        <NameDialog
          title="Save this voice"
          initial={newName(channel, draft)}
          submit="Save"
          pending={save.isPending}
          error={save.error}
          onSubmit={(name) => save.mutate(name)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "rename" && (
        <NameDialog
          title={`Rename ${title}`}
          initial={title}
          submit="Rename"
          pending={rename.isPending}
          error={rename.error}
          onSubmit={(name) => rename.mutate(name)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === "use" && voice && current && (
        <UseDialog
          voice={voice}
          version={current}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function VoiceRail({
  voice,
  onOpen,
}: {
  voice: Voice | undefined;
  onOpen: () => void;
}) {
  const voices = useVoices().data ?? [];
  const own = useOwnVoices();
  const linux = useLinuxVoices();
  return (
    <Rail
      label="Your voices"
      title="Your voices"
      about="A voice is a speaker plus its settings. Tune one here, save it, then use it on any channel."
    >
      <ul className="voice-list">
        {voices.map((v) => (
          <li key={v.id}>
            <Link
              onClick={onOpen}
              to="/voices/$voiceId"
              params={{ voiceId: v.id }}
              className={`voice-link${v.id === voice?.id ? " on" : ""}`}
            >
              <VoiceIcon source={v.versions[0]!.config.source} />
              <span>
                <b className="two-lines" title={v.name}>
                  {v.name}
                </b>
                <small>
                  {v.language.toUpperCase()} · v{v.versions[0]!.version} ·{" "}
                  {v.channels.map((c) => c.name).join(", ") || "not used yet"}
                </small>
              </span>
            </Link>
          </li>
        ))}
        <li>
          <Link
            onClick={onOpen}
            to="/voices/new"
            search={{}}
            className="voice-link new"
          >
            <VoiceIcon />
            <span>
              <b>New from an AI voice</b>
              <small>No recording needed</small>
            </span>
          </Link>
        </li>
        {!linux && (
          <li>
            <Link
              onClick={onOpen}
              to="/voices/new"
              search={{ from: "clone" }}
              className="voice-link new"
            >
              <VoiceIcon />
              <span>
                <b>New from my voice</b>
                <small>Record or upload samples</small>
              </span>
            </Link>
          </li>
        )}
      </ul>
      {own.length > 0 && (
        <>
          <h2 className="rail-label">On a channel, not saved here</h2>
          <ul className="voice-list">
            {own.map((c) => (
              <li key={c.id}>
                <Link
                  onClick={onOpen}
                  to="/voices/new"
                  search={{ channel: c.id }}
                  className="voice-link new"
                >
                  <VoiceIcon />
                  <span>
                    <b className="two-lines" title={c.name}>
                      The voice of {c.name}
                    </b>
                    <small>{c.language.toUpperCase()} · tune it, save it</small>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="rail-note">
        Your samples stay in your private storage. They never go to Git or to a
        paid service.
      </p>
    </Rail>
  );
}

const VoiceIcon = ({ source }: { source?: VoiceConfig["source"] }) => (
  <span className={`voice-icon ${source ?? ""}`}>
    <Icon
      name={source ? (source === "clone" ? "mic" : "volume") : "plus"}
      size={13}
    />
  </span>
);

function Versions({
  voice,
  current,
  onOpen,
}: {
  voice: Voice;
  current: VoiceVersion | undefined;
  onOpen: (version: VoiceVersion) => void;
}) {
  return (
    <ol className="versions">
      {voice.versions.map((v) => {
        const users = voice.channels.filter((c) => c.version === v.version);
        return (
          <li key={v.id}>
            <button
              type="button"
              className={v.id === current?.id ? "version on" : "version"}
              aria-current={v.id === current?.id || undefined}
              aria-label={`Open version ${v.version}`}
              onClick={() => onOpen(v)}
            >
              <span className="mono">v{v.version}</span>
              <span>
                {users.map((c) => c.name).join(", ") || "Not on a channel"}
                <small className="muted">
                  {settingsLine(v.config, voice.language)}
                </small>
              </span>
              <time dateTime={v.createdAt}>{moment(v.createdAt)}</time>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function NameDialog({
  title,
  initial,
  submit,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  title: string;
  initial: string;
  submit: string;
  pending: boolean;
  error: Error | null;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  return (
    <Sheet
      title={title}
      className="narrow"
      light={false}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form={id}
            className="btn primary"
            disabled={pending || name.trim() === ""}
          >
            {submit}
          </button>
        </>
      }
    >
      <form
        id={id}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(name.trim());
        }}
      >
        <label className="field">
          <span>Name</span>
          <input
            name="voiceName"
            data-autofocus
            required
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <Problems error={error} />
      </form>
    </Sheet>
  );
}

/** Gives a version to a channel of its language (FR-VO-8). */
export function UseDialog({
  voice,
  version,
  onClose,
}: {
  voice: Voice;
  version: VoiceVersion;
  onClose: () => void;
}) {
  const id = useId();
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  const unavailable = useLinuxVoices() && version.config.source === "clone";
  const fitting = channels.data?.filter((c) => c.language === voice.language);
  const assign = useMutation({
    mutationFn: (c: ChannelSummary) => api.assignVoice(c.id, version.id),
    onSuccess: async (_, c) => {
      toast({
        text: `${c.name} now speaks with ${voice.name} v${version.version}`,
        detail: "From the next voice it makes",
      });
      await Promise.all(
        [["voices"], ["channels"], ["channel", c.id], ["events"]].map(
          (queryKey) => queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
  return (
    <Modal labelledBy={id} light onClose={onClose}>
      <div className="card-head">
        <h2 id={id}>
          Use {voice.name} v{version.version} on
        </h2>
        <div className="actions">
          <button
            type="button"
            className="btn ghost sm icon-only"
            aria-label="Close"
            onClick={onClose}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      </div>
      {fitting ? (
        <ul className="rows">
          {fitting.map((c) => {
            const used = voice.channels.find((x) => x.id === c.id)?.version;
            return (
              <li key={c.id} className="row">
                <span className="row-text">
                  <b title={c.name}>{c.name}</b>
                  {used !== undefined && used !== version.version && (
                    <small>It has v{used} now</small>
                  )}
                </span>
                {used === version.version ? (
                  <span className="chip">
                    <Icon name="check" size={11} />
                    In use
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={`Use it on ${c.name}`}
                    disabled={unavailable || assign.isPending}
                    onClick={() => assign.mutate(c)}
                  >
                    Use here
                  </button>
                )}
              </li>
            );
          })}
          {fitting.length === 0 && (
            <li className="row">
              No channel speaks {voice.language === "fr" ? "French" : "English"}{" "}
              yet.
            </li>
          )}
        </ul>
      ) : (
        <QueryState
          pending={channels.isPending}
          error={channels.error}
          retry={channels.refetch}
        />
      )}
      <div className="modal-note">
        <Problems error={assign.error} />
        <p>
          The channel uses it from the next voice it makes. Finished videos keep
          theirs.
        </p>
      </div>
    </Modal>
  );
}
