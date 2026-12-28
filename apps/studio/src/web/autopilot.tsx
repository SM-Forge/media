import {
  STEP_LABELS,
  type AutopilotDay,
  type AutopilotForAll,
  type AutopilotNote,
  type AutopilotNoteKind,
  type AutopilotOverview,
  type AutopilotStep,
  type ChannelSummary,
  type ComingHour,
  type Decision,
  type DecisionQuery,
} from "@media/schema";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useApi } from "./api.js";
import {
  Card,
  count,
  modeName,
  Note,
  useAutopilot,
  WeekBar,
} from "./autopilot-parts.js";
import { StopButton, useStop } from "./autopilot-stop.js";
import {
  GiveSheet,
  leaveEmpty,
  makeIt,
  TopicAsk,
  TopicsSheet,
  useAnswer,
  useDay,
} from "./autopilot-topics.js";
import { addDays, dayOf, timeOf } from "./calendar-week.js";
import { Icon, type IconName } from "./icons.js";
import { REFRESH_MS, useNow } from "./live.js";
import {
  dayAndTime,
  names,
  useAnswers,
  useWaitingForYes,
  Waiting,
  YesButtons,
} from "./one-yes.js";
import { Sheet } from "./sheet.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead, Segmented } from "./ui.js";
import { ChannelTag, Poster } from "./video-parts.js";
import "./autopilot.css";

// The Autopilot's daily view (PRD FR-AP-8): what it does, what waits for the
// owner, what comes, what it left out and why.

type Channels = readonly ChannelSummary[];
const channelIn = (channels: Channels, id: string | null) =>
  channels.find((c) => c.id === id);

const HEAD = new Intl.DateTimeFormat("en-GB", {
  weekday: "long",
  day: "numeric",
  month: "long",
});
const SHORT = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
});

/* ── What stopped it ── */

const NOTE_ICONS: Record<AutopilotNoteKind, IconName> = {
  paused: "alert",
  film: "film",
  sources: "book",
  no_topic: "radar",
  sensitive: "hand",
  limits: "clock",
  week_share: "cpu",
  account: "person",
  asleep: "moon",
};
const MOST_SHARE = 90;

function Failures({
  its,
  onKeep,
  onGoOn,
  onClose,
}: {
  its: AutopilotNote;
  onKeep: () => void;
  onGoOn: () => void;
  onClose: () => void;
}) {
  const after = (run: () => void) => () => {
    run();
    onClose();
  };
  return (
    <Sheet
      title="Three failures in a row"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={after(onKeep)}>
            Keep it paused
          </button>
          <button type="button" className="btn primary" onClick={after(onGoOn)}>
            Let it go on
          </button>
        </>
      }
    >
      <ol className="cands">
        {its.failures.map((f, i) => (
          <li key={i}>
            <i className="points" aria-hidden="true">
              {i + 1}
            </i>
            <span>
              <b>{f.text}</b>
              <small>{f.why}</small>
            </span>
          </li>
        ))}
      </ol>
      <p>
        If it is the same step each time, the fault is probably in the Studio
        and not in the topics. When you let it go on, it counts from zero: after
        three more it pauses again.
      </p>
    </Sheet>
  );
}

/** One guardrail that stopped it: what happened, what it means, what the owner can do. */
function Guard({
  its,
  forAll,
}: {
  its: AutopilotNote;
  forAll: AutopilotForAll;
}) {
  const share = forAll.weekShare;
  const now = useNow(30_000);
  const navigate = useNavigate();
  const { answer, pending } = useAnswer();
  const [sheet, setSheet] = useState<"found" | "give" | "fails" | null>(null);
  const { kind, key, until, channelId, videoId, hour, topics } = its;
  const close = () => setSheet(null);
  const seen = (said: string, detail?: string) =>
    answer({
      run: (api) => api.noteSeen({ key, ...(until && { until }) }),
      said,
      ...(detail && { detail }),
    });
  const button = (label: string, run: () => void, primary = false) => (
    <button
      type="button"
      className={primary ? "btn sm primary" : "btn sm"}
      disabled={pending}
      onClick={run}
    >
      {label}
    </button>
  );
  const keepPaused = () => seen("It stays paused");
  const goOn = () =>
    answer({
      // Its key names the pause this note is about.
      run: (api) =>
        api.endPause(
          channelId!,
          new Date(Number(key.split("/")[1])).toISOString(),
        ),
      said: "It goes on",
      detail: "After three more failures in a row it pauses again",
    });
  const openVideo = (label: string) =>
    button(
      label,
      () =>
        void navigate({
          to: "/videos/$videoId",
          params: { videoId: videoId! },
        }),
      true,
    );
  const actions = () => {
    switch (kind) {
      case "paused":
        return (
          <>
            {button("See the failures", () => setSheet("fails"), true)}
            {button("Let it go on", goOn)}
            {button("Keep it paused", keepPaused)}
          </>
        );
      case "film":
        return (
          <>
            {openVideo("Open the video")}
            {button("Leave it so", () =>
              seen("It is left so", "The video stays in Videos"),
            )}
          </>
        );
      case "sources":
        return (
          <>
            {openVideo("Read both sources")}
            {button("Later", () =>
              seen("It waits for you", "The video stays at this step"),
            )}
          </>
        );
      case "no_topic":
        return (
          <>
            {topics.length > 0 &&
              button("See what it found", () => setSheet("found"), true)}
            {button(
              "Give it a topic",
              () => setSheet("give"),
              topics.length === 0,
            )}
            {button("Leave it empty", () =>
              answer(leaveEmpty(channelId!, hour!, now, null)),
            )}
          </>
        );
      case "sensitive":
        return (
          <>
            {button("Fine", () => seen("It is left out"), true)}
            {topics[0] &&
              button("Make it, and show me first", () =>
                answer({
                  ...makeIt(
                    channelId!,
                    hour!,
                    { ...topics[0]!, seeFirst: true },
                    now,
                    its.instead,
                  ),
                  detail: "It waits for your yes before it goes out",
                }),
              )}
            <Link
              className="btn sm"
              to="/autopilot/$channelId"
              params={{ channelId: channelId! }}
            >
              Change this rule
            </Link>
          </>
        );
      case "limits":
        return button(
          "Fine, wait",
          () => seen("It goes on by itself", "Nothing is lost"),
          true,
        );
      case "week_share": {
        const more = Math.min(MOST_SHARE, share + 10);
        return (
          <>
            {button(
              "Leave it so",
              () => seen("No new video until their week begins again"),
              true,
            )}
            {more > share &&
              button(`Let it use ${more - share} points more`, () =>
                answer({
                  run: (api) =>
                    api.changeAutopilotForAll({
                      weekShare: more,
                      from: forAll,
                    }),
                  said: `Up to ${more} % of an AI’s week`,
                }),
              )}
          </>
        );
      }
      case "account":
        return (
          <>
            <Link
              className="btn sm primary"
              to="/channels/$channelId"
              params={{ channelId: channelId! }}
              search={{ tab: "accounts" }}
            >
              Sign in again
            </Link>
            {button("Make them, I post by hand", () =>
              answer({
                run: (api) =>
                  api.changeAutopilot(channelId!, {
                    settings: { byHand: true },
                  }),
                said: "Videos are made",
                detail: "You get a reminder to post each one",
              }),
            )}
          </>
        );
      case "asleep":
        return button("OK", () => seen("Understood"), true);
    }
  };
  return (
    <>
      <Note
        tone={its.bad ? "bad" : "warn"}
        icon={NOTE_ICONS[kind]}
        title={its.title}
        actions={actions()}
      >
        {its.text}
      </Note>
      {sheet === "found" && (
        <TopicsSheet
          title="What it found"
          topics={topics}
          channelId={channelId!}
          hour={hour!}
          note="Making one of these does not change your rules."
          onClose={close}
        />
      )}
      {sheet === "give" && (
        <GiveSheet
          channelId={channelId!}
          hour={hour!}
          instead={null}
          onClose={close}
        />
      )}
      {sheet === "fails" && (
        <Failures its={its} onKeep={keepPaused} onGoOn={goOn} onClose={close} />
      )}
    </>
  );
}

/** The Stop, said once and above everything. */
function Stopped({ held }: { held: number }) {
  const { postingOnly } = useStop();
  return (
    <Note
      tone="bad"
      icon="pause"
      title={postingOnly ? "All posting is stopped" : "Everything is stopped"}
      actions={<StopButton className="sm" />}
    >
      {postingOnly
        ? "Nothing goes out by itself, on any channel. Videos are still made."
        : `Nothing is searched, made or posted, on any channel.${held ? ` ${count(held, "video")} ${held === 1 ? "waits" : "wait"}, with the steps that are finished.` : ""} What is online stays online.`}
    </Note>
  );
}

/* ── What waits ── */

function StepWaits({
  its,
  channel,
}: {
  its: AutopilotStep;
  channel: ChannelSummary | undefined;
}) {
  const step = STEP_LABELS[its.step].toLowerCase();
  return (
    <li className="need bare">
      <div className="need-text">
        <ChannelTag channel={channel} />
        <b>
          {its.failed
            ? `“${its.title}” stopped at: ${step}`
            : `Look at the ${step} of “${its.title}”`}
        </b>
        <p>
          {its.failed
            ? "It could not be finished by itself. Open it to see why, and to try again."
            : "It goes on once you approve it."}
        </p>
      </div>
      <div className="actions">
        <Link
          className="btn sm primary"
          to="/videos/$videoId"
          params={{ videoId: its.videoId }}
          search={{ step: its.step }}
        >
          Open it
        </Link>
      </div>
    </li>
  );
}

function WaitingCard({
  day,
  channels,
}: {
  day: AutopilotDay;
  channels: Channels;
}) {
  const yes = useWaitingForYes().data ?? [];
  const n = yes.length + day.asks.length + day.steps.length;
  const { stopped } = useStop();
  const next = day.coming.find((c) => c.title !== null);
  return (
    <Card
      title={n ? `Waits for you (${n})` : "Waits for you"}
      bare={n > 0}
      className="needs"
    >
      {n === 0 ? (
        <p className="muted">
          Nothing.
          {!stopped &&
            next?.is === "by_itself" &&
            ` The next video goes out by itself.`}
        </p>
      ) : (
        <ul>
          {yes.map((w) => (
            <Waiting
              key={w.videoId}
              its={w}
              channel={channelIn(channels, w.channelId)}
            />
          ))}
          {day.asks.map((a) => (
            <TopicAsk
              key={`${a.channelId}/${a.hour}`}
              its={a}
              channel={channelIn(channels, a.channelId)}
            />
          ))}
          {day.steps.map((s) => (
            <StepWaits
              key={s.videoId}
              its={s}
              channel={channelIn(channels, s.channelId)}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ── What goes out next ── */

function NextOut({ its, channels }: { its: ComingHour; channels: Channels }) {
  const api = useApi();
  const now = useNow(30_000);
  const { stopped } = useStop();
  const videoId = its.videoId!;
  const answers = useAnswers(videoId);
  const { data: offer } = useQuery({
    queryKey: ["one-yes", videoId],
    queryFn: () => api.oneYes(videoId),
    refetchInterval: REFRESH_MS * 6,
  });
  const channel = channelIn(channels, its.channelId);
  const no = offer?.state === "no";
  const when = dayAndTime(offer?.hour ?? its.hour, now);
  const mine = offer?.platforms.some(
    (p) => p.platform === "instagram" && p.by === "studio",
  );
  return (
    <Card title="Next to go out" bare className="needs">
      <div className="need">
        <Poster
          video={{
            title: its.title!,
            coverAssetId: offer?.coverAssetId ?? null,
            durationMs: offer?.film?.durationMs ?? null,
          }}
          palette={channel?.palette}
          large
        />
        <div className="need-text">
          <ChannelTag channel={channel} />
          <b>{its.title}</b>
          <p>
            {stopped
              ? "On hold. Everything is stopped."
              : no
                ? "Stopped. It does not go out; the video keeps."
                : `${when.replace(/^./, (c) => c.toUpperCase())}${offer && names(offer) ? ` on ${names(offer)}` : ""}, ${its.is === "yes" ? "as you said yes" : "unless you stop it"}.${mine ? " For Instagram, the Studio’s computer has to be awake then." : ""}`}
          </p>
        </div>
        <div className="actions">
          {offer &&
            !stopped &&
            (no
              ? !offer.cannot && (
                  <YesButtons offer={offer} answers={answers} now={now} small />
                )
              : ["approved", "will_tell", "told", "free"].includes(
                  offer.state,
                ) && (
                  <button
                    type="button"
                    className="btn danger sm"
                    disabled={answers.pending}
                    onClick={() => answers.no.mutate()}
                  >
                    <Icon name="stop" size={13} />
                    Stop this video
                  </button>
                ))}
          <Link
            className="btn sm"
            to="/videos/$videoId/yes"
            params={{ videoId }}
          >
            <Icon name="play" size={13} />
            Watch it
          </Link>
        </div>
      </div>
    </Card>
  );
}

/* ── The log ── */

const SORTS: Record<Decision["sort"], [icon: IconName, className: string]> = {
  tell: ["bell", ""],
  pick: ["radar", ""],
  guard: ["hand", "guard"],
  made: ["film", "done"],
  post: ["send", "done"],
  you: ["person", "you"],
};
type Show = "" | NonNullable<DecisionQuery["show"]>;
const SHOWS: readonly (readonly [Show, string])[] = [
  ["", "All"],
  ["videos", "Videos"],
  ["guardrails", "Guardrails"],
];

function dayHeading(at: Date, now: number): string {
  const day = dayOf(at);
  if (day === dayOf(new Date(now))) return "Today";
  const date = HEAD.format(at);
  return day === dayOf(addDays(new Date(now), -1))
    ? `Yesterday, ${date.replace(/^\S+ /, "")}`
    : date;
}

function Log({ channels }: { channels: Channels }) {
  const api = useApi();
  const now = useNow(60_000);
  const [channelId, setChannel] = useState("");
  const [show, setShow] = useState<Show>("");
  const log = useInfiniteQuery({
    queryKey: ["autopilot", "log", channelId, show],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) =>
      api.autopilotLog({
        ...(channelId && { channelId }),
        ...(show && { show }),
        ...(pageParam && { before: pageParam }),
      }),
    getNextPageParam: (page) => page.next,
    refetchInterval: 60_000,
  });
  const days = new Map<string, Decision[]>();
  for (const d of log.data?.pages.flatMap((p) => p.decisions) ?? []) {
    const heading = dayHeading(new Date(d.at), now);
    days.set(heading, [...(days.get(heading) ?? []), d]);
  }
  return (
    <Card title="What it did, and why" bare className="log">
      <div className="logbar">
        <select
          className="input"
          aria-label="Channel"
          value={channelId}
          onChange={(e) => setChannel(e.target.value)}
        >
          <option value="">All channels</option>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <Segmented
          label="Show"
          value={show}
          options={SHOWS}
          onChange={setShow}
        />
      </div>
      {!log.data ? (
        <div className="card-body">
          <QueryState
            pending={!log.error}
            error={log.error}
            retry={() => void log.refetch()}
          />
        </div>
      ) : days.size === 0 ? (
        <p className="log-none">Nothing of this kind yet.</p>
      ) : (
        [...days].map(([heading, its]) => (
          <section key={heading} aria-label={heading}>
            <h3>{heading}</h3>
            <ul>
              {its.map((d) => (
                <li key={d.id} className={SORTS[d.sort][1]}>
                  <time dateTime={d.at} className="mono">
                    {timeOf(new Date(d.at))}
                  </time>
                  <Icon name={SORTS[d.sort][0]} size={14} />
                  <div>
                    <p>{d.text}</p>
                    <small>
                      {d.channelId && (
                        <ChannelTag
                          channel={channelIn(channels, d.channelId)}
                        />
                      )}
                      {d.why}
                    </small>
                  </div>
                  {d.videoId && (
                    <Link
                      className="btn ghost sm"
                      to="/videos/$videoId"
                      params={{ videoId: d.videoId }}
                      aria-label={`Open the video: ${d.text}`}
                    >
                      Open
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      {log.hasNextPage && (
        <div className="log-more">
          <button
            type="button"
            className="btn sm"
            disabled={log.isFetchingNextPage}
            onClick={() => void log.fetchNextPage()}
          >
            Show earlier
          </button>
        </div>
      )}
    </Card>
  );
}

/* ── The channels ── */

function ChannelRow({
  channel,
  its,
  coming,
}: {
  channel: ChannelSummary;
  its: AutopilotOverview["channels"][number] | undefined;
  coming: readonly ComingHour[];
}) {
  const navigate = useNavigate();
  const id = useId();
  const { answer, pending } = useAnswer();
  const on = its?.on ?? false;
  const n = coming.filter(
    (c) => c.channelId === channel.id && c.title !== null && c.is !== "stopped",
  ).length;
  const held = on && (its!.stoppedAt || its!.pausedAt);
  return (
    <li className="chrow">
      <b>
        <ChannelTag channel={channel} />
      </b>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-label={`Autopilot for ${channel.name}`}
        aria-checked={on}
        aria-describedby={id}
        disabled={pending}
        onClick={() =>
          on
            ? answer({
                run: (api) => api.changeAutopilot(channel.id, { on: false }),
                said: `The Autopilot is off for ${channel.name}`,
                detail: "What is finished keeps, but does not go out by itself",
              })
            : void navigate({
                to: "/autopilot/$channelId",
                params: { channelId: channel.id },
              })
        }
      />
      <small id={id}>
        {!on
          ? "Off. You start each video yourself"
          : its!.stoppedAt
            ? "You stopped it. Nothing is made or posted here"
            : its!.pausedAt
              ? "Paused after failures. Nothing new is made here"
              : `${modeName(its!.mode)}${its!.changed.length ? ", with your changes" : ""}. ${count(n, "video")} in the next 7 days`}
      </small>
      {held && (
        <button
          type="button"
          className="btn sm"
          aria-label={`Let ${channel.name} go on`}
          disabled={pending}
          onClick={() =>
            answer({
              run: (api) =>
                its!.stoppedAt
                  ? api.stopChannel(channel.id, false, its!.stoppedAt)
                  : api.endPause(channel.id, its!.pausedAt!),
              said: `${channel.name} goes on`,
            })
          }
        >
          Let it go on
        </button>
      )}
      <Link to="/autopilot/$channelId" params={{ channelId: channel.id }}>
        {on ? "Mode and settings" : "Set it up"}
        <span className="sr-only">: {channel.name}</span>
      </Link>
    </li>
  );
}

const IS: Record<ComingHour["is"], string> = {
  yes: "you said yes",
  needs_yes: "needs your yes",
  by_itself: "goes out by itself",
  ask: "you pick the topic",
  stopped: "stopped by you",
  empty: "",
};

function Coming({
  coming,
  channels,
}: {
  coming: readonly ComingHour[];
  channels: Channels;
}) {
  const { stopped } = useStop();
  return (
    <Card title="Next 7 days" bare={coming.length > 0}>
      {coming.length === 0 ? (
        <p className="muted">No posting hour of a channel that is on.</p>
      ) : (
        <ul className="next-days">
          {coming.map((c) => {
            const at = new Date(c.hour);
            const says =
              stopped && c.title !== null && c.is !== "stopped"
                ? "on hold"
                : IS[c.is];
            const row = [says, c.why].filter(Boolean).join(". ");
            return (
              <li
                key={`${c.channelId}/${c.hour}/${c.videoId}`}
                className={c.title === null ? "none" : ""}
              >
                <time dateTime={c.hour}>
                  <b>{SHORT.format(at)}</b>
                  <span className="mono">{timeOf(at)}</span>
                </time>
                <div>
                  <b>
                    {c.title === null ? (
                      "Stays empty"
                    ) : c.videoId ? (
                      <Link
                        to="/videos/$videoId"
                        params={{ videoId: c.videoId }}
                      >
                        {c.title}
                      </Link>
                    ) : c.is === "ask" ? (
                      `For example: ${c.title}`
                    ) : (
                      c.title
                    )}
                  </b>
                  <small>
                    <ChannelTag channel={channelIn(channels, c.channelId)} />
                    {row && `· ${row}`}
                  </small>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

const AI_NAMES = { "claude-cli": "Claude", "codex-cli": "Codex" } as const;

function Limits({ ai, share }: { ai: AutopilotDay["ai"]; share: number }) {
  const bar = (label: string, used: number | null, line?: number) => (
    <div className="lim" key={label}>
      <span>
        <span>{label}</span>
        <b>{used === null ? "not known now" : `${Math.round(used)} % used`}</b>
      </span>
      <WeekBar
        label={`${label}: ${used === null ? "not known now" : `${Math.round(used)} percent used`}`}
        used={used ?? 0}
        {...(line !== undefined && { line })}
      />
    </div>
  );
  const fits = ai.flatMap(({ agent, fits: n }) =>
    !n ? [] : [`${count(n, "more video")} in ${AI_NAMES[agent]}’s`],
  );
  return (
    <Card
      title="AI limits"
      actions={
        <Link className="btn ghost sm" to="/autopilot/guardrails">
          Change
        </Link>
      }
    >
      {ai.map(({ agent, fiveHours, week }) => [
        bar(`${AI_NAMES[agent]}, 5 hours`, fiveHours),
        bar(`${AI_NAMES[agent]}, week`, week, share),
      ])}
      <p className="hint">
        The line at {share} % is yours: past it no new video starts.
        {fits.length > 0 && ` Room this week for ${fits.join(", ")}.`}
      </p>
    </Card>
  );
}

/* ── The page ── */

export function AutopilotPage() {
  const api = useApi();
  const now = useNow(10_000);
  const { overview } = useAutopilot();
  const day = useDay();
  const { stopped } = useStop();
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  const error = overview.error ?? day.error ?? channels.error;
  if (!overview.data || !day.data || !channels.data)
    return (
      <section>
        <PageHead title="Autopilot">
          What it does, what waits for you, and what comes in the next days.
        </PageHead>
        <QueryState
          pending={!error}
          error={error}
          retry={() => {
            for (const q of [overview, day, channels]) void q.refetch();
          }}
        />
      </section>
    );
  const all = channels.data;
  const { forAll, stop } = overview.data;
  const on = overview.data.channels.filter((c) => c.on).length;
  if (all.length === 0)
    return (
      <section>
        <PageHead title="Autopilot" />
        <EmptyState
          icon="broadcast"
          title="It needs a channel first"
          action={
            <Link className="btn primary" to="/channels/new">
              New channel
            </Link>
          }
        >
          The Autopilot finds topics, makes videos and posts them for a channel,
          as far as you let it.
        </EmptyState>
      </section>
    );
  const next = day.data.coming.find(
    (c) => c.finished && ["by_itself", "yes", "stopped"].includes(c.is),
  );
  const at = new Date(now);
  return (
    <section className="daily">
      <PageHead
        title="Autopilot"
        actions={
          <>
            {!stopped && (
              <Link className="btn" to="/autopilot/guardrails">
                <Icon name="lock" size={13} />
                Guardrails
              </Link>
            )}
            <StopButton />
          </>
        }
      >
        {HEAD.format(at)}, {timeOf(at)}.{" "}
        {stopped
          ? "Stopped."
          : on
            ? `It works for ${count(on, "channel")}.`
            : "It is off on every channel."}
      </PageHead>
      <div className="daily-cols">
        <div>
          {stopped && <Stopped held={stop.held} />}
          {!stopped &&
            day.data.notes.map((n) => (
              <Guard key={n.key} its={n} forAll={forAll} />
            ))}
          <WaitingCard day={day.data} channels={all} />
          {next && <NextOut key={next.videoId} its={next} channels={all} />}
          <Log channels={all} />
        </div>
        <div>
          <Card title="Channels" bare>
            <ul>
              {all.map((c) => (
                <ChannelRow
                  key={c.id}
                  channel={c}
                  its={overview.data.channels.find((o) => o.channelId === c.id)}
                  coming={day.data.coming}
                />
              ))}
            </ul>
          </Card>
          <Coming coming={day.data.coming} channels={all} />
          <Limits ai={day.data.ai} share={forAll.weekShare} />
        </div>
      </div>
    </section>
  );
}
