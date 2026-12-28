import {
  AUTOPILOT_RANGES,
  FAILURES_BEFORE_PAUSE,
  type AutopilotForAll,
  type AutopilotForAllChange,
} from "@media/schema";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useApi } from "./api.js";
import { Card, count, Stepper, useAutopilot } from "./autopilot-parts.js";
import { Icon, type IconName } from "./icons.js";
import { QueryState } from "./status.js";
import { PageHead, useUi } from "./ui.js";
import "./autopilot-channel.css";

// What holds in every mode, and the two limits the owner sets for all channels
// (PRD FR-AP-2, FR-AP-3).

const ALWAYS: readonly [IconName, string, string][] = [
  [
    "stop",
    "One Stop for everything",
    "It works at once, for searching, making and posting.",
  ],
  [
    "alert",
    `Pause after ${FAILURES_BEFORE_PAUSE} failures in a row`,
    "Per channel. It tells you and waits.",
  ],
  [
    "film",
    "A broken film is never posted",
    "No sound, a missing picture, a film that stops: not even with your yes.",
  ],
  [
    "copy",
    "Never the same video twice",
    "Before it sends again, it looks whether the video is already online.",
  ],
  [
    "hand",
    "A sensitive topic never goes out without your yes",
    "Per channel: it asks you, or leaves the topic out.",
  ],
  [
    "book",
    "Every number needs a source",
    "If the sources contradict each other on the main point, you decide.",
  ],
  [
    "cpu",
    "It never buys anything",
    "When your subscriptions are used up, it waits.",
  ],
  [
    "person",
    "No account, no new video",
    "Unless you say that you post by hand.",
  ],
];

function Rule({
  icon,
  title,
  note,
  children,
}: {
  icon: IconName;
  title: string;
  note: string;
  children: ReactNode;
}) {
  return (
    <li>
      <Icon name={icon} />
      <div>
        <b>{title}</b>
        <small>{note}</small>
      </div>
      {children}
    </li>
  );
}

export function AutopilotGuardrailsPage() {
  const api = useApi();
  const { toast } = useUi();
  const { overview, saved } = useAutopilot();
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  const change = useMutation({
    mutationFn: (set: AutopilotForAllChange) => api.changeAutopilotForAll(set),
    onSuccess: saved,
    onError: (error) => {
      // Another window may have changed it: show what holds.
      void overview.refetch();
      toast({
        kind: "error",
        text: "The limit did not change",
        detail: error.message,
      });
    },
  });
  const forAll = overview.data?.forAll;
  /** Saved at once, for all channels: so there is a way back. */
  const set = (part: Partial<AutopilotForAll>, text: string) => {
    const from = forAll!;
    // The way back is for this limit only, not for the other one.
    const back = Object.fromEntries(
      (Object.keys(part) as (keyof AutopilotForAll)[]).map((k) => [k, from[k]]),
    );
    change.mutate(
      { ...part, from },
      {
        onSuccess: ({ decision }) =>
          toast({
            text,
            detail: "It counts from now on, for all channels",
            ...(decision && {
              action: {
                label: "Undo",
                run: () => change.mutate({ ...back, undoes: decision }),
              },
            }),
          }),
      },
    );
  };
  const on = new Set(
    overview.data?.channels.filter((c) => c.on).map((c) => c.channelId),
  );
  const running = channels.data?.filter((c) => on.has(c.id)) ?? [];
  return (
    <section className="ap">
      <PageHead title="Guardrails">
        They hold for every channel on Autopilot, in every mode, also in Full
        auto.
      </PageHead>
      <div className="ap-cols">
        <div>
          <Card title="Always on" bare>
            <ul className="ap-rules">
              {ALWAYS.map(([icon, title, note]) => (
                <Rule key={title} icon={icon} title={title} note={note}>
                  <span className="chip">
                    <Icon name="lock" size={11} />
                    Always on
                  </span>
                </Rule>
              ))}
            </ul>
          </Card>
        </div>
        <div>
          <QueryState
            pending={overview.isPending}
            shape="settings"
            error={overview.error}
            retry={overview.refetch}
          />
          {forAll && (
            <Card title="For all channels, you set them" bare>
              <ul className="ap-rules">
                <Rule
                  icon="calendar"
                  title="At most"
                  note="New videos it starts a day, on all channels together. What you start yourself does not count."
                >
                  <Stepper
                    label="videos a day"
                    value={forAll.dailyMax}
                    text={`${forAll.dailyMax} a day`}
                    range={AUTOPILOT_RANGES.dailyMax}
                    disabled={change.isPending}
                    onChange={(dailyMax) =>
                      set(
                        { dailyMax },
                        `At most ${count(dailyMax, "video")} a day`,
                      )
                    }
                  />
                </Rule>
                <Rule
                  icon="cpu"
                  title="Its share of the AI"
                  note="No new video starts by itself when Claude or Codex would pass this much of its week. The rest is for you."
                >
                  <Stepper
                    label="share of the week"
                    value={forAll.weekShare}
                    text={`${forAll.weekShare} %`}
                    range={AUTOPILOT_RANGES.weekShare}
                    step={5}
                    disabled={change.isPending}
                    onChange={(weekShare) =>
                      set({ weekShare }, `${weekShare} % of the AI’s week`)
                    }
                  />
                </Rule>
              </ul>
            </Card>
          )}
          <Card title="Per channel, you set them">
            <p>
              Points a topic needs, words it must not touch, the first videos
              that wait for you, what happens after a fault.
            </p>
            {running.length > 0 ? (
              <div className="ap-buttons">
                {running.map((c) => (
                  <Link
                    key={c.id}
                    className="btn sm"
                    to="/autopilot/$channelId"
                    params={{ channelId: c.id }}
                  >
                    {c.name}
                  </Link>
                ))}
              </div>
            ) : (
              <p className="hint">No channel is on Autopilot yet.</p>
            )}
          </Card>
        </div>
      </div>
    </section>
  );
}
