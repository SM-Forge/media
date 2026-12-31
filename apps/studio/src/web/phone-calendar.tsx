import { PlatformIcon } from "./platform-icon.js";
import {
  PLATFORM_LABELS,
  type Calendar,
  type ChannelSummary,
  type Platform,
} from "@media/schema";
import { useId, useState, type ReactNode } from "react";
import {
  addDays,
  dayOf,
  longDay,
  shortDay,
  timeOf,
  weekday,
} from "./calendar-week.js";
import { Icon } from "./icons.js";
import { Sheet } from "./sheet.js";
import { Poster } from "./video-parts.js";

type Ready = Calendar["ready"][number];
type Channels = ReadonlyMap<string, ChannelSummary>;

export function PhoneReadyList({
  videos,
  channels,
  why,
  onPlan,
}: {
  videos: readonly Ready[];
  channels: Channels;
  why: (video: Ready) => string | undefined;
  onPlan: (video: Ready, day?: Date) => void;
}) {
  return (
    <section className="phone-cal-ready" aria-label="Finished, without a date">
      <h2>Finished, without a date</h2>
      {videos.length ? (
        <ul className="card">
          {videos.map((video) => {
            const channel = channels.get(video.channelId);
            return (
              <li key={video.videoId}>
                <Poster
                  video={{ ...video, coverAssetId: null, durationMs: null }}
                  palette={channel?.palette}
                />
                <span>
                  <b>{video.title}</b>
                  <small>{channel?.name}</small>
                  {why(video) && <small>{why(video)}</small>}
                </span>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Plan ${video.title}`}
                  disabled={!video.platforms.length}
                  onClick={() => onPlan(video)}
                >
                  Plan
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted">
          Nothing waits for a date. A video comes here once you approved its
          pack.
        </p>
      )}
    </section>
  );
}

/** The calendar as a list: on a phone, and wherever seven days have no room side by side. */
export function DayList({
  days,
  earlier,
  more,
  less,
  today,
  videos,
  onPlan,
  onToday,
  postsOn,
}: {
  days: readonly Date[];
  /** Behind a button, so that the list begins with today. */
  earlier: readonly Date[];
  /** What that button says, closed and open. */
  more: string;
  less: string;
  today: Date;
  videos: readonly Ready[];
  onPlan: (video: Ready, day: Date) => void;
  /** Back to today; absent where it is in the list, or the page has another way. */
  onToday?: () => void;
  postsOn: (day: Date) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pickDay, setPickDay] = useState<Date>();
  return (
    <section className="cal-days" aria-label="Day by day">
      <header className="cal-days-head">
        <h2>Day by day</h2>
        <div className="actions">
          {onToday && (
            <button type="button" className="btn ghost" onClick={onToday}>
              Go to today
            </button>
          )}
          {earlier.length > 0 && (
            <button
              type="button"
              className="btn ghost"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
            >
              {open ? less : more}
            </button>
          )}
        </div>
      </header>
      {[...(open ? earlier : []), ...days].map((date, index) => {
        const day = dayOf(date);
        const isToday = day === dayOf(today);
        return (
          <section
            className={`cal-day${isToday ? " today" : ""}`}
            key={day}
            aria-label={shortDay(date)}
          >
            <header>
              <time dateTime={day} className="mono">
                {date.getDate()}
              </time>
              <h3>
                {longDay(date)}
                {isToday ? (
                  <small>Today</small>
                ) : (
                  (index === 0 || date.getDate() === 1) && (
                    <small>
                      {date.toLocaleDateString("en-GB", { month: "long" })}
                    </small>
                  )
                )}
              </h3>
              {date >= today && videos.length > 0 && (
                <button
                  type="button"
                  className="btn ghost icon-only"
                  aria-label={`Plan a video on ${shortDay(date)}`}
                  onClick={() => setPickDay(date)}
                >
                  <Icon name="plus" />
                </button>
              )}
            </header>
            {postsOn(date)}
          </section>
        );
      })}
      {pickDay && (
        <Sheet
          title={`Plan on ${shortDay(pickDay)}`}
          className="phone-cal-sheet"
          onClose={() => setPickDay(undefined)}
        >
          <ul className="phone-cal-picker">
            {videos.map((video) => (
              <li key={video.videoId}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    onPlan(video, pickDay);
                    setPickDay(undefined);
                  }}
                >
                  {video.title}
                  <Icon name="chevron" />
                </button>
              </li>
            ))}
          </ul>
        </Sheet>
      )}
    </section>
  );
}

const HOURS = ["12:00", "18:30", "20:00"];

export function PhonePlanSheet({
  title,
  video,
  at,
  today,
  now,
  platforms,
  moving = false,
  pending,
  onClose,
  onPlan,
}: {
  title: string;
  video: ReactNode;
  at: Date;
  today: Date;
  now: number;
  platforms: readonly Platform[];
  moving?: boolean;
  pending: boolean;
  onClose: () => void;
  onPlan: (at: Date, platforms: Platform[]) => void;
}) {
  const id = useId();
  const [day, setDay] = useState(dayOf(at));
  const [hour, setHour] = useState(timeOf(at));
  const [selected, setSelected] = useState(platforms);
  const chosen = new Date(`${day}T${hour}`);
  const past = chosen.getTime() <= now;
  const same = moving && day === dayOf(at) && hour === timeOf(at);
  const picked = platforms.filter((platform) => selected.includes(platform));
  const valid = chosen.getTime() > now && !same && picked.length > 0;

  return (
    <Sheet
      title={title}
      className="phone-cal-sheet"
      light={false}
      onClose={onClose}
      actions={
        <button
          type="submit"
          form={id}
          className="btn primary"
          disabled={!valid || pending}
        >
          {moving ? "Move it" : "Plan it"}
        </button>
      }
    >
      {video}
      <form
        id={id}
        className="phone-cal-plan"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !pending) onPlan(chosen, picked);
        }}
      >
        <label className="phone-cal-field">
          Day
          <input
            className="input"
            type="date"
            min={dayOf(today)}
            value={day}
            onChange={(event) => setDay(event.target.value)}
          />
        </label>
        <div
          className="phone-cal-plan-days"
          role="group"
          aria-label="Choose a day"
        >
          {Array.from({ length: 7 }, (_, i) => addDays(today, i)).map(
            (date, index) => (
              <button
                type="button"
                className="btn"
                key={dayOf(date)}
                aria-label={shortDay(date)}
                aria-pressed={day === dayOf(date)}
                onClick={() => setDay(dayOf(date))}
              >
                <small>{index === 0 ? "Today" : weekday(date)}</small>
                <b>{date.getDate()}</b>
              </button>
            ),
          )}
        </div>
        <label className="phone-cal-field">
          Hour
          <input
            className="input"
            type="time"
            value={hour}
            onChange={(event) => setHour(event.target.value)}
          />
        </label>
        <div
          className="phone-cal-hours"
          role="group"
          aria-label="Choose an hour"
        >
          {HOURS.map((time) => (
            <button
              type="button"
              className="btn mono"
              key={time}
              aria-pressed={hour === time}
              onClick={() => setHour(time)}
            >
              {time}
            </button>
          ))}
        </div>
        <fieldset className="phone-cal-platforms">
          <legend>Platforms</legend>
          {platforms.map((platform) => (
            <label key={platform}>
              <input
                type="checkbox"
                checked={selected.includes(platform)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((before) =>
                    checked
                      ? [...before, platform]
                      : before.filter((p) => p !== platform),
                  );
                }}
              />
              <PlatformIcon platform={platform} decorative />
              {PLATFORM_LABELS[platform]}
            </label>
          ))}
        </fieldset>
        {past && !same && (
          <p className="error" role="alert">
            This hour has passed. Choose a later one.
          </p>
        )}
      </form>
    </Sheet>
  );
}
