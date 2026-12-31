import { useHostWords } from "./host.js";
import type { Channel, ChannelPosting, PostingHours } from "@media/schema";
import { Link, useBlocker } from "@tanstack/react-router";
import { useState } from "react";
import { shortDay, timeOf } from "./calendar-week.js";
import { Problems } from "./channel-form.js";
import { Icon } from "./icons.js";
import { PostingNotes, usePosting, videos, type Posting } from "./posting.js";
import { Refusal } from "./refusal.js";
import { QueryState } from "./status.js";
import { useUi } from "./ui.js";

// The tab Posting of a channel (PRD FR-PO-3 to FR-PO-7): its hours, what
// happens before a video goes out, how late one still may, and its pause.

const DAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
const NOTICE = [1, 2, 4, 8, 12, 24];
const LATE = [1, 2, 3, 6, 12];
const BEFORE = [
  {
    value: "yes",
    title: "Wait for my yes",
    text: "Nothing goes out until you say yes.",
  },
  {
    value: "stop",
    title: "Post unless I press Stop",
    text: "You get a message first. If you do nothing, it goes out.",
  },
  {
    value: "nothing",
    title: "Post without asking",
    text: "It goes out at its hour.",
  },
] as const;

/** This computer's, as the owner reads its clock. */
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const zoneName = (zone: string) => zone.replaceAll("_", " ");
const hoursOf = (n: number) => `${n} ${n === 1 ? "hour" : "hours"}`;
/** The one saved is there too, whatever it is. */
const withOwn = (all: number[], own: number) =>
  [...new Set([...all, own])].sort((a, b) => a - b);

const settingsOf = (p: ChannelPosting): PostingHours => ({
  hours: p.hours,
  // Nothing was set yet: the hours to come are those of this clock.
  timeZone: p.hours.length ? p.timeZone : HERE,
  before: p.before,
  noticeHours: p.noticeHours,
  lateHours: p.lateHours,
});

export function PostingTab({
  channel,
  locked,
}: {
  channel: Channel;
  locked: boolean;
}) {
  const posting = usePosting();
  const own = posting.of(channel.id);
  if (!own)
    return (
      <QueryState
        pending={posting.overview.isPending}
        shape="channel"
        error={posting.overview.error}
        retry={posting.overview.refetch}
      />
    );
  return (
    <PostingForm
      channel={channel}
      locked={locked}
      own={own}
      posting={posting}
    />
  );
}

function PostingForm({
  channel: { id, name },
  locked,
  own,
  posting,
}: {
  channel: Channel;
  locked: boolean;
  own: ChannelPosting;
  posting: Posting;
}) {
  const words = useHostWords();
  const { toast, confirm } = useUi();
  const saved = settingsOf(own);
  const [draft, setDraft] = useState<PostingHours>();
  const [tried, setTried] = useState(false);
  const { change } = posting;
  const s = draft ?? saved;
  const dirty = JSON.stringify(s) !== JSON.stringify(saved);
  const set = (part: Partial<PostingHours>) => {
    change.reset();
    setDraft({ ...s, ...part });
  };
  const setHour = (i: number, part: Partial<PostingHours["hours"][number]>) =>
    set({ hours: s.hours.map((h, k) => (k === i ? { ...h, ...part } : h)) });
  const wrong = s.hours.some((h) => !h.time || h.days.length === 0);
  const weekly = new Set(
    s.hours.flatMap((h) => h.days.map((d) => `${d} ${h.time}`)),
  ).size;
  const [next] = own.next;
  const save = () => {
    setTried(true);
    if (wrong || change.isPending) return;
    change.mutate(
      { id, set: s },
      {
        onSuccess: () => {
          setDraft(undefined);
          setTried(false);
          toast({
            text: "Saved.",
            detail: "Videos already planned keep their hour",
          });
        },
      },
    );
  };
  useBlocker({
    shouldBlockFn: async () =>
      !(await confirm({
        title: "Leave without saving?",
        body: `Your changes to when ${name} posts are lost.`,
        confirm: "Leave",
        danger: true,
      })),
    enableBeforeUnload: dirty,
    disabled: !dirty,
  });
  return (
    <form
      className="posting-tab"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <PostingNotes posting={posting} />
      {own.paused && (
        <div className="post-note warn" role="status">
          <Icon name="pause" size={15} />
          <div>
            <b>Posting is paused for {name}</b>
            <span>Its videos keep their hours but do not go out.</span>
          </div>
        </div>
      )}
      <div className="post-note">
        <Icon name="info" size={15} />
        <div>
          <b>
            {own.accounts.length
              ? "The Studio posts by itself"
              : "No account is connected yet"}
          </b>
          <span>
            {own.accounts.length
              ? `At each hour it sends the video, then looks whether it is online.${words.posting} YouTube gets its videos early.`
              : "You can set the hours now. Until there is one, no video is planned by itself: you plan and post them."}
          </span>
        </div>
        {own.accounts.length === 0 && !locked && (
          <Link
            className="btn sm"
            to="/channels/$channelId"
            params={{ channelId: id }}
            search={{ tab: "accounts" }}
          >
            See the accounts
          </Link>
        )}
      </div>
      <fieldset className="channel-cols posting-fields" disabled={locked}>
        <legend className="sr-only">When and how {name} posts</legend>
        <div>
          <section className="card" aria-label="Posting hours">
            <div className="card-head">
              <h2>Posting hours</h2>
            </div>
            <div className="card-body">
              <p className="muted">
                A finished video takes the next free hour. All platforms post at
                the same hour; you can move any video by hand.
              </p>
              {s.hours.length > 0 ? (
                <ul className="hours">
                  {s.hours.map((h, i) => (
                    <li key={i}>
                      <input
                        className="input"
                        type="time"
                        name={`hour-${i}`}
                        aria-label={`Hour ${i + 1}`}
                        aria-invalid={(tried && !h.time) || undefined}
                        value={h.time}
                        onChange={(e) => setHour(i, { time: e.target.value })}
                      />
                      <div
                        className={
                          tried && h.days.length === 0 ? "days wrong" : "days"
                        }
                        role="group"
                        aria-label={`Days at ${h.time || "this hour"}`}
                      >
                        {DAYS.map((day, k) => (
                          <button
                            key={day}
                            type="button"
                            aria-label={day}
                            aria-pressed={h.days.includes(k + 1)}
                            onClick={() =>
                              setHour(i, {
                                days: h.days.includes(k + 1)
                                  ? h.days.filter((d) => d !== k + 1)
                                  : [...h.days, k + 1].sort((a, b) => a - b),
                              })
                            }
                          >
                            {day.slice(0, 3)}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="btn ghost sm icon-only"
                        aria-label={`Remove ${h.time || `hour ${i + 1}`}`}
                        onClick={() =>
                          set({ hours: s.hours.filter((_, k) => k !== i) })
                        }
                      >
                        <Icon name="trash" size={13} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted">
                  No hours yet. A finished video waits for you to pick a time.
                </p>
              )}
              {tried && wrong && (
                <Refusal>Give every hour a time and at least one day.</Refusal>
              )}
              <div className="actions">
                <button
                  type="button"
                  className="btn"
                  disabled={s.hours.length >= 24}
                  onClick={() =>
                    set({
                      hours: [
                        ...s.hours,
                        {
                          time: s.hours.some((h) => h.time === "18:00")
                            ? "12:00"
                            : "18:00",
                          days: [1, 2, 3, 4, 5],
                        },
                      ],
                    })
                  }
                >
                  <Icon name="plus" size={13} />
                  Add an hour
                </button>
                {s.hours.length === 0 && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      set({ hours: [{ time: "18:00", days: [1, 3, 5] }] })
                    }
                  >
                    Mon, Wed and Fri at 18:00
                  </button>
                )}
              </div>
              {weekly > 0 && (
                <p className="post-sum">
                  <Icon name="calendar" size={14} />
                  <span>
                    <b>{videos(weekly)} a week.</b>{" "}
                    {dirty
                      ? "Videos already planned keep their hour."
                      : next
                        ? `Next free hour: ${shortDay(new Date(next))}, ${timeOf(new Date(next))}.`
                        : "No hour is free in the next 4 weeks."}
                  </span>
                </p>
              )}
              <p className="hint">
                Hours are in the time of {zoneName(s.timeZone)}, and stay right
                when the clocks change.
              </p>
              {s.timeZone !== HERE && (
                <div className="actions">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => set({ timeZone: HERE })}
                  >
                    Use the time of {zoneName(HERE)}, as here
                  </button>
                </div>
              )}
            </div>
          </section>
          <section className="card" aria-label="Before a video goes out">
            <div className="card-head">
              <h2>Before a video goes out</h2>
            </div>
            <div className="card-body">
              <div
                className="post-choices"
                role="radiogroup"
                aria-label="Before a video goes out"
              >
                {BEFORE.map(({ value, title, text }) => (
                  <div
                    key={value}
                    className={s.before === value ? "on" : undefined}
                  >
                    <label>
                      <input
                        type="radio"
                        name="before"
                        value={value}
                        checked={s.before === value}
                        onChange={() => set({ before: value })}
                      />
                      <span>
                        <b>{title}</b>
                        <small>
                          {text}
                          {value === "yes" && words.whyYes}
                        </small>
                      </span>
                    </label>
                    {value === "stop" && s.before === "stop" && (
                      <label className="post-notice">
                        The message comes
                        <select
                          className="input"
                          name="noticeHours"
                          value={s.noticeHours}
                          onChange={(e) =>
                            set({ noticeHours: Number(e.target.value) })
                          }
                        >
                          {withOwn(NOTICE, saved.noticeHours).map((n) => (
                            <option key={n} value={n}>
                              {hoursOf(n)} before
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>
        <div>
          <section className="card" aria-label="Stop">
            <div className="card-head">
              <h2>Stop</h2>
            </div>
            <div className="card-body">
              <div className="post-pause">
                <div>
                  <b>{own.paused ? "Posting is paused" : `Pause ${name}`}</b>
                  <small>
                    {own.paused
                      ? "Switch it off to go on. Works at once."
                      : "This channel only. Works at once, no need to save."}
                  </small>
                </div>
                <button
                  type="button"
                  role="switch"
                  className="switch"
                  aria-label="Pause posting for this channel"
                  aria-checked={own.paused}
                  disabled={posting.pending}
                  onClick={() => posting.pause(id, !own.paused)}
                />
              </div>
              {!posting.stopped && (
                <button
                  type="button"
                  className="btn danger sm post-stop-all"
                  disabled={posting.pending}
                  onClick={() => posting.setStopped(true)}
                >
                  <Icon name="stop" size={13} />
                  Stop everything
                </button>
              )}
            </div>
          </section>
          <section className="card" aria-label="When it is late">
            <div className="card-head">
              <h2>When it is late</h2>
            </div>
            <div className="card-body">
              <p className="muted">
                The Studio may have been off at the hour, or without internet.
              </p>
              <label className="field">
                <span>A late post still goes out by itself, up to</span>
                <select
                  name="lateHours"
                  value={s.lateHours}
                  onChange={(e) => set({ lateHours: Number(e.target.value) })}
                >
                  {withOwn(LATE, saved.lateHours).map((n) => (
                    <option key={n} value={n}>
                      {hoursOf(n)} late
                    </option>
                  ))}
                </select>
                <small className="muted">
                  After that, the Studio asks you.
                </small>
              </label>
            </div>
          </section>
        </div>
      </fieldset>
      {dirty && (
        <div className="savebar" role="region" aria-label="Unsaved changes">
          <Problems error={change.error} />
          <p>
            <b>Not saved yet:</b> Posting
          </p>
          <button
            type="button"
            className="btn ghost"
            disabled={change.isPending}
            onClick={() => {
              setDraft(undefined);
              setTried(false);
              change.reset();
            }}
          >
            Discard
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={change.isPending}
          >
            Save
          </button>
        </div>
      )}
    </form>
  );
}
