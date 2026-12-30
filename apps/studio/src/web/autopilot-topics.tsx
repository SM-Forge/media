import type {
  AutopilotAsk,
  ChannelSummary,
  HourDecision,
  HourSeen,
  OfferedTopic,
  TopicPick,
} from "@media/schema";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { useApi, type StudioApi } from "./api.js";
import { count } from "./autopilot-parts.js";
import { dayOf, longDay } from "./calendar-week.js";
import { Icon } from "./icons.js";
import { useNow } from "./live.js";
import { dayAndTime, useWaitingForYes } from "./one-yes.js";
import { Sheet } from "./sheet.js";
import { useUi } from "./ui.js";
import { ChannelTag } from "./video-parts.js";
import "./autopilot.css";

// The owner's answers to the Autopilot (PRD FR-AP-8), and the topics it asks
// about: on its own page and in the Inbox.

/** What the menu and the Inbox say of it, on every page: next to no work for the Studio. */
export function useCount() {
  const api = useApi();
  return useQuery({
    queryKey: ["autopilot", "count"],
    queryFn: () => api.autopilotCount(),
    refetchInterval: 30_000,
  });
}

/** What the Autopilot's page shows. */
export function useDay() {
  const api = useApi();
  return useQuery({
    queryKey: ["autopilot", "day"],
    queryFn: () => api.autopilotDay(),
    refetchInterval: 60_000,
  });
}

/** Everything that shows what is planned: the week, the library, a topic, the estimates, the videos. */
export const refreshPlan = (cache: QueryClient) =>
  Promise.all(
    [
      ...["autopilot", "one-yes", "posting", "topics", "videos", "calendar"],
      ...["status", "events"],
    ].map((key) => cache.invalidateQueries({ queryKey: [key] })),
  );

/** One answer of the owner, what it did in a few words, and the page read again. */
export function useAnswer() {
  const api = useApi();
  const cache = useQueryClient();
  const { toast } = useUi();
  const its = useMutation({
    mutationFn: ({ run }: Answer) => run(api),
    onSuccess: (did, { said, detail, undo }) => {
      const decision = did?.decision;
      toast({
        text: said,
        ...(detail && { detail }),
        ...(undo &&
          decision && {
            action: { label: "Undo", run: () => its.mutate(undo(decision)) },
          }),
      });
    },
    onError: (error) =>
      toast({ kind: "error", text: "Nothing was done", detail: error.message }),
    onSettled: async () => {
      await refreshPlan(cache);
      // What was answered is gone, and the button with it: the keyboard goes
      // on from the page, not from the browser's bar.
      setTimeout(() => {
        if (document.activeElement === document.body)
          document.getElementById("content")?.focus({ preventScroll: true });
      });
    },
  });
  return { answer: its.mutate, pending: its.isPending };
}
export interface Answer {
  run: (api: StudioApi) => Promise<{ decision?: HourDecision } | void>;
  said: string;
  detail?: string;
  /** Takes back the decision this answer became, and no newer one. */
  undo?: (decision: number) => Answer;
}

/** `today`, `tomorrow`, else `Friday`: hours are asked about for a week at most. */
export function dayName(iso: string, now: number): string {
  const at = new Date(iso);
  const today = new Date(now);
  const next = new Date(now);
  next.setDate(today.getDate() + 1);
  return dayOf(at) === dayOf(today)
    ? "today"
    : dayOf(at) === dayOf(next)
      ? "tomorrow"
      : longDay(at);
}

export const makeIt = (
  channelId: string,
  { hour, decision }: HourSeen,
  {
    title,
    topicId,
    sensitive,
    // Shown as sensitive: they see its video first, also if it is found harmless since.
    seeFirst = sensitive === null ? undefined : true,
  }: Pick<OfferedTopic, "title" | "topicId" | "sensitive"> &
    Pick<TopicPick, "seeFirst">,
  now: number,
): Answer => ({
  run: (api) =>
    api.pickTopic(channelId, {
      ...{ hour, decision, title, topicId },
      ...(seeFirst && { seeFirst }),
    }),
  said: `“${title}” is made for ${dayName(hour, now)}`,
  ...(seeFirst && { detail: "You see the video before it goes out" }),
});
export const openAgain = (
  channelId: string,
  { hour, decision }: HourSeen,
): Answer => ({
  run: (api) => api.leaveHour(channelId, { hour, decision, empty: false }),
  said: "The hour is open again",
});
export const leaveEmpty = (
  channelId: string,
  { hour, decision }: HourSeen,
  now: number,
): Answer => ({
  run: (api) => api.leaveHour(channelId, { hour, decision, empty: true }),
  said: `The hour ${dayAndTime(hour, now)} stays empty`,
  undo: (decision) => openAgain(channelId, { hour, decision }),
});

export const Score = ({
  points,
  top = false,
}: {
  points: number | null;
  top?: boolean;
}) => (
  <i
    className={top ? "points top" : "points"}
    title={points === null ? "Your own idea" : `${points} of 100 points`}
  >
    {points ?? "★"}
    <span className="sr-only">
      {points === null ? "Your own idea: " : " points: "}
    </span>
  </i>
);

/** Topics with their points, and a button to make one all the same. */
export function TopicsSheet({
  title,
  topics,
  channelId,
  at,
  notice,
  note,
  none = "Nothing was found in the last days.",
  onOwn,
  onClose,
}: {
  title: string;
  topics: readonly OfferedTopic[];
  channelId: string;
  at: HourSeen;
  /** What a choice does at once: said before the buttons that do it. */
  notice?: string | undefined;
  note?: string;
  /** What it says without any. */
  none?: string;
  /** The owner has a topic of their own for this hour. */
  onOwn?: () => void;
  onClose: () => void;
}) {
  const now = useNow(30_000);
  const { answer, pending } = useAnswer();
  return (
    <Sheet
      title={title}
      onClose={onClose}
      actions={
        <>
          {onOwn && (
            <button type="button" className="btn" onClick={onOwn}>
              My own topic
            </button>
          )}
          <button type="button" className="btn primary" onClick={onClose}>
            Close
          </button>
        </>
      }
    >
      {notice && <p className="hint">{notice}</p>}
      {topics.length === 0 ? (
        <p>{none}</p>
      ) : (
        <ul className="cands">
          {topics.map((t) => (
            <li key={t.topicId ?? t.title}>
              <Score points={t.points} />
              <span>
                <b>{t.title}</b>
                <small>{t.why}</small>
              </span>
              <button
                type="button"
                className="btn sm"
                aria-label={`Make it: ${t.title}`}
                disabled={pending}
                onClick={() =>
                  answer(makeIt(channelId, at, t, now), {
                    onSettled: onClose,
                  })
                }
              >
                Make it
              </button>
            </li>
          ))}
        </ul>
      )}
      {note && <p className="hint">{note}</p>}
    </Sheet>
  );
}

/** The owner's own topic for an hour. */
export function GiveSheet({
  channelId,
  at: { hour, decision },
  notice,
  onClose,
}: {
  channelId: string;
  at: HourSeen;
  notice?: string | undefined;
  onClose: () => void;
}) {
  const now = useNow(30_000);
  const id = useId();
  const { answer, pending } = useAnswer();
  const [title, setTitle] = useState("");
  const [missing, setMissing] = useState(false);
  const day = dayName(hour, now);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const topic = title.trim();
    if (topic.length < 3) {
      setMissing(true);
      document.getElementById(`${id}-in`)?.focus();
      return;
    }
    answer(
      {
        run: (api) =>
          api.giveTopic(channelId, { hour, decision, title: topic }),
        said: `“${topic}” is made for ${day}`,
      },
      { onSuccess: onClose },
    );
  };
  return (
    <Sheet
      title={`Your topic for ${day}`}
      light={false}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            form={id}
            className="btn primary"
            disabled={pending}
          >
            Make it for {day}
          </button>
        </>
      }
    >
      {notice && <p className="hint">{notice}</p>}
      <form id={id} onSubmit={submit} noValidate>
        <label className="field">
          <span>What should it be about?</span>
          <input
            id={`${id}-in`}
            className="input"
            data-autofocus
            maxLength={200}
            placeholder="For example: Why the sky is dark at night"
            value={title}
            aria-invalid={missing}
            aria-describedby={missing ? `${id}-e` : undefined}
            onChange={(e) => {
              setTitle(e.target.value);
              setMissing(false);
            }}
          />
        </label>
        {missing && (
          <p className="error" id={`${id}-e`} role="alert">
            Write a topic first.
          </p>
        )}
      </form>
    </Sheet>
  );
}

/** An hour that waits for the owner's topic, or for their word on a sensitive one. */
export function TopicAsk({
  its,
  channel,
}: {
  its: AutopilotAsk;
  channel: ChannelSummary | undefined;
}) {
  const now = useNow(30_000);
  const [others, setOthers] = useState(false);
  const { answer, pending } = useAnswer();
  const { channelId, hour, until, options, sensitive, promised, gone } = its;
  const [first, ...rest] = options;
  const by = `Answer ${dayAndTime(until, now).replace(/ at /, " by ")}; without an answer the hour stays empty.`;
  const lost = gone && (
    <p>
      Your topic “{gone.title}” cannot be made any more.
      {gone.why && ` ${gone.why}`}
    </p>
  );
  if (sensitive && first)
    return (
      <li className="need bare">
        <div className="need-text">
          <ChannelTag channel={channel} />
          <b>Make a video about “{first.title}”?</b>
          {lost}
          <p>
            {first.points !== null && `${first.points} points. `}
            {first.sensitive || "It is a sensitive topic."} So the Studio does
            not decide alone.{" "}
            {promised &&
              "If you say yes, you see the video before it goes out. "}
            {by}
          </p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="btn sm primary"
            disabled={pending}
            onClick={() =>
              answer(
                // The yes promises it too, whatever changes until then.
                makeIt(channelId, its, { ...first, seeFirst: true }, now),
              )
            }
          >
            Yes, make it
          </button>
          <button
            type="button"
            className="btn sm"
            disabled={pending}
            onClick={() =>
              answer({
                run: (api) =>
                  api.refuseTopic(channelId, {
                    ...{ hour, decision: its.decision },
                    title: first.title,
                    topicId: first.topicId,
                  }),
                said: "It is left out",
                detail: "The Studio takes the next one",
              })
            }
          >
            Leave it out
          </button>
          {rest.length > 0 && (
            <button
              type="button"
              className="btn sm"
              aria-haspopup="dialog"
              onClick={() => setOthers(true)}
            >
              What else is there?
            </button>
          )}
        </div>
        {others && (
          <TopicsSheet
            title="What else it found"
            topics={rest}
            channelId={channelId}
            at={its}
            onClose={() => setOthers(false)}
          />
        )}
      </li>
    );
  return (
    <li className="need bare">
      <div className="need-text">
        <ChannelTag channel={channel} />
        <b>
          Pick {gone ? "another" : "the"} topic for{" "}
          {dayAndTime(hour, now).replace(/^on /, "")}
        </b>
        {lost}
        <p>
          {options.length > 1
            ? `The ${options.length === 2 ? "two" : "three"} best it found. `
            : "The best it found. "}
          {by}
        </p>
      </div>
      <div className="picks">
        {options.map((t) => (
          <button
            key={t.topicId ?? t.title}
            type="button"
            disabled={pending}
            onClick={() => answer(makeIt(channelId, its, t, now))}
          >
            <Score points={t.points} top />
            <span>
              {t.title}
              <small>{t.sensitive || t.why}</small>
            </span>
            <Icon name="chevron" size={13} />
          </button>
        ))}
      </div>
      <div className="actions">
        <button
          type="button"
          className="btn sm"
          disabled={pending}
          onClick={() => answer(leaveEmpty(channelId, its, now))}
        >
          None of these
        </button>
      </div>
    </li>
  );
}

/** The same questions in the Inbox. */
export function WaitsForTopic({
  asks,
  channels,
}: {
  asks: readonly AutopilotAsk[];
  channels: readonly ChannelSummary[];
}) {
  if (asks.length === 0) return null;
  return (
    <section className="card needs" aria-label="Waits for your topic">
      <div className="card-head">
        <h2>Waits for your topic ({asks.length})</h2>
      </div>
      <ul>
        {asks.map((a) => (
          <TopicAsk
            key={`${a.channelId}/${a.hour}`}
            its={a}
            channel={channels.find((c) => c.id === a.channelId)}
          />
        ))}
      </ul>
    </section>
  );
}

/** All that needs the owner on the Autopilot's page, on its entry in the menu. */
export function AutopilotEntry() {
  const { data } = useCount();
  const { data: yes } = useWaitingForYes();
  const n = data
    ? (yes?.length ?? 0) + data.asks.length + data.steps + data.notes
    : 0;
  return n > 0 ? (
    <span className="count" aria-label={count(n, "thing") + " to look at"}>
      {n}
    </span>
  ) : null;
}
