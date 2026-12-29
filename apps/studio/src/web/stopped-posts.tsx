import {
  PLATFORM_LABELS,
  type PlatformStops,
  type StoppedPost,
} from "@media/schema";
import { Link } from "@tanstack/react-router";
import { Icon } from "./icons.js";
import type { Confirmation } from "./ui.js";

// Taking a platform off a channel stops its open posts (PRD FR-PO-12): the
// question before it, and what became of them.

const posts = (n: number) =>
  n === 1 ? "1 planned post" : `${n} planned posts`;

export function stopsQuestion(stops: PlatformStops): Confirmation {
  const names = stops.map((s) => PLATFORM_LABELS[s.platform]).join(" and ");
  const one = stops.length === 1 && stops[0]!.posts === 1;
  return {
    title: `Take ${names} off this channel?`,
    body: (
      <>
        {stops.map((s) => (
          <p key={s.platform}>
            {posts(s.posts)} on {PLATFORM_LABELS[s.platform]}{" "}
            {s.posts === 1 ? "is" : "are"} stopped.
          </p>
        ))}
        <p>
          A video that waits there already is taken back. What is online stays.
          Adding the platform again later does not bring{" "}
          {one ? "this post" : "these posts"} back by itself.
        </p>
      </>
    ),
    confirm: one ? "Save and stop it" : "Save and stop them",
    danger: true,
  };
}

const became = (what: StoppedPost["what"], name: string): string =>
  ({
    stopped: "stopped.",
    there: `stopped, but ${name} has not given it back yet, so it may still go online there. The Studio goes on trying, and tells you if it cannot.`,
    unsure: `was being sent at that moment, so it may be online on ${name}. The Studio looks, and its page shows what it found.`,
    online: `is online on ${name} already, and stays.`,
  })[what];

/** Those that need a look come first. */
export function StoppedPosts({
  posts: all,
  onClose,
}: {
  posts: readonly StoppedPost[];
  onClose: () => void;
}) {
  const open = all.filter((p) => p.what !== "stopped");
  const n = all.filter((p) => p.what !== "online").length;
  return (
    <div
      className={open.length > 0 ? "post-note warn" : "post-note"}
      role="status"
    >
      <Icon name={open.length > 0 ? "warning" : "stop"} size={15} />
      <div>
        <b>{n === 1 ? "1 post is stopped" : `${n} posts are stopped`}</b>
        <ul className="stopped-posts">
          {[...open, ...all.filter((p) => p.what === "stopped")].map((p) => {
            const name = PLATFORM_LABELS[p.platform];
            return (
              <li key={`${p.videoId}/${p.platform}`}>
                {p.what === "stopped" ? (
                  `${p.title}, ${name}: `
                ) : (
                  <>
                    <Link
                      to="/posts/$videoId/$platform"
                      params={{ videoId: p.videoId, platform: p.platform }}
                    >
                      {p.title}, {name}
                    </Link>
                    :{" "}
                  </>
                )}
                {became(p.what, name)}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="actions">
        <button type="button" className="btn sm" onClick={onClose}>
          OK
        </button>
      </div>
    </div>
  );
}
