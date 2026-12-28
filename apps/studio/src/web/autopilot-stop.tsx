import type { AutopilotOverview } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./api.js";
import { count, useAutopilot } from "./autopilot-parts.js";
import { Icon, type IconName } from "./icons.js";
import { useUi } from "./ui.js";
import "./autopilot.css";

// The one Stop (PRD FR-AP-3, FR-AP-8), the same behind every button that has it.

const Points = ({
  items,
}: {
  items: readonly (readonly [IconName, string])[];
}) => (
  <ul className="stop-points">
    {items.map(([icon, text]) => (
      <li key={text}>
        <Icon name={icon} size={14} />
        <span>{text}</span>
      </li>
    ))}
  </ul>
);

export function useStop() {
  const api = useApi();
  const cache = useQueryClient();
  const { toast, confirm } = useUi();
  const { overview } = useAutopilot();
  const posting = useQuery({
    queryKey: ["posting"],
    queryFn: api.posting,
    refetchInterval: 60_000,
  });
  const everything = overview.data ? overview.data.stop.at !== null : undefined;
  /** An older version of the Studio could stop the posting alone. */
  const stopped = everything || (posting.data?.stopped ?? false);
  const change = useMutation({
    mutationFn: async (stop: boolean): Promise<AutopilotOverview> => {
      if (stop) return api.stopAutopilot(true);
      const now = await api.stopAutopilot(false);
      if ((await api.posting()).stopped) await api.stopPosting(false);
      return now;
    },
    onSuccess: ({ stop: { left } }, stop) => {
      const n = new Set(left.map((l) => l.videoId)).size;
      toast(
        stop
          ? {
              text: "Everything is stopped",
              detail: n
                ? `${count(n, "video")} could not be taken back yet`
                : "Every video keeps its hour",
            }
          : {
              text: "It goes on",
              detail: "Each channel with the mode it had",
            },
      );
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "Nothing was changed",
        detail: error.message,
      }),
    // It changes what nearly every page says.
    onSettled: () => cache.invalidateQueries(),
  });
  const ask = async (stop: boolean) => {
    const planned = (posting.data?.channels ?? []).reduce(
      (sum, c) => sum + c.planned,
      0,
    );
    const yes = await confirm(
      stop
        ? {
            title: "Stop everything?",
            body: (
              <>
                <p>At once, on every channel:</p>
                <Points
                  items={[
                    [
                      "radar",
                      "No topics are searched, and no video is started.",
                    ],
                    [
                      "clapper",
                      "What is being made stops. Finished steps are kept.",
                    ],
                    [
                      "send",
                      `Nothing goes out, also not what you planned yourself.${planned ? ` ${count(planned, "video")} ${planned === 1 ? "waits and keeps its" : "wait and keep their"} hour.` : ""}`,
                    ],
                  ]}
                />
                <p>
                  What is online stays online. To stop one channel only, use its
                  switch.
                </p>
              </>
            ),
            confirm: "Stop everything",
            cancel: "Keep going",
            danger: true,
          }
        : {
            title: "Go on?",
            body: (
              <>
                <p>Each channel goes on with the mode it had.</p>
                <Points
                  items={[
                    [
                      "clapper",
                      "Videos that were stopped continue where they were.",
                    ],
                    [
                      "clock",
                      "A post whose hour has passed by much does not go out by itself: you are asked.",
                    ],
                  ]}
                />
              </>
            ),
            confirm: "Go on",
            cancel: "Stay stopped",
          },
    );
    if (yes) change.mutate(stop);
  };
  return {
    stopped,
    /** Only the posting is, so topics and videos go on. */
    postingOnly: stopped && everything === false,
    ready: overview.data !== undefined,
    pending: change.isPending,
    ask: (stop: boolean) => void ask(stop),
  };
}

/** The button, wherever it stands. */
export function StopButton({ className = "" }: { className?: string }) {
  const { stopped, ready, pending, ask } = useStop();
  if (!ready) return null;
  const label = stopped ? "Go on" : "Stop everything";
  return (
    <button
      type="button"
      className={`btn ${stopped ? "primary" : "danger"} ${className}`}
      aria-haspopup="dialog"
      title={label}
      disabled={pending}
      onClick={() => ask(!stopped)}
    >
      <Icon name={stopped ? "play" : "stop"} size={13} />
      <span>{label}</span>
    </button>
  );
}

/** At the foot of the menu, beside every page. */
export function StopRow() {
  const { overview } = useAutopilot();
  const { stopped, postingOnly } = useStop();
  if (!overview.data) return null;
  const on = overview.data.channels.filter((c) => c.on).length;
  return (
    <>
      <div className={`auto-row autopilot-row ${stopped ? "halt" : ""}`}>
        <Icon name={stopped ? "pause" : "bolt"} />
        <div>
          <b>Autopilot</b>
          <small>
            {postingOnly
              ? "All posting is stopped"
              : stopped
                ? "Everything is stopped"
                : on
                  ? `On for ${count(on, "channel")}`
                  : "Off on every channel"}
          </small>
        </div>
      </div>
      <StopButton className="foot-stop" />
    </>
  );
}

/** On a phone, in the bar at the top of every page. */
export function StopIcon() {
  const { stopped, ready, pending, ask } = useStop();
  if (!ready) return null;
  return (
    <button
      type="button"
      className={`btn ghost icon-only ${stopped ? "go-icon" : "stop-icon"}`}
      aria-label={stopped ? "Go on" : "Stop everything"}
      aria-haspopup="dialog"
      disabled={pending}
      onClick={() => ask(!stopped)}
    >
      <Icon name={stopped ? "play" : "stop"} size={20} />
    </button>
  );
}
