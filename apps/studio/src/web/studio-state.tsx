import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { useCount } from "./autopilot-topics.js";
import { useWaitingForYes } from "./one-yes.js";
import { useGlobalAuto } from "./global-auto.js";
import { Icon } from "./icons.js";
import { workersState } from "./jobs.js";
import { REFRESH_MS, useStatus } from "./live.js";

// What the menu says about the whole Studio: beside the page on a computer, in
// the bottom bar and under More on a phone.

export function GlobalAuto() {
  const { on, pending, set, settings } = useGlobalAuto();
  const state = settings.isError
    ? "Not available"
    : on
      ? "Every step passes its gate"
      : "Each step follows its own mode";
  return (
    <div
      className={on ? "auto-row on" : "auto-row"}
      title={`Global auto: ${state}`}
    >
      <Icon name="bolt" />
      <div>
        <b>Global auto</b>
        <small>{state}</small>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-label="Global auto"
        aria-checked={on ?? false}
        disabled={on === undefined || pending}
        onClick={() => set(!on)}
      />
    </div>
  );
}

const WORKER_STATES = {
  busy: "The worker is working",
  idle: "The worker is ready",
  offline: "The worker is not connected",
  none: "No worker yet",
} as const;

/** FR-UI-3: seen from every page, because without it every job waits. */
export function WorkerState() {
  const state = workersState(useStatus().data);
  if (!state) return null;
  return (
    <Link to="/inbox" className="worker-state" title={WORKER_STATES[state]}>
      <span className={`dot dot-${state}`} />
      <span>{WORKER_STATES[state]}</span>
    </Link>
  );
}

/** The videos at a gate or failed and the STYLE.md to review, on the Inbox's entry. */
export function InboxCount() {
  const api = useApi();
  const { data } = useQuery({
    queryKey: ["videos", "all"],
    queryFn: () => api.videos(),
    refetchInterval: REFRESH_MS,
  });
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
    refetchInterval: REFRESH_MS,
  });
  const { data: yes } = useWaitingForYes();
  const { data: day } = useCount();
  const videos =
    data?.filter(
      (v) =>
        v.status === "in_progress" &&
        (v.step?.status === "waiting_owner" || v.step?.status === "failed"),
    ).length ?? 0;
  const n =
    videos +
    (yes?.length ?? 0) +
    (day?.asks.length ?? 0) +
    (channels.data?.filter((c) => c.styleToReview).length ?? 0);
  return n > 0 ? (
    <span className="count" aria-label={`${n} need you`}>
      {n}
    </span>
  ) : null;
}
