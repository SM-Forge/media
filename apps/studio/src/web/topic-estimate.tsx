import {
  HOUR_EMPTY_LABELS,
  type PlanWarning,
  type TopicLibraryItem,
  type WeekHour,
  type WeekPreview,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "./api.js";
import { earlyStartText, clockOf, useAutopilot } from "./autopilot-parts.js";
import { moment } from "./live.js";

export const WARNINGS: Record<PlanWarning, string> = {
  waits_for_search:
    "Making waits for the day’s search, so it starts later than set.",
  search_too_late:
    "The day’s search is too late for this hour, so making does not wait for it.",
  no_daily_search: "No daily search is planned at a known time.",
  search_after_making:
    "The day’s search runs after making starts, so its topics are not considered.",
  search_failed: "The latest search failed. Earlier topics are used.",
  topic_expires: "The topic stops being eligible before making starts.",
  no_time_to_tell: "There is no time to tell you first, so it waits for a yes.",
};

/** The week as it is planned now, one answer for all that is shown of a channel. */
export function useWeek(channelId: string) {
  const api = useApi();
  return useQuery({
    queryKey: ["topics", "estimate", channelId],
    queryFn: () => api.autopilotWeek(channelId, {}),
    staleTime: 0,
  });
}

/**
 * When the video of a selected topic would be made, before there is one: from
 * the week preview of the settings as they are, which changes nothing. Only of
 * the line with the same posting hour and the same topic.
 */
export function MakingEstimate({
  topic,
}: {
  topic: Pick<TopicLibraryItem, "id" | "channelId"> & { hour: string };
}) {
  const { overview, of } = useAutopilot();
  const own = of(topic.channelId);
  const week = useWeek(topic.channelId);
  if (week.isPending)
    return <span className="muted">Looking at the week…</span>;
  if (week.isError)
    return (
      <span className="muted">
        No estimate: the week preview is unavailable.
      </span>
    );
  if (overview.isPending)
    return <span className="muted">Checking Autopilot…</span>;
  if (!own || overview.isError)
    return (
      <span className="muted">
        No estimate: Autopilot status is unavailable.
      </span>
    );
  const at = Date.parse(topic.hour);
  const hour = week.data.hours.find((h) => Date.parse(h.hour) === at);
  if (!hour)
    return (
      <span className="muted">
        No estimate: the week preview has no free slot at this posting hour.
      </span>
    );
  if (hour.topicId !== topic.id)
    return (
      <span className="muted">
        No estimate: the week preview does not plan this topic for this posting
        hour.
      </span>
    );
  if (hour.empty)
    return (
      <span className="muted">
        No estimate. {HOUR_EMPTY_LABELS[hour.empty]}
      </span>
    );
  return <HourEstimate week={week.data} hour={hour} on={own.on} />;
}

/** When the video of an hour begins, and what does not fit together there. */
export function HourEstimate({
  week,
  hour,
  on,
}: {
  week: WeekPreview;
  hour: WeekHour;
  on: boolean;
}) {
  const notes = [
    // The preview reads a channel that is off as if it were on.
    !on && "Autopilot is off for this channel. Nothing starts.",
    week.held === "stopped" && "Everything is stopped. Nothing starts.",
    week.held === "paused" && "The channel is paused. Nothing starts.",
    hour.ask && "It first waits for you to pick or approve the topic.",
    ...earlyStartText(hour, clockOf(week.timeZone)),
    ...hour.warnings.map((w) => WARNINGS[w]),
  ].filter((n): n is string => !!n);
  return (
    <>
      {Date.parse(hour.makeAt) <= Date.now() ? (
        "As soon as possible"
      ) : (
        <time dateTime={hour.makeAt}>{moment(hour.makeAt)}</time>
      )}{" "}
      <span className="muted">(estimate)</span>
      {notes.map((n) => (
        <small key={n} className="estimate-note">
          {n}
        </small>
      ))}
    </>
  );
}
