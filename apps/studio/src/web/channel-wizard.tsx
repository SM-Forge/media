import { AccountsPanel } from "./accounts.js";
import {
  type Channel,
  STYLE_LIMITS,
  type ReferenceCreate,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, useApi } from "./api.js";
import { useLinuxVoices } from "./live.js";
import {
  keywordOf,
  problemsOf,
  slugOf,
  tabOfPath,
  toSave,
  type ChannelDraft,
  type Tab,
} from "./channel-draft.js";
import {
  avatarFromSeed,
  NEW_CHANNEL,
  newSeed,
  Problems,
} from "./channel-form.js";
import {
  AvatarSwitch,
  BasicsFields,
  AccentPreview,
  BrandPreview,
  BriefField,
  PaletteFields,
  SourcesFields,
  VoiceFields,
  type PartProps,
} from "./channel-parts.js";
import { ChannelCards } from "./channels.js";
import { Icon } from "./icons.js";
import { Enough, ReferenceDrop, useReferenceUpload } from "./references.js";
import { useShell } from "./shell.js";
import { Modal, usePageHead, useUi } from "./ui.js";

// PRD FR-CH-4: a new channel, one question at a time.

const STEPS: { title: string; tabs: Tab[] }[] = [
  { title: "Basics", tabs: ["basics"] },
  { title: "References", tabs: [] },
  { title: "Brand kit", tabs: ["brand"] },
  { title: "Voice and avatar", tabs: ["voice", "avatar"] },
  { title: "Sources", tabs: ["sources"] },
];
const START: ChannelDraft = {
  ...NEW_CHANNEL,
  voiceVersionId: null,
  topicSources: [
    { type: "hacker_news" },
    { type: "github_trending", language: null },
  ],
};

export function NewChannelPage() {
  return (
    <>
      <ChannelCards archived={false} />
      <Wizard />
    </>
  );
}

function Wizard() {
  const linux = useLinuxVoices();
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { confirm, toast } = useUi();
  const { newVideo } = useShell();
  usePageHead("New channel");
  const [typed, setTyped] = useState<Partial<ChannelDraft>>({});
  const [connect, setConnect] = useState(false);
  const [created, ready] = useState<Channel>();
  const [step, setStep] = useState(0);
  /** Problems show once the owner tried to go on. */
  const [tried, setTried] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  /** Uploaded already; the channel gets them when it is created. */
  const [references, setReferences] = useState<ReferenceCreate[]>([]);
  const upload = useReferenceUpload(references.length, (r) =>
    setReferences((was) => [...was, r]),
  );
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });

  // The name gives the slug and the keyword until they are typed.
  const { name = "" } = typed;
  const draft: ChannelDraft = {
    ...START,
    slug: slugOf(name),
    ctaKeyword: keywordOf(name),
    ...typed,
  };
  // Drawn in the colours of the moment.
  if (draft.avatar)
    draft.avatar = avatarFromSeed(draft.avatar.seed, draft.brandKit.palette);

  const problems = problemsOf(draft);
  const taken = channels.data?.find((c) => c.slug === draft.slug);
  if (taken) problems.set("slug", `${taken.name} already uses it`);
  const { tabs } = STEPS[step]!;
  const here = [...problems.keys()].some((p) => tabs.includes(tabOfPath(p)));
  const last = step === STEPS.length - 1;

  const go = (to: number) => {
    setStep(to);
    setTried(false);
  };
  // The next step starts at its top, for the keyboard and the reader too.
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    body.current?.focus();
  }, [step]);

  const finish = (channel: Channel) =>
    navigate({
      to: "/channels/$channelId",
      params: { channelId: channel.id },
      search: references.length > 0 ? { tab: "references" } : {},
      ignoreBlocker: true,
    });
  const create = useMutation({
    mutationFn: async () => {
      const channel = await api.createChannel(toSave(draft));
      // The channel is there now: a problem with its references is told, and
      // solved in their tab.
      try {
        for (const r of references) await api.addReference(channel.id, r);
        if (references.length >= STYLE_LIMITS.references[0])
          await api.writeStyle(channel.id);
        return { channel };
      } catch (error) {
        return { channel, problem: (error as Error).message };
      }
    },
    onSuccess: async ({ channel, problem }) => {
      queryClient.setQueryData(["channel", channel.id], channel);
      if (!connect)
        toast({
          text: `${channel.name} is ready`,
          detail:
            references.length >= STYLE_LIMITS.references[0] && !problem
              ? "Its STYLE.md is being written from your references"
              : "Its settings are here; its rules go in STYLE.md",
          action: { label: "New video", run: () => newVideo(channel.id) },
        });
      if (problem)
        toast({
          kind: "error",
          text: "Its STYLE.md did not start",
          detail: problem,
        });
      if (connect) ready(channel);
      else await finish(channel);
      await queryClient.invalidateQueries({ queryKey: ["channels"] });
    },
    onError: (error) => {
      // The slug was taken meanwhile.
      if (error instanceof ApiError && error.status === 409) go(0);
    },
  });

  const started =
    !created &&
    (Object.keys(typed).length > 0 || references.length > 0 || upload.busy);
  useBlocker({
    shouldBlockFn: async () =>
      !(await confirm({
        title: "Leave without creating the channel?",
        body: "What you chose here is lost.",
        confirm: "Leave",
        danger: true,
      })),
    enableBeforeUnload: started,
    disabled: !started,
  });
  const close = () => void navigate({ to: "/channels" });

  const part: PartProps = {
    draft,
    set: (change) => {
      create.reset();
      setTyped((was) => ({ ...was, ...change }));
    },
    problem: (path) => (tried ? problems.get(path) : undefined),
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (here) setTried(true);
    else if (last) create.mutate();
    else go(step + 1);
  };

  if (created) {
    const done = () => void finish(created);
    return (
      <Modal
        key="accounts"
        labelledBy="new-accounts"
        className="wizard"
        onClose={done}
      >
        <div className="modal-head">
          <h2 id="new-accounts">New channel · Accounts</h2>
        </div>
        <div className="modal-body">
          <p>
            {created.name} is ready. Connect its accounts now or later in
            Accounts.
          </p>
          <AccountsPanel channel={created} compact />
        </div>
        <div className="modal-foot">
          <span className="muted">6 of 6</span>
          <button className="btn primary" type="button" onClick={done}>
            Finish
          </button>
        </div>
      </Modal>
    );
  }
  return (
    <Modal labelledBy="new-channel" className="wizard" onClose={close}>
      <form onSubmit={submit} noValidate>
        <div className="modal-head">
          <h2 id="new-channel">New channel</h2>
          <button
            type="button"
            className="btn ghost sm icon-only"
            aria-label="Close"
            onClick={close}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
        <ol className="wizard-steps">
          {STEPS.map((s, i) => (
            <li
              key={s.title}
              className={i < step ? "past" : undefined}
              aria-current={i === step ? "step" : undefined}
            >
              <i>{i < step ? <Icon name="check" size={11} /> : i + 1}</i>
              {s.title}
            </li>
          ))}
        </ol>
        <div className="modal-body" ref={body} tabIndex={-1}>
          {step === 0 && <BasicsFields {...part} />}
          {step === 1 && (
            <>
              <p>
                Add 3 to 5 short videos whose style you like. The worker
                measures them and an agent writes the rules of your channel, its
                STYLE.md, which you review first.
              </p>
              <ReferenceDrop upload={upload} />
              {references.length > 0 && (
                <ul className="reference-chips">
                  {references.map((r) => (
                    <li key={r.assetId}>
                      <Icon name="film" size={12} />
                      <span className="two-lines" title={r.name}>
                        {r.name}
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove ${r.name}`}
                        onClick={() =>
                          setReferences((was) =>
                            was.filter((x) => x.assetId !== r.assetId),
                          )
                        }
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {references.length > 0 ? (
                <Enough count={references.length} />
              ) : (
                <p className="hint">
                  You can skip this and add them later, or write the rules
                  yourself.
                </p>
              )}
            </>
          )}
          {step === 2 && (
            <div className="with-still">
              <div>
                <PaletteFields {...part} />
              </div>
              <AccentPreview draft={draft} />
            </div>
          )}
          {step === 3 && (
            <>
              <VoiceFields draft={draft} set={part.set} />
              <p className="hint">
                {linux
                  ? "Tune an AI voice in Voices, then give it to this channel."
                  : "Clone your own voice or tune one in Voices, then give it to this channel."}
              </p>
              <AvatarSwitch draft={draft} set={part.set} />
              {draft.avatar && (
                <div className="wizard-avatar">
                  <BrandPreview draft={draft} avatar />
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() =>
                      part.set({
                        avatar: avatarFromSeed(
                          newSeed(),
                          draft.brandKit.palette,
                        ),
                      })
                    }
                  >
                    <Icon name="refresh" size={13} />
                    New look
                  </button>
                  <p className="hint">
                    Change its hair, outfit and the rest in Avatars, once the
                    channel exists.
                  </p>
                </div>
              )}
            </>
          )}
          {last && (
            <>
              <p>
                Once a day, the worker reads these sources and an agent scores
                what is new for this channel. You pick what becomes a video.
              </p>
              <SourcesFields {...part} />
              <BriefField {...part} />
              <label className="setting">
                <input
                  type="checkbox"
                  name="connectAccounts"
                  checked={connect}
                  onChange={(e) => setConnect(e.target.checked)}
                />
                Connect accounts in a final step (optional)
              </label>
              <p className="hint">
                Every step waits for your review at first. You can let some pass
                by themselves in the Pipeline tab.
              </p>
            </>
          )}
          <Problems error={create.error} />
        </div>
        <div className="modal-foot">
          {step > 0 && (
            <button type="button" className="btn" onClick={() => go(step - 1)}>
              Back
            </button>
          )}
          <span className="muted">
            {step + 1} of {STEPS.length + Number(connect)}
          </span>
          <button
            type="submit"
            className="btn primary"
            disabled={create.isPending || (last && upload.busy)}
          >
            {last ? (upload.progress ?? "Create the channel") : "Continue"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
