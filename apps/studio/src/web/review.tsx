import {
  besideOf,
  hasAgent,
  hasJob,
  isCommentable,
  isEditable,
  PublishPackOutput,
  readsComments,
  ResearchBrief,
  FinalOutput,
  isBroken,
  ScriptOutput,
  currentStep,
  latestSteps,
  STEP_KINDS,
  STEP_NEEDS,
  STEP_LABELS,
  stepsBefore,
  StoryboardOutput,
  TopicOutput,
  VoiceOutput,
  type Channel,
  type Mode,
  type Step,
  type StepKind,
  type VideoDetail,
  waitsForItsHour,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Suspense, useEffect, useState, type ReactNode } from "react";
import { DeleteVideo } from "./delete-video.js";
import { FilesGone, FilesSection } from "./storage-parts.js";
import { ApiError, useApi } from "./api.js";
import { CAPTION_STYLE_LABELS, Problems } from "./channel-form.js";
import { openComments, openCount } from "./comments.js";
import { Details, MODE_LABELS, modeOf, rejectedAt } from "./details.js";
import { Editor, pretty } from "./editors.js";
import {
  CHANGE_LABELS,
  failedNote,
  nameOf,
  said,
  useGate,
  useRetry,
  type Act,
} from "./gate.js";
import { Bar, Reject } from "./gate-bar.js";
import { useGlobalAuto } from "./global-auto.js";
import { Icon, type IconName } from "./icons.js";
import { useKeys } from "./keys.js";
import { AGENT_LABELS, STEP_ICONS, STEP_STATUS_LABELS } from "./labels.js";
import { moment, REFRESH_MS } from "./live.js";
import { hasFace, Making, StepFace } from "./making.js";
import { usePhone } from "./phone.js";
import {
  AfterSheet,
  AgainSheet,
  BackSheet,
  ChangeSheet,
  PhoneApproved,
  PhoneFailed,
  PhoneGate,
  PhoneIdle,
  PhoneStart,
  PhoneSteps,
} from "./phone-video.js";
import { Playback } from "./playback.js";
import { useRemembered } from "./player.js";
import { PublishPack } from "./publish-pack.js";
import { useIsSample } from "./sample.js";
import { Skeleton } from "./skeleton.js";
import { Sheet } from "./sheet.js";
import { useSounds, type Sounds } from "./sounds.js";
import { QueryState } from "./status.js";
import {
  ResearchView,
  ScriptView,
  StoryboardView,
  TopicView,
  VoiceView,
  withHook,
} from "./step-views.js";
import { stepsOf } from "./thumbnail-video.js";
import { ThumbnailStage } from "./thumbnail.js";
import { EmptyState, usePageHead, useUi } from "./ui.js";
import { WaitingBar } from "./make-tonight.js";
import { lookedAt } from "./night.js";
import { startsShort, startsWhen } from "./start-hour.js";
import { lazyPart } from "./update.js";
import {
  VoiceChanged,
  VoiceChoice,
  VoiceRow,
  VoiceToCome,
} from "./video-voice.js";

// PRD FR-UI-5: one page to review a video. The steps on the left, what the
// selected one made in the middle with its gate below, the details on the
// right.

const route = getRouteApi("/videos/$videoId");

/** Remotion is loaded only for the preview and the final, in its own chunk. */
const Preview = lazyPart(() => import("./preview.js").then((m) => m.Preview));
const VideoStatistics = lazyPart(() =>
  import("./video-statistics.js").then((m) => m.VideoStatistics),
);
const FinalVideo = lazyPart(() =>
  import("./preview.js").then((m) => m.FinalVideo),
);

const VIDEO_STATUS_LABELS: Record<VideoDetail["status"], string> = {
  in_progress: "In progress",
  done: "Done",
  rejected: "Rejected",
};

const STATUS_ICONS: Partial<Record<Step["status"], IconName>> = {
  approved: "check",
  waiting_owner: "hand",
  running: "refresh",
  failed: "x",
  paused_usage_limit: "clock",
};

/** Each step's versions, the newest first. */
function versionsByKind(video: VideoDetail): Map<StepKind, Step[]> {
  const all = new Map<StepKind, Step[]>();
  for (const kind of STEP_KINDS)
    all.set(
      kind,
      video.steps
        .filter((s) => s.kind === kind)
        .sort((a, b) => b.version - a.version),
    );
  return all;
}

const isGone = (error: unknown) =>
  error instanceof ApiError && error.status === 404;
export function VideoPage() {
  const api = useApi();
  const { videoId } = route.useParams();
  const video = useQuery({
    queryKey: ["video", videoId],
    queryFn: () => api.video(videoId),
    // Finished videos can also be deleted from another tab.
    refetchInterval: (q) => {
      if (isGone(q.state.error)) return false;
      return q.state.data?.status === "in_progress" ? REFRESH_MS : 30_000;
    },
  });
  usePageHead(
    isGone(video.error) ? "Video deleted" : (video.data?.title ?? "Video"),
  );
  if (isGone(video.error))
    return (
      <section>
        <h1>This video has been deleted.</h1>
        <Link to="/videos" search={{}}>
          Back to Videos
        </Link>
      </section>
    );
  if (video.data) return <Review key={videoId} video={video.data} />;
  return (
    <QueryState
      pending={video.isPending}
      shape="review"
      error={video.error}
      retry={video.refetch}
    />
  );
}

// The sidebar and both panels together take 808 px. Leave the options
// visible on a tablet without changing the saved desktop preferences.
function useReviewPanels(thumbnail: boolean) {
  const [rail, toggleRail] = useRemembered("review-steps", true);
  const [details, toggleDetails] = useRemembered("review-details", true);
  const [panel, setPanel] = useState<"rail" | "details" | null>(null);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 1280);
  useEffect(() => {
    const resize = () => setNarrow(window.innerWidth < 1280);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  if (!thumbnail || !narrow)
    return { rail, toggleRail, details, toggleDetails };
  return {
    rail: panel === "rail",
    details: panel === "details",
    toggleRail: () => setPanel(panel === "rail" ? null : "rail"),
    toggleDetails: () => setPanel(panel === "details" ? null : "details"),
  };
}

function Review({ video }: { video: VideoDetail }) {
  const api = useApi();
  const navigate = useNavigate();
  const search = route.useSearch();
  const channel = useQuery({
    queryKey: ["channel", video.channelId],
    queryFn: () => api.channel(video.channelId),
  });
  const sample = useIsSample(video.channelId);
  const globalAuto = useGlobalAuto().on ?? false;
  const [playback] = useState(() => new Playback());
  const [choosingVoice, setChoosingVoice] = useState(false);
  const phone = usePhone();
  /** On a phone: whose details are open, and what the owner just approved. */
  const [reading, setReading] = useState<string | null>(null);
  const [approved, setApproved] = useState<{
    kind: StepKind;
    title: string;
  } | null>(null);

  // However the owner came here, the Inbox need not show it as new any more.
  const now = currentStep(video.steps);
  useEffect(() => lookedAt(now), [now]);
  const toStart = waitsForItsHour(video);

  const versions = versionsByKind(video);
  // Without a step in the address the page follows the video, but it never
  // leaves one that waits for the owner: they may be typing there, or playing
  // it, when the step beside it gets ready.
  const followed = currentStep(video.steps)?.kind ?? "topic";
  const [held, setHeld] = useState(followed);
  // Behind a step that is made again, what waits is no longer the owner's turn.
  const waits =
    versions.get(held)?.[0]?.status === "waiting_owner" &&
    stepsBefore(held).every((k) => versions.get(k)?.[0]?.status === "approved");
  const at = video.status === "in_progress" && waits ? held : followed;
  if (at !== held) setHeld(at);
  /** How it does, once it is finished (FR-ST-2): beside the steps, not one of them. */
  const statistics = search.view === "statistics" && video.status === "done";
  const kind = search.step ?? (statistics ? "publish_pack" : at);
  const { rail, toggleRail, details, toggleDetails } = useReviewPanels(
    kind === "thumbnail" || kind === "publish_pack",
  );
  const all = versions.get(kind)!;
  const latest = all[0];
  const step = all.find((s) => s.version === search.v) ?? latest;
  // Another version, or another step, closes them.
  const onScreen = step?.id ?? kind;
  const openDetails = () => setReading(onScreen);
  const mode = (k: StepKind) =>
    k === "topic" ? null : modeOf(video, k, channel.data, globalAuto);

  const show = (to: StepKind | undefined) =>
    void navigate({
      to: "/videos/$videoId",
      params: { videoId: video.id },
      search: to ? { step: to } : {},
    });
  const changeVoice =
    video.status === "in_progress" && !sample && channel.data
      ? () => setChoosingVoice(true)
      : undefined;
  const shown = stepsOf(video);
  const move = (by: number) => {
    const to = shown[shown.indexOf(kind) + by];
    if (to) show(to);
  };
  useKeys({
    j: () => move(1),
    k: () => move(-1),
    "\\": toggleRail,
    "]": phone ? openDetails : toggleDetails,
  });

  const modeSwitch = video.status === "in_progress" &&
    !sample &&
    kind !== "topic" && (
      <ModeSwitch
        key={kind}
        video={video}
        kind={kind}
        globalAuto={globalAuto}
      />
    );
  const foot = channel.data && (
    <RailFoot
      video={video}
      channel={channel.data}
      onVoice={
        changeVoice &&
        (() => {
          setReading(null);
          changeVoice();
        })
      }
    />
  );
  const read = step && (
    <Details video={video} step={step} versions={all} mode={mode(kind)} />
  );

  return (
    <div
      className={
        phone
          ? "review"
          : `review${rail ? "" : " rail-closed"}${details ? "" : " details-closed"}`
      }
    >
      {!phone && (
        <aside className="rail" aria-label="Steps">
          <div className="rail-head">
            <h1>{video.title}</h1>
            <p>
              {channel.data && (
                <Link
                  to="/channels/$channelId"
                  params={{ channelId: video.channelId }}
                >
                  {channel.data.name}
                </Link>
              )}
              {toStart ? (
                <span className="status status-pending">
                  {startsShort(new Date(video.startAt!), new Date())}
                </span>
              ) : (
                <span className={`status status-${video.status}`}>
                  {VIDEO_STATUS_LABELS[video.status]}
                </span>
              )}
            </p>
          </div>
          <ol className="steps">
            {shown.map((k) => (
              <li key={k}>
                <RailStep
                  video={video}
                  kind={k}
                  step={versions.get(k)![0]}
                  channel={channel.data}
                  mode={mode(k)?.mode}
                  selected={!statistics && k === kind}
                />
              </li>
            ))}
          </ol>
          {video.status === "done" && (
            <Link
              to="/videos/$videoId"
              params={{ videoId: video.id }}
              search={{ view: "statistics" }}
              className={`step after-steps${statistics ? " on" : ""}`}
              aria-current={statistics ? "page" : undefined}
              title="Statistics"
            >
              <span className="node">
                <Icon name="chart" size={12} />
              </span>
              <span className="step-name">
                <b>Statistics</b>
                <small>How it does</small>
              </span>
            </Link>
          )}
          {foot}
        </aside>
      )}
      <section
        className="stage"
        aria-labelledby={phone ? undefined : "stage-title"}
        aria-label={
          phone ? (statistics ? "Statistics" : STEP_LABELS[kind]) : undefined
        }
      >
        {phone ? (
          <PhoneSteps
            video={video}
            kind={kind}
            step={step}
            versions={versions}
            onDetails={openDetails}
          />
        ) : (
          <header className="stage-head">
            <button
              type="button"
              className="btn ghost sm icon-only"
              aria-label="Steps"
              aria-pressed={rail}
              title="Show or hide the steps (\)"
              onClick={toggleRail}
            >
              <Icon name="panelLeft" />
            </button>
            <h2 id="stage-title">
              {statistics ? "Statistics" : STEP_LABELS[kind]}
            </h2>
            {step && !statistics && (
              <>
                <span className="mono muted">v{step.version}</span>
                <span className={`status status-${step.status}`}>
                  {STEP_STATUS_LABELS[step.status]}
                </span>
              </>
            )}
            <div className="actions">
              {modeSwitch}
              <button
                type="button"
                className="btn ghost sm icon-only"
                aria-label="Details"
                aria-pressed={details}
                title="Show or hide the details (])"
                onClick={toggleDetails}
              >
                <Icon name="panelRight" />
              </button>
            </div>
          </header>
        )}
        {phone && video.status === "done" && kind === "publish_pack" && (
          <nav className="segmented pack-or-numbers" aria-label="This video">
            <Link
              to="/videos/$videoId"
              params={{ videoId: video.id }}
              search={{ step: "publish_pack" }}
              aria-current={statistics ? undefined : "page"}
            >
              Posts
            </Link>
            <Link
              to="/videos/$videoId"
              params={{ videoId: video.id }}
              search={{ view: "statistics" }}
              aria-current={statistics ? "page" : undefined}
            >
              Statistics
            </Link>
          </nav>
        )}
        {!statistics && <FilesGone video={video} />}
        {statistics ? (
          <div className="stage-body">
            <Suspense fallback={<Skeleton shape="settings" />}>
              <VideoStatistics
                video={video}
                channelName={channel.data?.name ?? "this channel"}
                sample={sample}
              />
            </Suspense>
          </div>
        ) : step?.kind === "thumbnail" ? (
          <ThumbnailStage
            key={step.id}
            video={video}
            step={step}
            latest={latest!}
            channel={channel.data}
            auto={mode(kind)?.mode === "auto"}
            sample={sample}
            onDone={() => show(undefined)}
            onApproved={(title) => {
              setApproved({ kind, title });
              show(kind);
            }}
            onShow={show}
            onVoice={changeVoice}
          />
        ) : step ? (
          <Stage
            // A new step or version starts without the last one's edits.
            key={step.id}
            video={video}
            step={step}
            latest={latest!}
            channel={channel.data}
            channelError={channel.error}
            auto={mode(kind)?.mode === "auto"}
            besideAuto={mode(besideOf(kind) ?? kind)?.mode === "auto"}
            playback={playback}
            sample={sample}
            onDone={() => show(undefined)}
            onApproved={(title) => {
              // On a phone the page stays, and a sheet says what is next.
              setApproved({ kind, title });
              show(kind);
            }}
            onShow={show}
            onVoice={changeVoice}
          />
        ) : (
          <NotStarted
            video={video}
            kind={kind}
            mode={mode(kind)?.mode}
            channel={channel.data}
            onVoice={changeVoice}
          />
        )}
        {phone && !step && !toStart && (
          <PhoneIdle
            video={video}
            kind={kind}
            auto={mode(kind)?.mode === "auto"}
          />
        )}
        {toStart &&
          (phone ? <PhoneStart video={video} /> : <WaitingBar video={video} />)}
      </section>
      {choosingVoice && channel.data && (
        <VoiceChoice
          video={video}
          channel={channel.data}
          onClose={() => setChoosingVoice(false)}
          onSpeaking={() => show("voice")}
        />
      )}
      {!phone && (
        <aside className="details" aria-label="Details">
          {!statistics && read}
          <FilesSection video={video} />
          {!sample && (
            <section>
              <DeleteVideo video={video} detail />
            </section>
          )}
        </aside>
      )}
      {phone && reading === onScreen && (
        <Sheet
          title={`${STEP_LABELS[kind]}: details`}
          onClose={() => setReading(null)}
        >
          <div className="details">
            {modeSwitch && (
              <section>
                <h3>Mode of this step</h3>
                {modeSwitch}
              </section>
            )}
            {read}
            <FilesSection video={video} />
            <section>
              <h3>This video</h3>
              <p>{video.title}</p>
              {channel.data && (
                <Link
                  className="btn sm"
                  to="/channels/$channelId"
                  params={{ channelId: video.channelId }}
                >
                  {channel.data.name}
                </Link>
              )}
              {foot}
              {!sample && <DeleteVideo video={video} detail />}
            </section>
          </div>
        </Sheet>
      )}
      {phone && approved && (
        <AfterSheet
          video={video}
          {...approved}
          onClose={() => setApproved(null)}
        />
      )}
    </div>
  );
}

function RailStep({
  video,
  kind,
  step,
  channel,
  mode,
  selected,
}: {
  video: VideoDetail;
  kind: StepKind;
  step: Step | undefined;
  channel: Channel | undefined;
  mode: Mode | undefined;
  selected: boolean;
}) {
  const status = step?.status ?? "none";
  const says = step ? STEP_STATUS_LABELS[step.status] : "Not started";
  return (
    <Link
      to="/videos/$videoId"
      params={{ videoId: video.id }}
      search={{ step: kind }}
      className={`step step-${status}${selected ? " on" : ""}`}
      aria-current={selected ? "step" : undefined}
      title={`${STEP_LABELS[kind]}: ${says}`}
    >
      <span className="node">
        {step && hasFace(step) ? (
          <StepFace step={step} channel={channel} />
        ) : (
          <Icon
            name={(step && STATUS_ICONS[step.status]) ?? STEP_ICONS[kind]}
            size={11}
          />
        )}
      </span>
      <span className="step-name">
        <b>{STEP_LABELS[kind]}</b>
        <small>
          {says}
          {step && step.version > 1 && ` · v${step.version}`}
        </small>
      </span>
      {mode && (
        <span className={`step-mode ${mode}`} title={MODE_LABELS[mode]}>
          {mode === "auto" ? "Auto" : "Manual"}
        </span>
      )}
    </Link>
  );
}

function RailFoot({
  video,
  channel,
  onVoice,
}: {
  video: VideoDetail;
  channel: Channel;
  onVoice: (() => void) | undefined;
}) {
  const created = video.steps[0]?.createdAt;
  const rows: [string, string][] = [
    ["Agents", channel.agentOrder.map((a) => AGENT_LABELS[a]).join(", then ")],
    [
      "Captions",
      CAPTION_STYLE_LABELS[channel.brandKit.captionStyle]?.split(":")[0] ??
        channel.brandKit.captionStyle,
    ],
    ...(created ? [["Created", moment(created)] as [string, string]] : []),
  ];
  return (
    <dl className="rail-foot">
      <VoiceRow video={video} channel={channel} onChange={onVoice} />
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const MODE_CHOICES = [
  { mode: null, label: "Default", title: "What the channel says" },
  { mode: "manual", label: "Manual", title: "Stop at the gate" },
  { mode: "auto", label: "Auto", title: "Pass with no gate" },
] as const;

/** FR-PL-4: this video's own mode for the step, also before it starts. */
function ModeSwitch({
  video,
  kind,
  globalAuto,
}: {
  video: VideoDetail;
  kind: StepKind;
  globalAuto: boolean;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const change = useMutation({
    mutationFn: (mode: Mode | null) => api.setMode(video.id, kind, mode),
    onSuccess: (updated) =>
      queryClient.setQueryData(["video", video.id], updated),
    onError: (error) =>
      toast({
        kind: "error",
        text: "The mode did not change",
        detail: error.message,
      }),
  });
  const own = change.isPending ? change.variables : (video.modes[kind] ?? null);
  return (
    <>
      {globalAuto && (
        <span
          className="chip chip-auto"
          title="Every step passes its gate, whatever its own mode"
        >
          <Icon name="bolt" size={11} />
          Global auto
        </span>
      )}
      <div
        className="segmented"
        role="group"
        aria-label={`Mode of the ${nameOf(kind)}`}
      >
        {MODE_CHOICES.map((c) => (
          <button
            key={c.label}
            type="button"
            aria-pressed={own === c.mode}
            title={c.title}
            disabled={change.isPending}
            onClick={() => change.mutate(c.mode)}
          >
            {c.label}
          </button>
        ))}
      </div>
    </>
  );
}

function NotStarted({
  video,
  kind,
  mode,
  channel,
  onVoice,
}: {
  video: VideoDetail;
  kind: StepKind;
  mode: Mode | undefined;
  channel: Channel | undefined;
  onVoice: (() => void) | undefined;
}) {
  const at = new Map(latestSteps(video.steps).map((s) => [s.kind, s.status]));
  const needs = STEP_NEEDS[kind];
  const left = needs.filter((k) => at.get(k) !== "approved");
  const names = (left.length > 0 ? left : needs).map(nameOf);
  const before = names.join(" and the ");
  const then =
    mode === "auto"
      ? "Then it passes on its own."
      : "Then it waits for your review.";
  return (
    <div className="stage-body">
      {kind === "voice" && channel && onVoice && (
        <VoiceToCome video={video} channel={channel} onChange={onVoice} />
      )}
      {video.status === "rejected" ? (
        <EmptyState icon="x" title="This step never started">
          You rejected the video before it got here.
        </EmptyState>
      ) : left.length === 0 && waitsForItsHour(video) ? (
        <EmptyState icon="clock" title="Waiting for its hour">
          It starts {startsWhen(new Date(video.startAt!), new Date())}. {then}
        </EmptyState>
      ) : (
        <EmptyState icon="clock" title={`Waiting for the ${before}`}>
          It starts by itself once the {before}{" "}
          {names.length > 1 ? "are" : "is"} approved. {then}
        </EmptyState>
      )}
    </div>
  );
}

/** What the step made and, for the latest version, what the owner can do. */
function Stage({
  video,
  step,
  latest,
  channel,
  channelError,
  auto,
  besideAuto,
  playback,
  sample,
  onDone,
  onApproved,
  onShow,
  onVoice,
}: {
  video: VideoDetail;
  step: Step;
  latest: Step;
  channel: Channel | undefined;
  channelError: Error | null;
  auto: boolean;
  /** The step made beside this one passes its gate by itself. */
  besideAuto: boolean;
  playback: Playback;
  /** Of the sample workspace: to look at, with nothing to run. */
  sample: boolean;
  /** After an action the page follows the video again. */
  onDone: () => void;
  /** Instead of `onDone`, on a phone, once the step is approved. */
  onApproved: (title: string) => void;
  onShow: (kind: StepKind) => void;
  /** Opens the choice of the video's voice. */
  onVoice: (() => void) | undefined;
}) {
  const { toast, confirm } = useUi();
  const phone = usePhone();
  const [doing, setDoing] = useState<
    "edit" | "regenerate" | "reject" | "change" | "back" | null
  >(null);
  const script =
    step.kind === "script" ? ScriptOutput.safeParse(step.output).data : null;
  // Until the owner picks one, the script's own: it may arrive while this is open.
  const [pick, setPick] = useState<number | null>(null);
  const hook = pick ?? script?.chosenHook ?? 0;
  const act = useGate(video, step, (action) => {
    setDoing(null);
    if (phone && (action.action === "approve" || action.action === "edit")) {
      if (playback.state.playing) playback.toggle();
      onApproved(said(step, action));
      return;
    }
    toast({ text: said(step, action) });
    onDone();
  });

  const open =
    video.status === "in_progress" && step.id === latest.id && !sample;
  const atGate = open && step.status === "waiting_owner";
  const revisable = open && step.status === "approved" && hasJob(step.kind);
  const changeable = (atGate || revisable) && hasJob(step.kind);
  // A preview changes in its player, not in a form.
  const editable =
    changeable && isEditable(step.kind) && step.kind !== "preview";
  const picked = script && hook !== script.chosenHook ? hook : null;
  const sounds = useSounds(step, { atGate, changeable });
  // What the owner changed on the page itself: approving saves it as a new version.
  const edited =
    script && picked !== null ? withHook(script, picked) : sounds?.edited;

  const start = (what: typeof doing) => {
    // Nobody reads a comment on a voice: another one speaks, or it again.
    if (what === "regenerate" && step.kind === "voice") {
      setDoing(null);
      return onVoice?.();
    }
    act.reset();
    setDoing(what);
  };
  const stop = () => start(null);
  const comments = openComments(video).length;
  const openHere = isCommentable(step.kind) ? comments : 0;
  // The Studio refuses a yes to it too.
  const broken =
    step.kind === "final" && isBroken(FinalOutput.safeParse(step.output).data);
  const approve = async () => {
    if (act.isPending || broken) return;
    if (
      openHere > 0 &&
      !(await confirm({
        title: `Approve with ${openCount(openHere)}?`,
        body: `The ${nameOf(step.kind)} goes on as it is. To have them followed, revise the storyboard or the script instead.`,
        confirm: "Approve anyway",
      }))
    )
      return;
    act.mutate(
      edited ? { action: "edit", output: edited } : { action: "approve" },
    );
  };
  useKeys(
    doing
      ? {}
      : {
          "mod+enter": atGate && !broken ? () => void approve() : undefined,
          r: changeable ? () => start("regenerate") : undefined,
          e: editable ? () => start("edit") : undefined,
        },
  );

  if (doing === "edit")
    return (
      <Editor
        step={step}
        act={act}
        onCancel={stop}
        note={
          revisable
            ? `Saving makes v${step.version + 1}, approved. The later steps that use what changed then run again.`
            : `Saving makes v${step.version + 1}, approved.`
        }
      />
    );

  const turn = atGate ? turnAt(video, step.kind, besideAuto) : null;
  let bar: ReactNode = null;
  if (phone)
    bar = (
      <PhoneStageBar
        video={video}
        step={step}
        latest={latest}
        sample={sample}
        auto={auto}
        note={
          turn && (broken ? BROKEN : phoneTurn(turn, step.kind, auto, openHere))
        }
        onAgain={broken ? () => start("regenerate") : undefined}
        revisable={revisable}
        act={act}
        approveLabel={
          picked !== null
            ? `${atGate ? "Approve with" : "Use"} hook ${picked + 1}`
            : edited
              ? `${atGate ? "Approve with your" : "Use these"} sounds`
              : null
        }
        onApprove={() => void approve()}
        onChange={() => start("change")}
        onShow={onShow}
      />
    );
  else if (step.id !== latest.id)
    bar = (
      <Bar
        icon="history"
        note={`An older version. The latest is v${latest.version}.`}
      >
        <button type="button" className="btn" onClick={() => onShow(step.kind)}>
          Back to the latest
        </button>
      </Bar>
    );
  else if (sample && step.status === "waiting_owner")
    bar = (
      <Bar
        icon="info"
        note={`A sample: in your own videos you approve the ${nameOf(step.kind)} here, change it, or have it made again with a comment.`}
      />
    );
  else if (rejectedAt(video, step))
    bar = (
      <Bar
        icon="x"
        note={
          step.comment
            ? `You rejected this video: ${step.comment}`
            : "You rejected this video. Nothing more runs for it."
        }
      />
    );
  else if (doing === "regenerate")
    bar = (
      <Regenerate
        step={step}
        revising={revisable}
        comments={readsComments(step.kind) ? comments : 0}
        act={act}
        onCancel={stop}
      />
    );
  else if (turn) {
    const mine = turn.count ? `Your turn, ${turn.count}` : "Your turn";
    bar = (
      <Bar
        icon="hand"
        error={doing === "reject" ? null : act.error}
        note={
          broken
            ? BROKEN
            : auto
              ? "It waits for you: its mode changed after it stopped here."
              : openHere > 0
                ? `${turn.count ? `${mine}: ` : ""}${openCount(openHere)}. Revise the storyboard to send ${openHere === 1 ? "it" : "them"} to the agent.`
                : `${mine}: ${turn.text}`
        }
      >
        <button
          type="button"
          className="btn ghost danger"
          onClick={() => start("reject")}
        >
          Reject
        </button>
        {isCommentable(step.kind) && (
          <button
            type="button"
            className="btn"
            onClick={() => onShow("storyboard")}
          >
            Revise the storyboard
          </button>
        )}
        {broken ? (
          <button
            type="button"
            className="btn primary"
            onClick={() => start("regenerate")}
          >
            Make the final again
          </button>
        ) : (
          <>
            <ChangeButtons
              kind={step.kind}
              changeable={changeable}
              editable={editable}
              onStart={start}
            />
            <button
              type="button"
              className="btn primary"
              disabled={act.isPending}
              onClick={() => void approve()}
            >
              {picked !== null
                ? `Approve with hook ${picked + 1}`
                : edited
                  ? "Approve with your sounds"
                  : "Approve"}
              <kbd>⌘↵</kbd>
            </button>
          </>
        )}
      </Bar>
    );
  } else if (open && step.status === "failed")
    bar = (
      <Failed
        video={video}
        step={step}
        onDiscard={() => start("reject")}
        onVoice={step.kind === "voice" ? onVoice : undefined}
      />
    );
  else if (revisable)
    bar = (
      <Bar
        icon="check"
        error={act.error}
        note="Approved. If you change it, the later steps that use what changed run again."
      >
        <ChangeButtons
          kind={step.kind}
          changeable
          editable={editable}
          onStart={start}
        />
        {edited && (
          <button
            type="button"
            className="btn primary"
            disabled={act.isPending}
            onClick={() => void approve()}
          >
            {picked !== null ? `Use hook ${picked + 1}` : "Use these sounds"}
          </button>
        )}
      </Bar>
    );

  return (
    <>
      <div className="stage-body">
        {step.kind === "voice" && open && channel && onVoice && (
          <VoiceChanged video={video} channel={channel} onChange={onVoice} />
        )}
        {sample && NEEDS_FILES.includes(step.kind) ? (
          <SampleFiles kind={step.kind} />
        ) : (
          <StepBody
            video={video}
            step={step}
            channel={channel}
            channelError={channelError}
            playback={playback}
            hook={hook}
            onHook={atGate || revisable ? setPick : undefined}
            sounds={sounds}
          />
        )}
      </div>
      {bar}
      {phone && doing === "change" && (
        <ChangeSheet
          video={video}
          step={step}
          editable={editable}
          onAgain={
            changeable && (step.kind !== "voice" || onVoice)
              ? () => start("regenerate")
              : undefined
          }
          onEdit={() => start("edit")}
          onBack={() => start("back")}
          onVoice={
            step.status === "failed" && step.kind === "voice" && onVoice
              ? () => {
                  stop();
                  onVoice();
                }
              : undefined
          }
          onReject={revisable ? undefined : () => start("reject")}
          onClose={stop}
        />
      )}
      {phone && doing === "regenerate" && (
        <AgainSheet video={video} step={step} onDone={onDone} onClose={stop} />
      )}
      {phone && doing === "back" && (
        <BackSheet
          video={video}
          kind={step.kind}
          onVoice={
            onVoice &&
            (() => {
              stop();
              onVoice();
            })
          }
          onDone={onDone}
          onClose={stop}
        />
      )}
      {doing === "reject" && (
        <Reject act={act} failed={step.status === "failed"} onClose={stop} />
      )}
    </>
  );
}

/**
 * What the owner reads at a gate. The storyboard and the voice can wait
 * together: "1 of 2" while both do, "2 of 2" once the owner approved the other.
 */
function turnAt(
  video: VideoDetail,
  kind: StepKind,
  besideAuto: boolean,
): { count?: string; text: string } {
  const plain = { text: "check it, then decide." };
  const beside = besideOf(kind);
  const latest = latestSteps(video.steps);
  const other = latest.find((s) => s.kind === beside);
  if (!beside || !other) return plain;
  const name = nameOf(beside);
  const ask = `${kind === "voice" ? "listen" : "check the scenes"}, then decide.`;
  switch (other.status) {
    case "waiting_owner":
      return { count: "1 of 2", text: `${ask} The ${name} waits for you too.` };
    case "approved": {
      // A later change of one of them: there was no second thing to check.
      if (latest.some((s) => s.kind === "preview")) return plain;
      const then = "The preview starts as soon as you approve it.";
      return besideAuto
        ? { text: `${plain.text} ${then}` }
        : { count: "2 of 2", text: `${ask} ${then}` };
    }
    case "failed":
      return {
        text: `${plain.text} The ${name} did not work; the preview starts when both are approved.`,
      };
    case "stale":
      return plain;
    default:
      return {
        text: `you can decide now. The ${name} is ${other.status === "paused_usage_limit" ? "paused at a usage limit" : "still being made"}; the preview starts when both are approved.`,
      };
  }
}

/** The same on a phone, in one line where it can be. */
function phoneTurn(
  turn: ReturnType<typeof turnAt>,
  kind: StepKind,
  auto: boolean,
  comments: number,
): string {
  if (auto) return "It waits for you: its mode changed after it stopped here.";
  if (comments > 0)
    return `Your turn: ${openCount(comments)}. To send ${comments === 1 ? "it" : "them"}, use Change…`;
  if (turn.count === "1 of 2")
    return `Your turn, 1 of 2. The ${nameOf(besideOf(kind)!)} waits for you too.`;
  if (turn.count)
    return `Your turn, ${turn.count}. The preview starts when you approve.`;
  return `Your turn: ${turn.text}`;
}

const BROKEN =
  "This film is broken, so it cannot be approved or posted. Make the final again. If it comes out the same, make the storyboard again.";

/** The bar of a step on a phone: what `Bar` below is on a computer. */
function PhoneStageBar({
  video,
  step,
  latest,
  sample,
  auto,
  note,
  revisable,
  act,
  approveLabel,
  onApprove,
  onAgain,
  onChange,
  onShow,
}: {
  video: VideoDetail;
  step: Step;
  latest: Step;
  sample: boolean;
  auto: boolean;
  /** Set while the step waits for the owner. */
  note: string | null;
  revisable: boolean;
  act: Act;
  /** What approving saves with it: another hook, other sounds. */
  approveLabel: string | null;
  onApprove: () => void;
  /** Set for a broken film: there is nothing to approve. */
  onAgain: (() => void) | undefined;
  onChange: () => void;
  onShow: (kind: StepKind) => void;
}) {
  // Its own bar has the hour.
  if (waitsForItsHour(video)) return null;
  if (step.id !== latest.id)
    return (
      <PhoneGate
        icon="history"
        note={`An older version. The latest is v${latest.version}.`}
      >
        <button type="button" className="btn" onClick={() => onShow(step.kind)}>
          Back to the latest
        </button>
      </PhoneGate>
    );
  if (sample && step.status === "waiting_owner")
    return (
      <PhoneGate
        icon="info"
        note={`A sample: in your own videos you approve the ${nameOf(step.kind)} here, or change it.`}
      />
    );
  const approve = onAgain ? (
    <button type="button" className="btn primary" onClick={onAgain}>
      <Icon name="refresh" size={18} />
      Make the final again
    </button>
  ) : (
    <button
      type="button"
      className="btn primary"
      disabled={act.isPending}
      onClick={onApprove}
    >
      <Icon name="check" size={18} />
      {approveLabel ?? "Approve"}
    </button>
  );
  if (note !== null)
    return (
      <PhoneGate icon="hand" note={note} error={act.error} onChange={onChange}>
        {approve}
      </PhoneGate>
    );
  if (video.status === "in_progress" && !sample && step.status === "failed")
    return <PhoneFailed video={video} step={step} onChange={onChange} />;
  if (revisable && approveLabel)
    return (
      <PhoneGate
        icon="check"
        note="Approved. The later steps that use it then run again."
        error={act.error}
        onChange={onChange}
      >
        {approve}
      </PhoneGate>
    );
  if (revisable)
    return <PhoneApproved video={video} kind={step.kind} onChange={onChange} />;
  return <PhoneIdle video={video} kind={step.kind} step={step} auto={auto} />;
}

/** The steps that are a sound or a picture: a sample has neither. */
const NEEDS_FILES: StepKind[] = ["voice", "preview", "final"];
const SAMPLE_FILES: Partial<Record<StepKind, string>> = {
  voice:
    "In your own videos you hear the voice here, with each word it says and its loudness.",
  preview:
    "In your own videos the whole video plays here, before anything is rendered. You leave comments on a moment, then approve it or send it back.",
  final: "In your own videos the finished MP4 plays here, ready to download.",
};

function SampleFiles({ kind }: { kind: StepKind }) {
  return (
    <EmptyState icon={STEP_ICONS[kind]} title="A sample has no files">
      {SAMPLE_FILES[kind]}
    </EmptyState>
  );
}

function ChangeButtons({
  kind,
  changeable,
  editable,
  onStart,
}: {
  kind: StepKind;
  changeable: boolean;
  editable: boolean;
  onStart: (what: "edit" | "regenerate") => void;
}) {
  return (
    <>
      {changeable && (
        <button
          type="button"
          className="btn"
          onClick={() => onStart("regenerate")}
        >
          {CHANGE_LABELS[kind] ?? "Regenerate"}
          <kbd>R</kbd>
        </button>
      )}
      {editable && (
        <button type="button" className="btn" onClick={() => onStart("edit")}>
          Edit
          <kbd>E</kbd>
        </button>
      )}
    </>
  );
}

function Regenerate({
  step,
  revising,
  comments,
  act,
  onCancel,
}: {
  step: Step;
  revising: boolean;
  /** How many open comments the agent gets with it (FR-PL-9). */
  comments: number;
  act: Act;
  onCancel: () => void;
}) {
  const [comment, setComment] = useState("");
  const send = () => {
    if (!act.isPending) act.mutate({ action: "regenerate", comment });
  };
  useKeys({ "mod+enter": send, escape: onCancel });
  if (!hasAgent(step.kind))
    return (
      <Bar
        icon="refresh"
        error={act.error}
        note={`v${step.version + 1} is made from the same approved steps, with the channel's settings as they are now.${revising ? " Once you approve it, the later steps that use what changed run again." : ""}`}
      >
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={act.isPending}
          onClick={send}
        >
          Yes, make it again
          <kbd>⌘↵</kbd>
        </button>
      </Bar>
    );
  return (
    <div className="gatebar regenerate">
      <label className="field prose">
        <span>
          What should change in{" "}
          {step.kind === "preview" ? "the sounds of " : ""}v{step.version + 1}?
          The agent reads this.
          {comments > 0 &&
            ` It also gets your ${openCount(comments)}, each with its time, so you can leave this empty.`}
          {revising &&
            " Once you approve it, the later steps that use what changed run again."}
        </span>
        <textarea
          name="comment"
          rows={3}
          autoFocus
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
      </label>
      <Problems error={act.error} />
      <div className="actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={act.isPending}
          onClick={send}
        >
          Send
          <kbd>⌘↵</kbd>
        </button>
      </div>
    </div>
  );
}

/** TRD §6: a step that failed for good waits for the owner: retry it, or discard the video. */
function Failed({
  video,
  step,
  onDiscard,
  onVoice,
}: {
  video: VideoDetail;
  step: Step;
  onDiscard: () => void;
  onVoice: (() => void) | undefined;
}) {
  const lasting = step.failure?.cause !== undefined;
  const retry = useRetry(video, step);
  return (
    <Bar icon="alert" error={retry.error} note={failedNote(step)}>
      <button type="button" className="btn ghost danger" onClick={onDiscard}>
        Discard the video
      </button>
      {onVoice && (
        <button type="button" className="btn" onClick={onVoice}>
          Change the voice
        </button>
      )}
      <button
        type="button"
        className={lasting ? "btn" : "btn primary"}
        disabled={retry.isPending}
        onClick={() => retry.mutate()}
      >
        Retry
      </button>
    </Bar>
  );
}

function StepBody({
  video,
  step,
  channel,
  channelError,
  playback,
  hook,
  onHook,
  sounds,
}: {
  video: VideoDetail;
  step: Step;
  channel: Channel | undefined;
  channelError: Error | null;
  playback: Playback;
  hook: number;
  onHook: ((hook: number) => void) | undefined;
  sounds: Sounds | null;
}) {
  if (step.output === null) return <Making step={step} channel={channel} />;
  return (
    <>
      {step.status === "stale" && (
        <p className="note">
          <Icon name="refresh" size={14} />
          An earlier step changed. When the video gets back here, this one runs
          again if it uses what changed.
        </p>
      )}
      <Output
        video={video}
        step={step}
        channel={channel}
        channelError={channelError}
        playback={playback}
        hook={hook}
        onHook={onHook}
        sounds={sounds}
      />
    </>
  );
}

/** The step's own view; data an older Studio wrote in another shape as text. */
function Output({
  video,
  step,
  channel,
  channelError,
  playback,
  hook,
  onHook,
  sounds,
}: Parameters<typeof StepBody>[0]) {
  const loading = <Skeleton shape="player" />;
  switch (step.kind) {
    case "topic": {
      const { data } = TopicOutput.safeParse(step.output);
      if (data) return <TopicView output={data} />;
      break;
    }
    case "research": {
      const { data } = ResearchBrief.safeParse(step.output);
      if (data) return <ResearchView brief={data} />;
      break;
    }
    case "script": {
      const { data } = ScriptOutput.safeParse(step.output);
      if (data)
        return (
          <ScriptView
            script={data}
            input={step.input}
            hook={hook}
            onHook={onHook}
          />
        );
      break;
    }
    case "storyboard": {
      const { data } = StoryboardOutput.safeParse(step.output);
      if (data) return <StoryboardView output={data} input={step.input} />;
      break;
    }
    case "voice": {
      const { data } = VoiceOutput.safeParse(step.output);
      if (data)
        return <VoiceView take={data} input={step.input} playback={playback} />;
      break;
    }
    case "preview":
      if (channelError) return <Problems error={channelError} />;
      return (
        <Suspense fallback={loading}>
          {channel ? (
            <Preview
              video={video}
              step={step}
              channel={channel}
              playback={playback}
              chosen={sounds}
            />
          ) : (
            loading
          )}
        </Suspense>
      );
    case "final":
      return (
        <Suspense fallback={loading}>
          <FinalVideo
            video={video}
            step={step}
            channel={channel}
            playback={playback}
          />
        </Suspense>
      );
    case "publish_pack":
      if (PublishPackOutput.safeParse(step.output).success)
        return <PublishPack video={video} step={step} />;
      break;
  }
  return <pre>{pretty(step.output)}</pre>;
}
