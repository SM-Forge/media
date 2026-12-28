import {
  AUTOPILOT_DEFAULTS,
  AUTOPILOT_PRESETS,
  AUTOPILOT_RANGES,
  autopilotModes,
  AutopilotMode,
  AutopilotSettings,
  changedFromMode,
  QUIET_HOURS,
  STEP_KINDS,
  STEP_LABELS,
  SUBJECT_REST_DAYS,
  type AutopilotChange,
  type AutopilotOverview,
  type AutopilotSettingKey,
  type Channel,
  type ChannelAutopilot,
  type ChannelPosting,
  type WeekPreview,
} from "@media/schema";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import {
  getRouteApi,
  Link,
  Outlet,
  useBlocker,
  useNavigate,
} from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { useApi } from "./api.js";
import {
  Card,
  count,
  modeName,
  Note,
  Stepper,
  useAutopilot,
  WeekBar,
} from "./autopilot-parts.js";
import { StopButton } from "./autopilot-stop.js";
import type { Tab } from "./channel-draft.js";
import { Problems } from "./channel-form.js";
import { ChannelGone, isGone } from "./channel-gone.js";
import { Icon, type IconName } from "./icons.js";
import { useKeys } from "./keys.js";
import { AGENT_LABELS, sourceName } from "./labels.js";
import { usePosting } from "./posting.js";
import { useIsSample } from "./sample.js";
import { useSettled } from "./search.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead, useUi } from "./ui.js";
import "./autopilot-channel.css";

// The Autopilot of one channel (PRD FR-AP-1, FR-AP-6): its mode, every setting,
// and what the week would be. Nothing holds until the owner saves it.

const route = getRouteApi("/autopilot/$channelId");

interface Draft {
  mode: AutopilotMode;
  settings: AutopilotSettings;
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

interface Shared {
  channel: Channel;
  own: ChannelAutopilot;
  posting: ChannelPosting;
  overview: AutopilotOverview;
  draft: Draft;
  dirty: boolean;
  /** What is wrong with a list the owner typed. */
  wrong: boolean;
  edit: (settings: Partial<AutopilotSettings>) => void;
  setMode: (mode: AutopilotMode) => void;
  /** One setting as the mode, or the default, has it. */
  putBack: (k: AutopilotSettingKey) => void;
  /** Counts what replaced the draft, so that a text field starts anew. */
  round: number;
  discard: () => void;
  /** The draft, and whether it is on; resolves once it is stored. */
  save: (change?: Pick<AutopilotChange, "on"> & { byHand?: true }) => void;
  /** Kept, then on to another page of this channel. */
  leaveTo: (tab: Tab) => void;
  pending: boolean;
  error: Error | null;
  week: { data: WeekPreview | undefined; error: Error | null; old: boolean };
}
const SharedContext = createContext<Shared | null>(null);
export function useDraft(): Shared {
  const shared = useContext(SharedContext);
  if (!shared) throw new Error("useDraft needs the <AutopilotChannelPage>");
  return shared;
}

export function AutopilotChannelPage() {
  const api = useApi();
  const { channelId } = route.useParams();
  const channel = useQuery({
    queryKey: ["channel", channelId],
    queryFn: () => api.channel(channelId),
  });
  const { overview, of } = useAutopilot();
  const posting = usePosting();
  const sample = useIsSample(channelId);
  const own = of(channelId);
  const its = posting.of(channelId);
  if (isGone(channel.error)) return <ChannelGone title="Autopilot" />;
  if (channel.data && (sample || channel.data.archivedAt))
    return (
      <section>
        <PageHead title={`Autopilot for ${channel.data.name}`} />
        <EmptyState
          icon="bolt"
          title={
            sample
              ? "The sample channel makes no videos."
              : "This channel is archived."
          }
          action={
            <Link
              className="btn primary"
              to="/channels/$channelId"
              params={{ channelId }}
            >
              Open the channel
            </Link>
          }
        >
          {sample
            ? "Choose a channel of your own."
            : "Restore it first. Its settings are kept."}
        </EmptyState>
      </section>
    );
  if (!channel.data || !own || !its || !overview.data)
    return (
      <section>
        <PageHead title="Autopilot" />
        <QueryState
          pending={
            channel.isPending ||
            overview.isPending ||
            posting.overview.isPending ||
            // A channel made a moment ago is not in what was read before.
            overview.isFetching ||
            posting.overview.isFetching
          }
          shape="channel"
          error={channel.error ?? overview.error ?? posting.overview.error}
          retry={() => {
            void channel.refetch();
            void overview.refetch();
            void posting.overview.refetch();
          }}
        />
      </section>
    );
  return (
    <Drafted
      key={channelId}
      channel={channel.data}
      own={own}
      posting={its}
      overview={overview.data}
    />
  );
}

function Drafted({
  channel,
  own,
  posting,
  overview,
}: Pick<Shared, "channel" | "own" | "posting" | "overview">) {
  const api = useApi();
  const { id, name } = channel;
  const { toast, confirm } = useUi();
  const navigate = useNavigate();
  const { saved: store } = useAutopilot();
  const saved: Draft = { mode: own.mode, settings: own.settings };
  const [changed, setChanged] = useState<Draft>();
  const [round, setRound] = useState(0);
  /** The owner agreed to go, or nothing is lost. */
  const leaving = useRef(false);
  const draft = changed ?? saved;
  const dirty = !same(draft, saved);
  const wrong = !AutopilotSettings.safeParse(draft.settings).success;

  const settled = useSettled(JSON.stringify(draft));
  const week = useQuery({
    queryKey: ["autopilot", "week", id, settled],
    queryFn: () => {
      const { mode, settings } = JSON.parse(settled) as Draft;
      return api.autopilotWeek(id, { change: { on: true, mode, settings } });
    },
    enabled: !wrong,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });

  const reset = () => {
    setChanged(undefined);
    setRound((n) => n + 1);
  };
  const put = useMutation({
    mutationFn: (change: AutopilotChange) => api.changeAutopilot(id, change),
  });
  const write = (change: AutopilotChange, then: () => void) => {
    if (wrong || put.isPending) return;
    put.mutate(change, {
      onSuccess: (now) => {
        store(now);
        reset();
        then();
      },
    });
  };
  const save: Shared["save"] = ({ on, byHand } = {}) => {
    const settings = { ...draft.settings, ...(byHand && { byHand }) };
    write(
      { ...(on !== undefined && { on }), mode: draft.mode, settings },
      () => {
        toast(
          on
            ? {
                text: `Autopilot is on for ${name}`,
                detail: `“${modeName(draft.mode)}”. It plans the coming hours now`,
              }
            : {
                text: "Saved.",
                detail: own.on
                  ? "It counts from the next video"
                  : "Nothing starts until you switch it on",
              },
        );
        // What it does from now on is on its daily view.
        if (on) {
          leaving.current = true;
          void navigate({ to: "/autopilot" });
        }
      },
    );
  };
  useKeys({ "mod+s": () => dirty && save() });
  const path = `/autopilot/${id}`;
  useBlocker({
    shouldBlockFn: async ({ next }) =>
      !leaving.current &&
      // The week and the settings share the draft.
      next.pathname !== path &&
      next.pathname !== `${path}/week` &&
      !(await confirm({
        title: "Leave without saving?",
        body: `Your changes to the Autopilot of ${name} are lost.`,
        confirm: "Leave",
        danger: true,
      })),
    enableBeforeUnload: dirty,
    disabled: !dirty,
  });
  const leaveTo = (tab: Tab) => {
    const go = () => {
      leaving.current = true;
      void navigate({
        to: "/channels/$channelId",
        params: { channelId: id },
        search: { tab },
      });
    };
    if (dirty) write({ mode: draft.mode, settings: draft.settings }, go);
    else go();
  };
  return (
    <SharedContext
      value={{
        channel,
        own,
        posting,
        overview,
        draft,
        dirty,
        wrong,
        edit: (settings) => {
          put.reset();
          setChanged({
            ...draft,
            settings: { ...draft.settings, ...settings },
          });
        },
        putBack: (k) => {
          setChanged({
            ...draft,
            settings: { ...draft.settings, [k]: defaultOf(draft.mode, k) },
          });
          setRound((n) => n + 1);
        },
        setMode: (mode) => {
          put.reset();
          setChanged({
            mode,
            settings: { ...draft.settings, ...AUTOPILOT_PRESETS[mode] },
          });
        },
        round,
        discard: () => {
          put.reset();
          reset();
        },
        save,
        leaveTo,
        pending: put.isPending,
        error: put.error,
        week: {
          data: week.data,
          error: week.error,
          old: week.isPlaceholderData || settled !== JSON.stringify(draft),
        },
      }}
    >
      <Outlet />
    </SharedContext>
  );
}

const ToDailyView = () => (
  <Link className="btn sm" to="/autopilot">
    Open the Autopilot
  </Link>
);

/** What the page says of itself while something holds the whole channel. */
export function HeldNote() {
  const { own, overview } = useDraft();
  if (overview.stop.at || own.stoppedAt)
    return (
      <Note
        tone="bad"
        icon="pause"
        title="It is stopped by you"
        actions={
          overview.stop.at ? <StopButton className="sm" /> : <ToDailyView />
        }
      >
        {overview.stop.at ? "Everything is stopped" : "This channel is stopped"}
        . Nothing is searched, made or posted until you let it go on, whatever
        is set here.
      </Note>
    );
  if (own.on && own.pausedAt)
    return (
      <Note
        tone="warn"
        icon="alert"
        title={`It paused itself: ${own.failures} failures in a row`}
        actions={<ToDailyView />}
      >
        It starts nothing new until you let it go on.
      </Note>
    );
  return null;
}

/** Full auto works only while this Mac is awake (never preselected). */
export function AwakeNote() {
  const {
    draft: { settings: s },
    edit,
  } = useDraft();
  if (s.before === "yes") return null;
  return (
    <Note
      tone="warn"
      icon="moon"
      title="This Mac has to be awake at the posting hour"
      actions={
        <button
          type="button"
          className="btn sm"
          onClick={() => edit({ before: "yes" })}
        >
          Wait for my yes
        </button>
      }
    >
      Instagram takes a video only at its hour. If the Mac sleeps, the video
      goes out late, or the Studio asks you. Until it runs on a machine that is
      always on, “Waits for your yes” is the safer choice.{" "}
      {s.gentle > 0
        ? `The first ${count(s.gentle, "video")} of this channel still ${s.gentle === 1 ? "waits" : "wait"} for your yes.`
        : "You switched off that the first videos wait for your yes."}
    </Note>
  );
}

const MODES: Record<
  AutopilotMode,
  { line: string; does: (notice: number) => [mine: boolean, text: string][] }
> = {
  ask: {
    line: "It suggests. You decide at the three moments that count.",
    does: () => [
      [true, "You pick the topic, from its best three"],
      [true, "You read the script before the video is made"],
      [true, "You watch the finished video and say yes"],
    ],
  },
  show: {
    line: "It finds and makes the videos. Nothing goes out without your yes.",
    does: () => [
      [false, "It picks the topic"],
      [false, "It makes the video in the night before"],
      [true, "You watch the finished video and say yes"],
    ],
  },
  full: {
    line: "It finds, makes and posts. You can stop each video before it goes out.",
    does: (notice) => [
      [false, "It picks the topic"],
      [false, "It makes the video in the night before"],
      [
        false,
        `It tells you ${count(notice, "hour")} before, then posts it. This Mac has to be awake`,
      ],
    ],
  },
};

/** Real radio buttons under the cards: the arrow keys and a screen reader know them. */
function Modes() {
  const { draft, setMode, posting } = useDraft();
  const id = useId();
  return (
    <fieldset className="ap-modes">
      <legend className="sr-only">Mode</legend>
      {AutopilotMode.options.map((mode) => {
        const { line, does } = MODES[mode];
        const on = draft.mode === mode;
        return (
          <label key={mode} className={on ? "ap-mode on" : "ap-mode"}>
            <input
              type="radio"
              className="sr-only"
              name="mode"
              value={mode}
              checked={on}
              aria-labelledby={`${id}-${mode}`}
              aria-describedby={`${id}-${mode}-line`}
              onChange={() => setMode(mode)}
            />
            <b id={`${id}-${mode}`}>
              {modeName(mode)}
              {on && <Icon name="check" size={16} />}
            </b>
            <span className="ap-mode-text" id={`${id}-${mode}-line`}>
              <span>{line}</span>
              {does(posting.noticeHours).map(([mine, text]) => (
                <span key={text} className={mine ? "me" : ""}>
                  <Icon name={mine ? "hand" : "bolt"} size={12} />
                  {text}
                </span>
              ))}
              {mode === "show" && <em>Recommended to begin with</em>}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** `Mon, Wed, Fri at 18:00`. */
const hoursText = ({ hours }: ChannelPosting) =>
  hours
    .map(
      (h) =>
        `${h.days.length === 7 ? "Every day" : h.days.map((d) => DAYS[d - 1]).join(", ")} at ${h.time}`,
    )
    .join("; ") || "No posting hour yet";

export const BEFORE = {
  yes: "Waits for your yes",
  stop: "Posts unless you press Stop",
  nothing: "Posts without asking",
} as const;
const CHECK = {
  ask: "Ask me",
  again: "Repair it once, then ask me",
  leave: "Repair it once, then leave it out",
} as const;
const GATES = [
  ["script", "The script", "Before the expensive part starts."],
  ["storyboard", "The storyboard", "The scenes, before they are drawn."],
  ["voice", "The voice", "The spoken text, before the film is made."],
  ["thumbnail", "The thumbnail", "One of three; otherwise the Studio picks."],
] as const;

/** The steps of a video that stop for the owner with these settings. */
export function gatesOf(s: AutopilotSettings): string[] {
  const modes = autopilotModes(s);
  return STEP_KINDS.filter((k) => modes[k] === "manual").map((k) =>
    STEP_LABELS[k].toLowerCase(),
  );
}
export const waitsFor = (s: AutopilotSettings): string[] => [
  ...(s.topic === "me" ? ["topic"] : []),
  ...gatesOf(s),
  ...(s.before === "yes" ? ["finished video"] : []),
];

const defaultOf = <K extends AutopilotSettingKey>(mode: AutopilotMode, k: K) =>
  ({ ...AUTOPILOT_DEFAULTS, ...AUTOPILOT_PRESETS[mode] })[k];

/** For a button that is gone once it is pressed: the focus goes on beside it. */
const focusFirst = (within: Element | null, what: string) =>
  within?.querySelector<HTMLElement>(what)?.focus();

/** One setting: what it does, whether the owner changed it, and the way back. */
function Row({
  k,
  title,
  note,
  wide = false,
  children,
}: {
  /** Absent: it is set somewhere else. */
  k?: AutopilotSettingKey;
  title: string;
  note?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  const {
    draft: { mode, settings },
    putBack,
  } = useDraft();
  const changed = k !== undefined && !same(settings[k], defaultOf(mode, k));
  return (
    <div className={wide ? "ap-set wide" : "ap-set"}>
      <div>
        <b>{title}</b>
        {changed && (
          <span className="ap-changed">
            Changed by you
            <button
              type="button"
              aria-label={`Put back: ${title}`}
              onClick={(e) => {
                const row = e.currentTarget.closest(".ap-set");
                flushSync(() => putBack(k));
                focusFirst(row, "select, input, textarea, button");
              }}
            >
              Put back
            </button>
          </span>
        )}
        {note && <small>{note}</small>}
      </div>
      {children}
    </div>
  );
}

/** What a setting of the channel is now, and where it is changed. */
function Elsewhere({
  value,
  tab,
  what,
}: {
  value: string;
  tab: Tab;
  what: string;
}) {
  const { channel } = useDraft();
  return (
    <div className="ap-elsewhere">
      <span>{value}</span>
      <Link
        className="btn sm"
        to="/channels/$channelId"
        params={{ channelId: channel.id }}
        search={{ tab }}
        aria-label={`Change ${what}`}
      >
        Change
      </Link>
    </div>
  );
}

function Pick<K extends AutopilotSettingKey>({
  k,
  label,
  options,
}: {
  k: K;
  label: string;
  options: readonly (readonly [AutopilotSettings[K] & string, string])[];
}) {
  const { draft, edit } = useDraft();
  return (
    <select
      name={k}
      aria-label={label}
      value={draft.settings[k] as string}
      onChange={(e) => edit({ [k]: e.target.value })}
    >
      {options.map(([value, text]) => (
        <option key={value} value={value}>
          {text}
        </option>
      ))}
    </select>
  );
}

type Flag = {
  [K in AutopilotSettingKey]: AutopilotSettings[K] extends boolean ? K : never;
}[AutopilotSettingKey];
function Toggle({ k, label }: { k: Flag; label: string }) {
  const { draft, edit } = useDraft();
  const on = draft.settings[k];
  return (
    <button
      type="button"
      role="switch"
      name={k}
      className="switch"
      aria-label={label}
      aria-checked={on}
      onClick={() => edit({ [k]: !on })}
    />
  );
}

type Amount = "floor" | "maxPerWeek" | "reserve" | "gentle";
function Amounts({
  k,
  label,
  text,
  step = 1,
}: {
  k: Amount;
  label: string;
  text: string;
  step?: number;
}) {
  const { draft, edit } = useDraft();
  return (
    <Stepper
      label={label}
      text={text}
      value={draft.settings[k]}
      range={AUTOPILOT_RANGES[k]}
      step={step}
      onChange={(n) => edit({ [k]: n })}
    />
  );
}

/** Several short texts in one field. What is typed stays as it is typed. */
function Texts({
  k,
  label,
  lines = false,
  placeholder,
}: {
  k: "ideas" | "never";
  label: string;
  /** One on each line; else with a comma between them. */
  lines?: boolean;
  placeholder?: string;
}) {
  const { draft, edit } = useDraft();
  const [text, setText] = useState(draft.settings[k].join(lines ? "\n" : ", "));
  const read = AutopilotSettings.shape[k].safeParse(draft.settings[k]);
  const change = (value: string) => {
    setText(value);
    const all = value
      .split(lines ? "\n" : /[,\n]/)
      .map((t) => t.trim())
      .filter(Boolean);
    const fits = AutopilotSettings.shape[k].safeParse(all);
    edit({ [k]: fits.success ? fits.data : all });
  };
  const props = {
    className: "input",
    name: k,
    "aria-label": label,
    "aria-invalid": !read.success || undefined,
    placeholder,
    value: text,
  };
  return (
    <div className="ap-texts">
      {lines ? (
        <textarea
          {...props}
          rows={Math.min(6, Math.max(2, text.split("\n").length))}
          onChange={(e) => change(e.target.value)}
        />
      ) : (
        <input {...props} onChange={(e) => change(e.target.value)} />
      )}
      {!read.success && (
        <p className="error" role="alert">
          {k === "ideas"
            ? "At most 50 ideas, each of at most 200 characters."
            : "At most 100 entries, each of at most 60 characters."}
        </p>
      )}
    </div>
  );
}

function Group({
  icon,
  title,
  says,
  children,
}: {
  icon: IconName;
  title: string;
  says: string;
  children: ReactNode;
}) {
  return (
    <details>
      <summary>
        <Icon name={icon} />
        <b>{title}</b>
        <span>{says}</span>
        <Icon name="chevron" size={14} />
      </summary>
      <div className="ap-group">{children}</div>
    </details>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function Settings() {
  const {
    channel: { topicSources, agentOrder },
    posting,
    overview,
    draft: { mode, settings: s },
    edit,
    round,
  } = useDraft();
  const changed = changedFromMode(mode, s);
  const waits = waitsFor(s);
  const [first, second] = agentOrder;
  return (
    <Card
      title="Every setting"
      className="ap-settings"
      bare
      actions={
        changed.length > 0 && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={(e) => {
              const card = e.currentTarget.closest(".ap-settings");
              flushSync(() => edit(AUTOPILOT_PRESETS[mode]));
              focusFirst(card, "summary");
            }}
          >
            Undo my {count(changed.length, "change")}
            <span className="ap-wide"> to the mode</span>
          </button>
        )
      }
    >
      <Group
        icon="radar"
        title="Topics"
        says={`${count(topicSources.length, "source")}, ${s.floor} points or more`}
      >
        <Row title="Where it looks" note="Once a day, in the morning." wide>
          <Elsewhere
            value={
              topicSources.map(sourceName).join(", ") ||
              "Nowhere yet: it has only your own ideas"
            }
            tab="sources"
            what="where it looks"
          />
        </Row>
        <Row
          title="Your own ideas first"
          note="One on each line. They are used before anything it finds."
          wide
        >
          <Texts
            key={round}
            k="ideas"
            label="Your own ideas"
            lines
            placeholder="For example: Why the sky is dark at night"
          />
        </Row>
        <Row
          k="floor"
          title="Good enough from"
          note="Each idea gets 0 to 100 points for how well it fits the channel. Under this, the hour rather stays empty."
        >
          <Amounts
            k="floor"
            label="points"
            text={`${s.floor} points`}
            step={5}
          />
        </Row>
        <Row
          k="never"
          title="Never about"
          note="Words with a comma between them."
          wide
        >
          <Texts key={round} k="never" label="Never about" />
        </Row>
        <Row
          k="variety"
          title="Keep the subjects varied"
          note={`Not two videos of the same kind in a row, and never the same subject within ${SUBJECT_REST_DAYS} days.`}
        >
          <Toggle k="variety" label="Keep the subjects varied" />
        </Row>
      </Group>
      <Group icon="calendar" title="Rhythm" says={hoursText(posting)}>
        <Row
          title="Posting hours"
          note={`The same as in the Posting tab, in the time of ${posting.timeZone.replaceAll("_", " ")}.`}
        >
          <Elsewhere
            value={hoursText(posting)}
            tab="posting"
            what="the posting hours"
          />
        </Row>
        <Row
          k="maxPerWeek"
          title="At most"
          note="Also when more hours are free."
        >
          <Amounts
            k="maxPerWeek"
            label="videos a week"
            text={`${s.maxPerWeek} a week`}
          />
        </Row>
        <Row
          k="make"
          title="When it makes them"
          note="By night the AI limits are free for you by day."
        >
          <Pick
            k="make"
            label="When it makes them"
            options={[
              ["night", "In the night before"],
              ["day", "In the morning of that day"],
              ["now", "As soon as there is a topic"],
            ]}
          />
        </Row>
        <Row
          k="reserve"
          title="Finished videos in reserve"
          note={
            s.reserve
              ? "The next hours get their videos early. That uses AI limits now, and a video can get old."
              : "None. If something goes wrong, that hour stays empty."
          }
        >
          <Amounts
            k="reserve"
            label="videos in reserve"
            text={s.reserve ? String(s.reserve) : "None"}
          />
        </Row>
      </Group>
      <Group
        icon="hand"
        title="What waits for you"
        says={capital(waits.join(", ")) || "Nothing"}
      >
        <Row k="topic" title="The topic">
          <Pick
            k="topic"
            label="The topic"
            options={[
              ["me", "I pick from the best three"],
              ["studio", "The Studio picks"],
            ]}
          />
        </Row>
        {GATES.map(([k, title, note]) => (
          <Row key={k} k={k} title={title} note={note}>
            <Toggle k={k} label={`${title} waits for me`} />
          </Row>
        ))}
      </Group>
      <Group icon="send" title="Before it goes out" says={BEFORE[s.before]}>
        <Row
          k="before"
          title="A finished video"
          note="“Waits for your yes” is best until the Studio runs on a machine that is always on."
        >
          <Pick
            k="before"
            label="A finished video"
            options={Object.entries(BEFORE) as [keyof typeof BEFORE, string][]}
          />
        </Row>
        {s.before === "stop" && (
          <Row title="It tells you" note="Long enough to look at it.">
            <Elsewhere
              value={`${count(posting.noticeHours, "hour")} before`}
              tab="posting"
              what="when it tells you"
            />
          </Row>
        )}
        {s.before !== "yes" && (
          <Row
            k="gentle"
            title="Start gently"
            note={
              s.gentle
                ? `The first ${count(s.gentle, "video")} of this channel still ${s.gentle === 1 ? "waits" : "wait"} for your yes.`
                : "Off: even the first video goes out by itself."
            }
          >
            <Amounts
              k="gentle"
              label="first videos that wait"
              text={s.gentle ? `First ${s.gentle}` : "Off"}
            />
          </Row>
        )}
        <Row title="When the hour was missed" note="After that it asks you.">
          <Elsewhere
            value={`Post up to ${count(posting.lateHours, "hour")} late`}
            tab="posting"
            what="how late it may post"
          />
        </Row>
        <Row
          title="I post by hand"
          note="It makes the videos without an account too, and you post them."
        >
          <Toggle k="byHand" label="I post by hand" />
        </Row>
      </Group>
      <Group
        icon="alert"
        title="When something is wrong"
        says={
          {
            ask: "Asks you",
            again: "Repairs once, then asks",
            leave: "Repairs once, then leaves it out",
          }[s.check]
        }
      >
        <Row
          k="check"
          title="The check finds a fault"
          note="For example a cut word, or a sound that is too loud."
        >
          <Pick
            k="check"
            label="The check finds a fault"
            options={Object.entries(CHECK) as [keyof typeof CHECK, string][]}
          />
        </Row>
        <Row
          k="sensitive"
          title="A sensitive topic"
          note="Death and disaster, health, money advice, law, politics, accusations, children. It never goes out without your yes; that cannot be switched off."
        >
          <Pick
            k="sensitive"
            label="A sensitive topic"
            options={[
              ["ask", "Ask me"],
              ["leave", "Leave it out"],
            ]}
          />
        </Row>
      </Group>
      <Group
        icon="cpu"
        title="AI limits"
        says={first ? `${AGENT_LABELS[first]} first` : ""}
      >
        <Row title="Works first" note="Claude uses less of its limits.">
          <Elsewhere
            value={first ? AGENT_LABELS[first] : ""}
            tab="pipeline"
            what="which AI works first"
          />
        </Row>
        <Row
          title="When it is used up"
          note="In the middle of a video. Nothing is ever bought."
        >
          <span className="ap-value">
            {second
              ? `Takes ${AGENT_LABELS[second]}, then waits`
              : "Waits until it is back"}
          </span>
        </Row>
        <Row
          title="Share of the week"
          note={`One line for all channels: ${overview.forAll.weekShare} %.`}
        >
          <Link className="btn sm" to="/autopilot/guardrails">
            Change it
          </Link>
        </Row>
      </Group>
      <Group
        icon="bell"
        title="Messages"
        says={
          {
            need: "When it needs you",
            day: "When it needs you, and once a day",
            all: "About every step",
          }[s.messages]
        }
      >
        <Row
          k="messages"
          title="In Telegram"
          note="Guardrails always tell you."
        >
          <Pick
            k="messages"
            label="In Telegram"
            options={[
              ["need", "When it needs me"],
              ["day", "That, and a summary once a day"],
              ["all", "About every video and post"],
            ]}
          />
        </Row>
        <Row
          k="quiet"
          title="Quiet at night"
          note={`Nothing between ${QUIET_HOURS.from} and ${QUIET_HOURS.to}; it waits until the morning.`}
        >
          <Toggle k="quiet" label="Quiet at night" />
        </Row>
      </Group>
    </Card>
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;
/** What the week needs of the AI that works first. */
export function Cost() {
  const { week } = useDraft();
  if (!week.data)
    return week.error ? (
      <Problems error={week.error} />
    ) : (
      <p className="muted">Looking at the week…</p>
    );
  const { videos, ai, weekShare } = week.data;
  const [first] = ai;
  if (!first) return null;
  const name = AGENT_LABELS[first.agent];
  const needs = `about ${round1(first.weekForVideos)} points of ${name}’s week`;
  return (
    <div className="ap-cost" aria-busy={week.old}>
      <p>
        <b>{count(videos, "new video")}</b> <span>{needs}</span>
      </p>
      <WeekBar
        label={`${first.used === null ? "" : `${round1(first.used)} percent of ${name}’s week used, `}${needs}, your line at ${weekShare}`}
        used={first.used ?? 0}
        add={first.weekForVideos}
        line={weekShare}
      />
      <p className="hint">
        {first.used === null
          ? `How full ${name}’s week is now is not known yet; it is read before a video starts.`
          : `Used now: ${round1(first.used)} of 100.`}{" "}
        The line at {weekShare} is where the Studio stops starting videos. One
        video takes about {round1(first.fiveHours)} points of {name}’s 5 hours
        and {round1(first.week)} of its week. A repair or a second try costs
        more.
      </p>
    </div>
  );
}

export function SaveBar() {
  const { own, dirty, wrong, pending, error, discard, save } = useDraft();
  if (!dirty) return null;
  return (
    <div className="savebar" role="region" aria-label="Unsaved changes">
      <Problems error={error} />
      <p>
        Not saved yet.{" "}
        {own.on
          ? "Videos already made keep their hour."
          : "Switching it on saves it too."}
      </p>
      <button
        type="button"
        className="btn ghost"
        disabled={pending}
        onClick={discard}
      >
        Discard
      </button>
      <button
        type="button"
        className="btn primary"
        disabled={pending || wrong}
        onClick={() => save()}
      >
        Save
      </button>
    </div>
  );
}

export function AutopilotSettingsPage() {
  const api = useApi();
  const { toast } = useUi();
  const { saved } = useAutopilot();
  const { channel, own, draft, week } = useDraft();
  const { settings: s } = draft;
  const { id, name } = channel;
  const turn = useMutation({
    mutationFn: (on: boolean) => api.changeAutopilot(id, { on }),
    onSuccess: (now, on) => {
      saved(now);
      toast({
        text: `Autopilot is ${on ? "on" : "off"} for ${name}`,
        ...(!on && {
          detail: "Finished videos are kept, but don’t go out by themselves",
          action: { label: "Undo", run: () => turn.mutate(true) },
        }),
      });
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The Autopilot did not change",
        detail: error.message,
      }),
  });
  const waits = waitsFor(s);
  const videos = week.data?.videos;
  const sums: [IconName, string][] = [
    [
      "radar",
      s.topic === "me" ? "You pick each topic" : "It picks the topics itself",
    ],
    [
      "film",
      videos === undefined
        ? "The next 7 days: not known yet"
        : `${count(videos, "new video")} in the next 7 days`,
    ],
    [
      "hand",
      waits.length
        ? `Waits for you: ${waits.join(", ")}`
        : "No step waits for you",
    ],
    ["send", BEFORE[s.before]],
    ["layers", s.reserve ? `${s.reserve} in reserve` : "Nothing in reserve"],
  ];
  return (
    <section className="ap">
      <PageHead
        title={`Autopilot for ${name}`}
        actions={
          own.on && (
            <button
              type="button"
              className="btn"
              disabled={turn.isPending}
              onClick={() => turn.mutate(false)}
            >
              <Icon name="pause" size={13} />
              Switch it off
            </button>
          )
        }
      >
        {own.on
          ? `On, with “${modeName(own.mode)}”.`
          : "Off. Choose how much it may do alone. You see the week before you switch it on."}
      </PageHead>
      <HeldNote />
      <Modes />
      <div className="ap-cols">
        <div>
          <AwakeNote />
          <Settings />
        </div>
        <div>
          <Card title="With these settings" className="ap-sum">
            <ul>
              {sums.map(([icon, text]) => (
                <li key={icon}>
                  <Icon name={icon} size={14} />
                  <span>{text}</span>
                </li>
              ))}
            </ul>
            <Cost />
            <div className="ap-buttons">
              <Link
                className={own.on ? "btn" : "btn primary"}
                to="/autopilot/$channelId/week"
                params={{ channelId: id }}
              >
                <Icon name="calendar" size={13} />
                See the week
              </Link>
            </div>
          </Card>
        </div>
      </div>
      <SaveBar />
    </section>
  );
}
