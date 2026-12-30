import {
  type AutopilotSettings,
  type HourEmpty,
  type HourSeen,
  type TopicLeftOut,
  type WeekHour,
  type WeekPreview,
} from "@media/schema";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { z } from "zod";
import {
  AwakeNote,
  Cost,
  gatesOf,
  HeldNote,
  Moved,
  SaveBar,
  useDraft,
} from "./autopilot-channel.js";
import {
  Card,
  clockOf,
  count,
  earlyStartText,
  modeName,
  Note,
  type Clock,
} from "./autopilot-parts.js";
import {
  GiveSheet,
  leaveEmpty,
  openAgain,
  TopicsSheet,
  useAnswer,
} from "./autopilot-topics.js";
import { Problems } from "./channel-form.js";
import { Icon, type IconName } from "./icons.js";
import { useNow } from "./live.js";
import { Sheet } from "./sheet.js";
import { WARNINGS } from "./topic-estimate.js";
import {
  othersFor,
  PlanSheet,
  PlanState,
  topicOf,
  type PlannedTopic,
} from "./topic-plan.js";
import { PageHead } from "./ui.js";

// The coming week for exactly these settings, before they hold (PRD FR-AP-6).
// Looking at it changes nothing.

type Line = [mine: boolean, icon: IconName, text: string];

function topicLine(h: WeekHour, s: AutopilotSettings, clock: Clock): Line {
  const until = `by ${clock.moment(h.latest)}; without an answer the hour stays empty`;
  const [best] = h.options;
  if (h.chosen) return [false, "hand", "You chose it"];
  if (h.ask && s.topic === "me") return [true, "hand", `You pick it ${until}`];
  const its = h.options.find((o) => o.title === h.topic) ?? best;
  if (h.ask)
    return [
      true,
      "hand",
      its?.unsure
        ? `${its.unsure} If that stays so, it asks you first, ${until}`
        : `A sensitive topic: it asks you first, ${until}`,
    ];
  if (its?.points == null) return [false, "radar", "From your own list"];
  return [false, "radar", `${its.points} points. ${its.why}`];
}

function goesOut(h: WeekHour, s: AutopilotSettings, clock: Clock): Line {
  if (!h.yes)
    return h.tellAt
      ? [
          false,
          "send",
          `Tells you ${clock.moment(h.tellAt)}, goes out at ${clock.time(h.hour)} unless you press Stop`,
        ]
      : [false, "send", `Goes out at ${clock.time(h.hour)} without asking`];
  const why = {
    always: "Goes out only after your yes",
    sensitive: "Goes out only after your yes: a sensitive topic always does",
    promised: "Goes out only after your yes, as you were told",
    first: `Your yes: one of the first ${count(s.gentle, "video")} of this channel`,
    by_hand: "You post it by hand",
    short: "Your yes: there is no time left to tell you before",
  };
  return [true, "check", why[h.yesWhy ?? "always"]];
}

/** What is in the way now, and may pass before the hour. */
function maybe(h: WeekHour): Line | null {
  switch (h.reason) {
    case "limits":
    case "week_share":
      return [true, "clock", "Only if the AI has room again by then"];
    case "daily_maximum":
      return [true, "clock", "Not today: the videos of the day are used up"];
    case "weekly_maximum":
      return [true, "clock", "Next week: this week has its videos"];
    default:
      return null;
  }
}

function linesOf(
  h: WeekHour,
  s: AutopilotSettings,
  clock: Clock,
  on: boolean,
): Line[] {
  const gates = gatesOf(s);
  const early = Date.parse(h.makeAt) <= Date.now() + 60_000;
  const wait = maybe(h);
  return [
    topicLine(h, s, clock),
    [
      false,
      "clapper",
      !early
        ? `Made from ${clock.moment(h.makeAt)} on`
        : h.ask
          ? "Made as soon as you answered"
          : `Made ${on ? "now" : "as soon as it is on"}`,
    ],
    ...earlyStartText(h, clock).map((text): Line => [true, "clock", text]),
    ...(wait ? [wait] : []),
    ...(gates.length
      ? [[true, "eye", `Waits for you at: ${gates.join(", ")}`] as Line]
      : []),
    goesOut(h, s, clock),
  ];
}

const LEFT_OUT: Record<z.infer<typeof TopicLeftOut>, string> = {
  points: "Too few points",
  word: "On your “never about” list",
  alike: "Too much like the video before",
  repeat: "This subject had a video not long ago",
  double: "A better idea is about the same subject",
  made: "There is a video about exactly this",
  sensitive: "A sensitive topic: left out",
  sources: "Its sources contradict each other",
  older: "Not from the latest search",
  removed: "You took it out of the plan",
};

/** Every idea of today, and what the rules say about it. */
function Ideas({
  week,
  clock,
  onClose,
}: {
  week: WeekPreview;
  clock: Clock;
  onClose: () => void;
}) {
  const { channel, draft } = useDraft();
  return (
    <Sheet
      title={`The ideas of ${channel.name}`}
      onClose={onClose}
      actions={
        <button type="button" className="btn primary" onClick={onClose}>
          Close
        </button>
      }
    >
      <p>
        The best first.{" "}
        {draft.settings.topic === "me"
          ? "You pick; these are its suggestions."
          : "It takes the best one that no rule forbids."}
      </p>
      <ul className="ap-ideas">
        {week.ideas.map((t) => {
          const at = week.hours.find((h) => !h.empty && h.topic === t.title);
          return (
            <li key={t.title} className={t.leftOut ? "no" : ""}>
              <i className={at ? "on" : ""}>
                {t.points ?? <Icon name="star" size={12} />}
                {t.points === null && <span className="sr-only">Your own</span>}
              </i>
              <span>
                <b>{t.title}</b>
                <small>
                  {t.leftOut
                    ? t.leftOut === "sensitive" && t.unsure
                      ? `${t.unsure} Left out until then.`
                      : LEFT_OUT[t.leftOut]
                    : `${at ? `For ${clock.weekday(at.hour)}.` : "Kept for later."} ${t.points === null ? "From your own list." : t.why}`}
                </small>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="hint">
        Points say how well an idea fits the channel. Change the rules under
        Topics.
      </p>
    </Sheet>
  );
}

function Plan({ week }: { week: WeekPreview }) {
  const {
    channel,
    own,
    overview,
    dirty,
    week: planned,
    draft: { settings: s },
  } = useDraft();
  const [ideas, setIdeas] = useState(false);
  const [other, setOther] = useState<WeekHour>();
  const [give, setGive] = useState<HourSeen>();
  const [managed, setManaged] = useState<PlannedTopic>();
  const now = useNow(30_000);
  const { answer, pending } = useAnswer();
  /** The owner's answers are about the plan that holds, not about a draft. */
  const live = own.on && !dirty && planned.ready;
  const clock = clockOf(week.timeZone);
  const stays: Partial<Record<z.infer<typeof HourEmpty>, string>> = {
    too_late: "too little time is left to make a video",
    no_topic: week.ideas.some((t) => t.leftOut === "sensitive" && t.unsure)
      ? "the ideas have to be checked first, which the daily search does"
      : week.ideas.length
        ? "no other idea is good enough yet"
        : "it has found no ideas yet",
    daily_maximum: `at most ${count(overview.forAll.dailyMax, "new video")} a day on all channels`,
    weekly_maximum: `at most ${s.maxPerWeek} a week`,
    week_share: `the AI’s week is used up to your line at ${week.weekShare} %`,
    limits: "the AIs are used up until then",
  };
  const rows = [
    ...week.hours.map((h) => ({ at: h.hour, h, t: null })),
    ...week.taken.map((t) => ({ at: t.hour, h: null, t })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  if (!rows.length)
    return (
      <div className="card-body">
        <p>No posting hour in the next 7 days. It makes a video for an hour.</p>
        <div className="ap-buttons">
          <Hours />
        </div>
      </div>
    );
  return (
    <>
      <ul className="ap-week">
        {rows.map(({ at, h, t }) => {
          const none = h ? h.empty !== null : !t.title;
          return (
            <li key={at} className={none ? "none" : ""}>
              <span className="ap-day">
                <b>{clock.day(at)}</b>
                <span className="mono">{clock.time(at)}</span>
              </span>
              <div>
                {t ? (
                  <>
                    <b>
                      {t.title ??
                        (t.left ? "You left it empty" : "Its video is gone")}
                    </b>
                    {t.left && live && (
                      <div className="ap-buttons">
                        <button
                          type="button"
                          className="btn sm"
                          aria-label={`Fill it after all: ${clock.moment(at)}`}
                          disabled={pending}
                          onClick={() => answer(openAgain(channel.id, t))}
                        >
                          Fill it after all
                        </button>
                      </div>
                    )}
                    {t.videoId && (
                      <>
                        <ol>
                          <li>
                            <Icon name="film" size={12} />
                            <span>This hour has its video already</span>
                          </li>
                        </ol>
                        <div className="ap-buttons">
                          <Link
                            className="btn sm"
                            to="/videos/$videoId"
                            params={{ videoId: t.videoId }}
                          >
                            Open it
                          </Link>
                        </div>
                      </>
                    )}
                  </>
                ) : h.empty ? (
                  <>
                    <b>
                      Stays empty:{" "}
                      {stays[h.empty] ?? "it can’t be filled in time"}
                    </b>
                    {h.empty === "no_topic" && live && (
                      <div className="ap-buttons">
                        <button
                          type="button"
                          className="btn sm"
                          aria-label={`Give it a topic: ${clock.moment(at)}`}
                          onClick={() => setGive(h)}
                        >
                          Give it a topic
                        </button>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <b>
                      {h.ask && s.topic === "me"
                        ? `You choose, for example: ${h.topic}`
                        : h.topic}
                    </b>
                    <p className="plan-state">
                      <PlanState hour={h} />
                    </p>
                    <ol>
                      {h.warnings.map((w) => (
                        <li key={w} className="me">
                          <Icon name="alert" size={12} />
                          <span>{WARNINGS[w]}</span>
                        </li>
                      ))}
                      {linesOf(h, s, clock, own.on).map(
                        ([mine, icon, text]) => (
                          <li key={text} className={mine ? "me" : ""}>
                            <Icon name={icon} size={12} />
                            <span>{text}</span>
                          </li>
                        ),
                      )}
                    </ol>
                    <div className="ap-buttons">
                      <button
                        type="button"
                        className="btn sm"
                        aria-label={`Why this one? ${h.topic}`}
                        onClick={() => setIdeas(true)}
                      >
                        {h.ask ? "What else is there?" : "Why this one?"}
                      </button>
                      {live && h.topic !== null && (
                        <button
                          type="button"
                          className="btn sm"
                          aria-haspopup="dialog"
                          aria-label={`Manage ${topicOf(h)!.title}: ${clock.moment(at)}`}
                          onClick={() =>
                            setManaged({
                              ...topicOf(h)!,
                              hour: h.hour,
                            })
                          }
                        >
                          Manage
                        </button>
                      )}
                      {live && (
                        <>
                          <button
                            type="button"
                            className="btn sm"
                            aria-label={`${h.ask ? "Pick the topic" : "Another topic"}: ${clock.moment(at)}`}
                            onClick={() => setOther(h)}
                          >
                            <Icon name={h.ask ? "hand" : "refresh"} size={12} />
                            {h.ask ? "Pick the topic" : "Another topic"}
                          </button>
                          <button
                            type="button"
                            className="btn sm"
                            aria-label={`Leave it empty: ${clock.moment(at)}`}
                            disabled={pending}
                            onClick={() =>
                              answer(leaveEmpty(channel.id, h, now))
                            }
                          >
                            Leave it empty
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="card-note hint">
        In the time of {week.timeZone.replaceAll("_", " ")}. What {channel.name}{" "}
        finds until then can change a topic.
        {!(own.on && !dirty) &&
          ` Another topic for one hour, or an hour left empty: that you can say here once ${own.on ? "your changes are saved" : "it is on"}.`}
      </p>
      {other && (
        <TopicsSheet
          title={other.ask ? "Pick the topic" : "Another topic"}
          topics={othersFor(other)}
          none="Nothing else is good enough now. Give it a topic of your own."
          channelId={channel.id}
          at={other}
          note={`For ${clock.moment(other.hour)}. ${Date.parse(other.makeAt) <= now ? "It is made at once." : `It is made from ${clock.moment(other.makeAt)} on.`}`}
          onOwn={() => {
            setGive(other);
            setOther(undefined);
          }}
          onClose={() => setOther(undefined)}
        />
      )}
      {give && (
        <GiveSheet
          channelId={channel.id}
          at={give}
          onClose={() => setGive(undefined)}
        />
      )}
      {managed && (
        <PlanSheet
          channelId={channel.id}
          topic={managed}
          onClose={() => setManaged(undefined)}
        />
      )}
      {ideas && (
        <Ideas week={week} clock={clock} onClose={() => setIdeas(false)} />
      )}
    </>
  );
}

/** Nothing is saved: a draft waits here for the way back. */
function Hours() {
  const { leaveTo, pending } = useDraft();
  return (
    <button
      type="button"
      className="btn sm"
      disabled={pending}
      onClick={() => leaveTo("posting")}
    >
      Set the posting hours
    </button>
  );
}

function NoAccount({ onClose }: { onClose: () => void }) {
  const { channel, dirty, leaveTo, edit, pending } = useDraft();
  return (
    <Sheet
      title="Where should the videos go?"
      onClose={onClose}
      actions={
        <>
          <button
            type="button"
            className="btn"
            disabled={pending}
            onClick={() => {
              onClose();
              edit({ byHand: true });
            }}
          >
            I post by hand
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={pending}
            onClick={() => {
              onClose();
              leaveTo("accounts");
            }}
          >
            Connect an account
          </button>
        </>
      }
    >
      <p>
        No account is connected to {channel.name}. Without one, the Studio makes
        nothing, so that it does not use your AI limits for nothing.
      </p>
      <p>
        Connect one first.
        {dirty && " Your changes wait here until you are back, not saved yet."}
        Or say that you post by hand: then it makes the videos, and you post
        them. You see the week with that, and then you switch it on.
      </p>
    </Sheet>
  );
}

export function AutopilotWeekPage() {
  const {
    channel: { id, name },
    own,
    posting,
    draft,
    edit,
    leaveTo,
    save,
    pending,
    error,
    wrong,
    dirty,
    moved,
    week,
  } = useDraft();
  const [asking, setAsking] = useState(false);
  const { data } = week;
  /** It would make nothing: no account, and the owner does not post by hand. */
  const nowhere =
    !draft.settings.byHand &&
    (data ? !data.connected : posting.accounts.length === 0);
  return (
    <section className="ap">
      <PageHead
        title={own.on ? "The next 7 days" : "What it will do this week"}
      >
        {name}, “{modeName(draft.mode)}”.{" "}
        {own.on
          ? "Topics can still change until the video is made."
          : "Nothing has started yet. Looking changes nothing."}
      </PageHead>
      <HeldNote />
      <div className="ap-cols">
        <div>
          {data ? (
            <div aria-busy={week.old}>
              <Card title="Its plan" bare>
                <Plan week={data} />
              </Card>
            </div>
          ) : (
            <Card title="Its plan">
              {week.error ? (
                <Problems error={week.error} />
              ) : (
                <p className="muted">Looking at the week…</p>
              )}
            </Card>
          )}
        </div>
        <div>
          {nowhere && (
            <Note
              tone="warn"
              icon="person"
              title="No account is connected"
              actions={
                <>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={pending}
                    onClick={() => leaveTo("accounts")}
                  >
                    Connect an account
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => edit({ byHand: true })}
                  >
                    I post by hand
                  </button>
                </>
              }
            >
              It makes nothing until it can post, or until you say that you post
              by hand.
            </Note>
          )}
          <AwakeNote />
          <Card title="What it costs">
            <Cost />
          </Card>
          <Card title={own.on ? "Settings" : "Ready?"}>
            {own.on ? (
              <p>
                {dirty
                  ? "This is the week with your unsaved settings."
                  : "This is the week with the settings that hold now."}
              </p>
            ) : (
              <p>
                It starts only when you switch it on. You can stop it at any
                moment, with one button on every page.
              </p>
            )}
            {!own.on && <Problems error={error} />}
            {!own.on && <Moved />}
            {!own.on && data && <Problems error={week.error} />}
            {!own.on && week.old && (
              <p className="muted">Looking at the week with these settings…</p>
            )}
            <div className="ap-buttons">
              {!own.on && (
                <button
                  type="button"
                  className="btn primary"
                  // Only the week they see, of exactly these settings.
                  disabled={pending || wrong || !!moved || !week.ready}
                  onClick={() =>
                    nowhere ? setAsking(true) : save({ on: true })
                  }
                >
                  <Icon name="bolt" size={13} />
                  Switch it on for {name}
                </button>
              )}
              <Link
                className="btn"
                to="/autopilot/$channelId"
                params={{ channelId: id }}
              >
                {own.on ? "Change the settings" : "Back to the settings"}
              </Link>
            </div>
          </Card>
        </div>
      </div>
      {own.on && <SaveBar />}
      {asking && <NoAccount onClose={() => setAsking(false)} />}
    </section>
  );
}
