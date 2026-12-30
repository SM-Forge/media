import {
  HOUR_EMPTY_LABELS,
  type SelectionState,
  type TopicLibraryItem,
  type TopicPick,
  type WeekHour,
  type WeekPreview,
} from "@media/schema";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { clockOf, useAutopilot, type Clock } from "./autopilot-parts.js";
import { GiveSheet, TopicsSheet, useAnswer } from "./autopilot-topics.js";
import { useNow } from "./live.js";
import { Sheet } from "./sheet.js";
import { QueryState } from "./status.js";
import { HourEstimate, useWeek } from "./topic-estimate.js";

// The owner's hand on what is planned (V15-11, FR-AP-6, FR-TP-2): one panel for
// a card of the library, a topic's page and an hour of the Autopilot's week.
// Each answer says which decision it saw, so a page of before changes nothing.

export type PlannedTopic = Pick<TopicPick, "title" | "topicId"> & {
  /** The hour it was opened from, where it can have more than one. */
  hour?: string;
};

export const SELECTION_LABELS: Record<SelectionState, string> = {
  provisional: "Provisional: it can still change",
  confirmed: "Confirmed",
  locked: "Locked",
  awaiting_approval: "Waiting for your approval",
};

const same = (
  a: Pick<PlannedTopic, "title" | "topicId">,
  b: Pick<PlannedTopic, "title" | "topicId">,
) =>
  a.topicId === b.topicId &&
  (a.topicId !== null || a.title.toLowerCase() === b.title.toLowerCase());

/** What the owner chose for the hour, else what the Autopilot would make for it. */
export function topicOf(h: WeekHour): PlannedTopic | null {
  if (h.selection?.actor === "owner")
    return { title: h.selection.title, topicId: h.selection.topicId };
  return h.topic === null ? null : { title: h.topic, topicId: h.topicId };
}

function stateOf(h: WeekHour): SelectionState {
  if (h.selection?.actor === "owner") return h.selection.state;
  return h.ask ? "awaiting_approval" : "provisional";
}

/** The owner's choice that the plan cannot make: it asks for another one. */
const lostChoice = (h: WeekHour) =>
  h.selection?.actor === "owner" && !h.chosen && h.empty !== "too_late";

export const PlanState = ({ hour }: { hour: WeekHour }) => (
  <>
    <span className={`status plan-${stateOf(hour)}`}>
      {SELECTION_LABELS[stateOf(hour)]}
    </span>
    {lostChoice(hour) && (
      <span className="plan-lost">
        Your topic “{hour.selection!.title}” cannot be made for this hour now.
      </span>
    )}
  </>
);

/** What else an hour could have, for `TopicsSheet`. */
export const othersFor = (h: WeekHour) =>
  h.options
    .filter((o) => h.ask || o.title !== h.topic)
    .map(({ unsure, sensitive, ...o }) => ({
      ...o,
      sensitive: unsure ?? (sensitive ? "It is a sensitive topic." : null),
    }));

/** Why a topic cannot go to an hour, or null. */
function closed(h: WeekHour): string | null {
  if (h.selection?.actor === "owner" && h.selection.state === "locked")
    return `Locked for “${h.selection.title}”. Unlock that first.`;
  // Without a topic it is free, and in a full week the owner's choice goes
  // before one the Autopilot planned. The Studio says so if none gives way.
  return h.empty && h.empty !== "no_topic" && h.empty !== "weekly_maximum"
    ? HOUR_EMPTY_LABELS[h.empty]
    : null;
}

function Slots({
  hours,
  clock,
  verb,
  pending,
  onPick,
}: {
  hours: readonly WeekHour[];
  clock: Clock;
  verb: string;
  pending: boolean;
  onPick: (h: WeekHour) => void;
}) {
  const now = useNow(30_000);
  if (hours.length === 0)
    return <p>There is no other free posting hour in the next 7 days.</p>;
  return (
    <ul className="cands">
      {hours.map((h) => {
        const when = `${clock.day(h.hour)}, ${clock.time(h.hour)}`;
        const no = closed(h);
        const has = topicOf(h);
        return (
          <li key={h.hour}>
            <span>
              <b>{when}</b>
              <small>
                {no ??
                  [
                    has
                      ? h.selection?.actor === "owner"
                        ? `Takes the place of your “${has.title}”.`
                        : `The Autopilot has “${has.title}” in mind.`
                      : h.empty === "weekly_maximum"
                        ? "The week is full: a topic the Autopilot planned gives way."
                        : "Free.",
                    Date.parse(h.makeAt) <= now
                      ? "The video is made at once."
                      : `Made from ${clock.moment(h.makeAt)} on.`,
                  ].join(" ")}
              </small>
            </span>
            {!no && (
              <button
                type="button"
                className="btn sm"
                aria-label={`${verb}: ${when}`}
                disabled={pending}
                onClick={() => onPick(h)}
              >
                {verb}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A step inside the panel. The keyboard and the screen reader go on from its title. */
function Step({ title, children }: { title: string; children: ReactNode }) {
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => head.current?.focus(), []);
  return (
    <section className="plan-step" aria-label={title}>
      <h3 ref={head} tabIndex={-1}>
        {title}
      </h3>
      {children}
    </section>
  );
}

function Controls({
  channelId,
  topic,
  week,
  onClose,
}: {
  channelId: string;
  topic: PlannedTopic;
  week: WeekPreview;
  onClose: () => void;
}) {
  const now = useNow(30_000);
  const navigate = useNavigate();
  const { answer, pending } = useAnswer();
  const [step, setStep] = useState<"move" | "start" | "replace" | "own">();
  const clock = clockOf(week.timeZone);
  const { title, topicId } = topic;
  const its = { title, topicId };
  const holds = week.hours.filter((h) => {
    const has = topicOf(h);
    return !!has && same(has, topic);
  });
  const at = holds.find((h) => h.hour === topic.hour) ?? holds[0];
  const day = (h: WeekHour) => clock.moment(h.hour);

  if (!at)
    return (
      <>
        <p>It is not planned. Choose a posting hour for it.</p>
        <Slots
          hours={week.hours}
          {...{ clock, pending, verb: "Schedule" }}
          onPick={(h) =>
            answer({
              run: (api) =>
                api.pickTopic(channelId, {
                  ...{ hour: h.hour, decision: h.decision, ...its },
                }),
              said: `“${title}” is planned for ${day(h)}`,
            })
          }
        />
      </>
    );

  const seen = { hour: at.hour, decision: at.decision };
  const state = stateOf(at);
  const mine = at.selection?.actor === "owner";
  const lost = lostChoice(at);
  const set = (to: "confirmed" | "locked", said: string) =>
    answer({
      run: (api) => api.pickTopic(channelId, { ...seen, ...its, state: to }),
      said,
      detail: title,
    });
  const noStart = week.held
    ? HOUR_EMPTY_LABELS[week.held]
    : at.empty
      ? HOUR_EMPTY_LABELS[at.empty]
      : at.reason === "account"
        ? HOUR_EMPTY_LABELS.account
        : null;
  // A replacement for an hour that is due does not wait.
  const atOnce =
    !week.held && Date.parse(at.makeAt) <= now
      ? "This hour is due: the video of the topic you choose is made at once."
      : undefined;
  return (
    <>
      <p className="plan-state">
        <PlanState hour={at} />
      </p>
      <dl className="facts">
        <div>
          <dt>Posting</dt>
          <dd>
            <time dateTime={at.hour}>
              {clock.day(at.hour)}, {clock.time(at.hour)}
            </time>
          </dd>
        </div>
        <div>
          <dt>Making</dt>
          <dd>
            {lost ? (
              "Nothing, until you choose another topic or hour."
            ) : at.empty ? (
              HOUR_EMPTY_LABELS[at.empty]
            ) : (
              <HourEstimate week={week} hour={at} on />
            )}
          </dd>
        </div>
      </dl>
      <div className="plan-buttons" role="group" aria-label="Change the plan">
        {!mine && (
          <button
            type="button"
            className="btn primary"
            disabled={pending}
            onClick={() => set("confirmed", `Confirmed for ${day(at)}`)}
          >
            Confirm
          </button>
        )}
        {state === "locked" ? (
          <button
            type="button"
            className="btn"
            disabled={pending}
            onClick={() => set("confirmed", "Unlocked. It stays confirmed")}
          >
            Unlock
          </button>
        ) : (
          !lost && (
            <button
              type="button"
              className="btn"
              disabled={pending}
              onClick={() => set("locked", `Locked for ${day(at)}`)}
            >
              Lock
            </button>
          )
        )}
        <button
          type="button"
          className="btn"
          aria-haspopup="dialog"
          disabled={pending}
          onClick={() => setStep("replace")}
        >
          Replace
        </button>
        <button
          type="button"
          className="btn"
          aria-expanded={step === "move"}
          disabled={pending}
          onClick={() => setStep(step === "move" ? undefined : "move")}
        >
          Move
        </button>
        {!lost && (
          <button
            type="button"
            className="btn"
            aria-expanded={step === "start"}
            aria-describedby={noStart ? "plan-no-start" : undefined}
            disabled={pending || !!noStart}
            onClick={() => setStep(step === "start" ? undefined : "start")}
          >
            Start now
          </button>
        )}
        <button
          type="button"
          className="btn danger"
          aria-describedby="plan-remove"
          disabled={pending}
          onClick={() =>
            answer(
              {
                run: (api) => api.removeTopic(channelId, { ...seen, ...its }),
                said: "Taken out of the plan",
                detail: `${title}. The Autopilot does not take it again by itself.`,
                ...(mine && {
                  undo: (decision: number) => ({
                    run: (api) =>
                      api.pickTopic(channelId, {
                        ...{ hour: at.hour, decision, ...its },
                        state: state === "locked" ? "locked" : "confirmed",
                      }),
                    said: `“${title}” is planned again`,
                  }),
                }),
              },
              { onSuccess: onClose },
            )
          }
        >
          Remove from the plan
        </button>
      </div>
      <p className="hint" id="plan-remove">
        If you remove it, the Autopilot does not pick it again by itself, for
        any hour. It stays{" "}
        {topicId === null ? "on your list of ideas" : "in the library"}, and you
        can {topicId === null ? "give it to" : "schedule it for"} an hour again.
      </p>
      {!lost && noStart && (
        <p className="hint" id="plan-no-start">
          It cannot start now. {noStart}
        </p>
      )}
      {step === "move" && (
        <Step title="Move it to another posting hour">
          <Slots
            hours={week.hours.filter((h) => h !== at)}
            {...{ clock, pending, verb: "Move here" }}
            onPick={(h) =>
              answer(
                {
                  run: (api) =>
                    api.moveTopic(channelId, {
                      ...{ ...seen, ...its },
                      to: { hour: h.hour, decision: h.decision },
                    }),
                  said: `Moved to ${day(h)}`,
                  detail: title,
                },
                { onSuccess: () => setStep(undefined) },
              )
            }
          />
        </Step>
      )}
      {step === "start" && !noStart && (
        <Step title="Make the video now?">
          <p>
            {Date.parse(at.makeAt) <= now
              ? "It is due already."
              : `Instead of ${clock.moment(at.makeAt)}.`}{" "}
            It counts as one of today’s videos and uses the AI limits. The
            posting hour stays {day(at)}
            {at.yes && ", and it goes out only after your yes"}.
          </p>
          <button
            type="button"
            className="btn primary"
            disabled={pending}
            onClick={() => {
              let videoId = "";
              answer(
                {
                  run: async (api) => {
                    ({ videoId } = await api.startTopic(channelId, {
                      ...{ ...seen, ...its },
                    }));
                  },
                  said: "The video is being made",
                  detail: title,
                },
                {
                  onSuccess: () => {
                    onClose();
                    void navigate({
                      to: "/videos/$videoId",
                      params: { videoId },
                    });
                  },
                },
              );
            }}
          >
            Yes, start now
          </button>
        </Step>
      )}
      {step === "replace" && (
        <TopicsSheet
          title="Another topic"
          topics={othersFor(at)}
          none="Nothing else is good enough now. Give it a topic of your own."
          channelId={channelId}
          at={at}
          notice={atOnce}
          note={`For ${day(at)}.`}
          onOwn={() => setStep("own")}
          onClose={() => setStep(undefined)}
        />
      )}
      {step === "own" && (
        <GiveSheet
          channelId={channelId}
          at={at}
          notice={atOnce}
          onClose={() => setStep(undefined)}
        />
      )}
    </>
  );
}

export function PlanSheet({
  channelId,
  topic,
  onClose,
}: {
  channelId: string;
  topic: PlannedTopic;
  onClose: () => void;
}) {
  const week = useWeek(channelId);
  const { overview, of } = useAutopilot();
  const own = of(channelId);
  return (
    <Sheet
      title={topic.title}
      className="plan-sheet"
      onClose={onClose}
      actions={
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <QueryState
        pending={week.isPending || overview.isPending}
        shape="topics"
        error={week.error ?? (own ? null : overview.error)}
        retry={() => {
          void overview.refetch();
          return week.refetch();
        }}
      />
      {own && !own.on ? (
        <p>
          The Autopilot of this channel is off, so there is no plan to change.{" "}
          <Link to="/autopilot/$channelId" params={{ channelId }}>
            Its settings
          </Link>
        </p>
      ) : (
        own &&
        week.data &&
        !week.error && (
          <>
            <Controls {...{ channelId, topic, onClose }} week={week.data} />
            <p className="hint">
              Times are in the time of {week.data.timeZone.replaceAll("_", " ")}
              .
            </p>
          </>
        )
      )}
    </Sheet>
  );
}

type Listed = Pick<
  TopicLibraryItem,
  "id" | "channelId" | "title" | "tab" | "eligible" | "removed" | "selection"
>;

/** On a card and on the topic's page: only for a topic that can have an hour. */
export function PlanButton({
  topic,
  large = false,
  onOpen,
}: {
  topic: Listed;
  large?: boolean;
  onOpen: () => void;
}) {
  const planned = topic.tab === "selected";
  if (
    !planned &&
    !(
      (topic.eligible || topic.removed) &&
      (topic.tab === "new" || topic.tab === "previous")
    )
  )
    return null;
  return (
    <button
      type="button"
      className={large ? "btn" : "btn sm"}
      aria-haspopup="dialog"
      aria-label={`${planned ? "Manage the plan" : "Schedule"}: ${topic.title}`}
      onClick={onOpen}
    >
      {planned ? "Manage" : "Schedule"}
    </button>
  );
}

/** The panel of the page, not of a card: a card leaves its tab with the first answer. */
export function usePlanSheet() {
  const [topic, setTopic] = useState<Listed>();
  return {
    open: setTopic,
    sheet: topic && (
      <PlanSheet
        channelId={topic.channelId}
        topic={{
          ...{ title: topic.title, topicId: topic.id },
          ...(topic.selection && { hour: topic.selection.hour }),
        }}
        onClose={() => setTopic(undefined)}
      />
    ),
  };
}
