import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useApi, type StudioApi } from "./api.js";
import { count, useAutopilot } from "./autopilot-parts.js";
import { useCount } from "./autopilot-topics.js";
import { Icon, type IconName } from "./icons.js";
import { useUi, type Message } from "./ui.js";
import "./autopilot.css";

// The one Stop (PRD FR-AP-3, FR-AP-8), the same behind every button that has it.

const Points = ({
  items,
}: {
  items: readonly (readonly [IconName, ReactNode])[];
}) => (
  <ul className="stop-points">
    {items.map(([icon, text]) => (
      <li key={icon}>
        <Icon name={icon} size={14} />
        <span>{text}</span>
      </li>
    ))}
  </ul>
);

interface Pressed {
  stop: boolean;
  shown: string | null;
}

/** What is true after the owner pressed it; undefined: the Studio does not say. */
interface After {
  stopped: boolean;
  /** Only the posting is still stopped. */
  postingOnly: boolean;
  /** Videos a platform has and could not give back yet. */
  left: number;
}
async function after(api: StudioApi): Promise<After> {
  const [{ stop }, { stopped }] = await Promise.all([
    api.autopilot(),
    api.autopilotCount(),
  ]);
  return {
    stopped: stop.at !== null || stopped.posting,
    postingOnly: stop.at === null && stopped.posting,
    left: new Set(stop.left.map((l) => l.videoId)).size,
  };
}

/** Only what is known: an answer can get lost after the Studio did it. */
function say(stop: boolean, its: After | undefined, error?: Error): Message {
  if (!its)
    return {
      kind: "error",
      text: stop
        ? "It is not known if everything is stopped"
        : "It is not known if it goes on",
      detail:
        "The Studio gave no answer. Press it again, or open the Autopilot in a moment: it says at the top if everything is stopped.",
    };
  if (stop && its.stopped && !its.postingOnly)
    return {
      text: "Everything is stopped",
      detail: its.left
        ? `${count(its.left, "video")} could not be taken back yet`
        : "Every video keeps its hour",
    };
  if (!stop && !its.stopped)
    return {
      text: "It goes on",
      detail: "Each channel with the mode it had",
    };
  return {
    kind: "error",
    text: stop
      ? its.postingOnly
        ? "Only the posting is stopped"
        : "It is not stopped"
      : its.postingOnly
        ? "Videos are made, but all posting is still stopped"
        : "It is still stopped",
    detail: [
      error?.message,
      !stop && its.postingOnly
        ? "It was stopped on its own, too. Press “Go on” again to end that."
        : "Press it again.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** The number comes when it is known: the question does not wait for it. */
function NothingGoesOut() {
  const n = useCount().data?.planned ?? 0;
  return (
    <>
      Nothing goes out, also not what you planned yourself.
      {n > 0 &&
        ` ${count(n, "video")} ${n === 1 ? "waits and keeps its" : "wait and keep their"} hour.`}
    </>
  );
}

export function useStop() {
  const api = useApi();
  const cache = useQueryClient();
  const { toast, confirm } = useUi();
  const { overview } = useAutopilot();
  const { data: counted } = useCount();
  /** Not known, for example while the Studio does not answer: then it can be stopped all the same. */
  const everything =
    counted?.stopped.all ??
    (overview.data ? overview.data.stop.at !== null : undefined);
  /** An older version of the Studio could stop the posting alone. */
  const stopped = everything || (counted?.stopped.posting ?? false);
  /** Which Stop the owner sees; null: only the posting is stopped. */
  const at = counted ? counted.stopped.at : overview.data?.stop.at;
  const change = useMutation({
    mutationFn: async ({ stop, shown }: Pressed): Promise<Message> => {
      let failed: Error | undefined;
      try {
        await (stop
          ? api.stopAutopilot(true)
          : api.stopAutopilot(false, shown));
      } catch (error) {
        failed = error as Error;
      }
      // Asked again, whatever the answer was: only what is true now is said.
      return say(stop, await after(api).catch(() => undefined), failed);
    },
    onSuccess: toast,
    // It changes what nearly every page says.
    onSettled: () => cache.invalidateQueries(),
  });
  const ask = async (stop: boolean) => {
    // Another window can stop it while the question is open: this ends what is seen here.
    const shown = at;
    if (!stop && shown === undefined)
      return toast({
        kind: "error",
        text: "It is not known yet what is stopped",
        detail: "The Studio gave no answer. Try again in a moment.",
      });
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
                    ["send", <NothingGoesOut key="posts" />],
                  ]}
                />
                <p>
                  What is online stays online. The switch of a channel does
                  less: nothing new begins there, but what is being made and
                  what you planned yourself go on.
                </p>
              </>
            ),
            confirm: "Stop everything",
            cancel: "Keep going",
            danger: true,
          }
        : {
            title: shown === null ? "Go on with the posting?" : "Go on?",
            body: (
              <>
                {shown !== null && (
                  <p>Each channel goes on with the mode it had.</p>
                )}
                <Points
                  items={[
                    shown === null
                      ? ["send", "What is planned goes out at its hour again."]
                      : [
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
    if (yes) change.mutate({ stop, shown: shown ?? null });
  };
  return {
    stopped,
    /** Only the posting is, so topics and videos go on. */
    postingOnly: stopped && everything === false,
    pending: change.isPending,
    ask: (stop: boolean) => void ask(stop),
  };
}

/** What can be pressed now. With only the posting stopped, the rest can still be stopped. */
export const pressable = (its: { stopped: boolean; postingOnly: boolean }) =>
  its.postingOnly ? [false, true] : [!its.stopped];
export const pressLabel = (stop: boolean) =>
  stop ? "Stop everything" : "Go on";

/** The button, wherever it stands. */
export function StopButton({ className = "" }: { className?: string }) {
  const its = useStop();
  return pressable(its).map((stop) => (
    <button
      key={String(stop)}
      type="button"
      className={`btn ${stop ? "danger" : "primary"} ${className}`}
      aria-haspopup="dialog"
      title={pressLabel(stop)}
      disabled={its.pending}
      onClick={() => its.ask(stop)}
    >
      <Icon name={stop ? "stop" : "play"} size={13} />
      <span>{pressLabel(stop)}</span>
    </button>
  ));
}

/** At the foot of the menu, beside every page. */
export function StopRow() {
  const { overview } = useAutopilot();
  const { stopped, postingOnly } = useStop();
  const on = overview.data?.channels.filter((c) => c.on).length;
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
                : on === undefined
                  ? "What it does is not known now"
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
  const its = useStop();
  return pressable(its).map((stop) => (
    <button
      key={String(stop)}
      type="button"
      className={`btn ghost icon-only ${stop ? "stop-icon" : "go-icon"}`}
      aria-label={pressLabel(stop)}
      aria-haspopup="dialog"
      disabled={its.pending}
      onClick={() => its.ask(stop)}
    >
      <Icon name={stop ? "stop" : "play"} size={20} />
    </button>
  ));
}
