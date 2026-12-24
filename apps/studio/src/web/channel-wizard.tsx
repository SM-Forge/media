import type { Channel } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useBlocker, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, useApi } from "./api.js";
import {
  keywordOf,
  problemsOf,
  slugOf,
  tabOfPath,
  toSave,
  type ChannelDraft,
  type Tab,
} from "./channel-draft.js";
import { avatarFromSeed, NEW_CHANNEL, Problems } from "./channel-form.js";
import {
  AvatarSwitch,
  BasicsFields,
  BrandPreview,
  BriefField,
  PaletteFields,
  SourcesFields,
  VoiceFields,
  type PartProps,
} from "./channel-parts.js";
import { ChannelCards } from "./channels.js";
import { Icon } from "./icons.js";
import { useShell } from "./shell.js";
import { Modal, usePageHead, useUi } from "./ui.js";

// PRD FR-CH-4: a new channel, one question at a time. The reference videos
// join it with FR-CH-5.

const STEPS: { title: string; tabs: Tab[] }[] = [
  { title: "Basics", tabs: ["basics"] },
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
  const api = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { confirm, toast } = useUi();
  const { newVideo } = useShell();
  usePageHead("New channel");
  const [typed, setTyped] = useState<Partial<ChannelDraft>>({});
  const [step, setStep] = useState(0);
  /** Problems show once the owner tried to go on. */
  const [tried, setTried] = useState(false);
  const body = useRef<HTMLDivElement>(null);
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
    draft.avatar = avatarFromSeed(draft.avatar.seed, draft.brandKit);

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

  const create = useMutation({
    mutationFn: () => api.createChannel(toSave(draft)),
    onSuccess: async (channel: Channel) => {
      queryClient.setQueryData(["channel", channel.id], channel);
      toast({
        text: `${channel.name} is ready`,
        detail: "Its settings are here; its rules go in STYLE.md",
        action: { label: "New video", run: () => newVideo(channel.id) },
      });
      await navigate({
        to: "/channels/$channelId",
        params: { channelId: channel.id },
        ignoreBlocker: true,
      });
      await queryClient.invalidateQueries({ queryKey: ["channels"] });
    },
    onError: (error) => {
      // The slug was taken meanwhile.
      if (error instanceof ApiError && error.status === 409) go(0);
    },
  });

  const started = Object.keys(typed).length > 0;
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
            <div className="with-still">
              <div>
                <PaletteFields {...part} />
              </div>
              <BrandPreview draft={draft} />
            </div>
          )}
          {step === 2 && (
            <>
              <VoiceFields draft={draft} set={part.set} />
              <p className="hint">
                Clone your own voice or tune one in Voices, then give it to this
                channel.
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
                          crypto.randomUUID().slice(0, 8),
                          draft.brandKit,
                        ),
                      })
                    }
                  >
                    <Icon name="refresh" size={13} />
                    New look
                  </button>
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
            {step + 1} of {STEPS.length}
          </span>
          <button
            type="submit"
            className="btn primary"
            disabled={create.isPending}
          >
            {last ? "Create the channel" : "Continue"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
