import {
  PLATFORM_LABELS,
  type CalendarPost,
  type Platform,
  type PostAction,
  type PostPhase,
  type PostProblem,
} from "@media/schema";
import { useState } from "react";
import { shortDay, timeOf } from "./calendar-week.js";
import { Icon, type IconName } from "./icons.js";
import type { Posting } from "./posting.js";
import { Sheet } from "./sheet.js";
import { useUi } from "./ui.js";

// What a post of the Studio says about itself, and what the owner can do about
// it (PRD FR-PO-5 to FR-PO-7): the same words and buttons in the calendar and
// on the page of one post.

const names = (posts: readonly { platform: Platform }[]) =>
  posts.map((p) => PLATFORM_LABELS[p.platform]).join(", ");
const on = (at: Date) => `${shortDay(at)} at ${timeOf(at)}`;
const isOut = (p: CalendarPost) => p.postedAt !== null;

/** Those the words and the buttons are about: in a question, one kind at a time. */
export function asked(posts: readonly CalendarPost[], phase: PostPhase) {
  const its = posts.filter((p) => !isOut(p));
  if (phase === "failed") return its.filter((p) => p.state === "failed");
  if (phase !== "ask") return its;
  const waiting = its.filter((p) => ["ask", "planned"].includes(p.state));
  const unsure = waiting.filter((p) => p.problem === "unsure");
  return unsure.length > 0 ? unsure : waiting;
}
const isUnsure = (posts: readonly CalendarPost[]) =>
  posts.some((p) => p.problem === "unsure");

/** Why a platform does not have it. */
const refusal = (problem: PostProblem | null, name: string): string =>
  ({
    film_refused: `${name} refused the film.`,
    text_refused: `${name} refused the text. Change it in the publish pack first.`,
    no_film: "Its film is not stored any more, so the Studio cannot send it.",
  })[problem as string] ?? `${name} refused it, twice.`;

export function says(
  { at, posts }: { at: Date; posts: readonly CalendarPost[] },
  phase: PostPhase,
  { lateHours, stopped }: { lateHours: number; stopped: boolean },
  channel: string,
): [title: string, text: string] {
  const its = asked(posts, phase);
  const online = posts.filter(isOut);
  const also = online.length ? ` It is online on ${names(online)}.` : "";
  switch (phase) {
    case "yes":
      return [
        "Waits for your yes",
        `Nothing goes out before you say so. Its hour is ${on(at)}.`,
      ];
    case "stop":
      return [
        `Goes out at ${timeOf(at)} unless you stop it`,
        "If you do nothing, it goes out.",
      ];
    case "planned":
    case "handed": {
      const there = its.filter((p) => p.state === "handed");
      return [
        `Goes out ${on(at)}`,
        there.length
          ? `${names(there)} has it already and publishes it by itself. You can still stop it.`
          : "You can stop it any time before its hour.",
      ];
    }
    case "sending":
      return [
        "Posting now",
        "This takes a minute or two. The Studio then checks that it is online.",
      ];
    case "late":
      return [
        "Late, and it still goes out",
        `It goes out by itself in a moment. Until ${timeOf(new Date(at.getTime() + lateHours * 3_600_000))} the Studio does not need to ask you.`,
      ];
    case "ask":
      return isUnsure(its)
        ? [
            `Is it online on ${names(its)}?`,
            `The Studio got no clear answer. Look there: nothing is sent again before you say so.${also}`,
          ]
        : [
            "Too late to go out without asking",
            `${names(its)} missed ${on(at)}.${also}`,
          ];
    case "failed":
      return [
        `Not on ${names(its)}`,
        `${refusal(its[0]?.problem ?? null, names(its.slice(0, 1)))}${also}`,
      ];
    case "held":
      return [
        "On hold",
        stopped
          ? "All posting is stopped. Nothing goes out until you switch it on again."
          : `Posting is paused for ${channel}.`,
      ];
    case "stopped":
      return [
        "Stopped",
        its.some((p) => p.stuck)
          ? "The Studio sends nothing more, but it could still go out:"
          : "It does not go out. Its hour is free again.",
      ];
    default:
      return ["Online", `Its hour was ${on(at)}. The Studio checked it.`];
  }
}

export interface PostActions {
  pending: boolean;
  move: (platforms: Platform[], to: Date) => void;
  takeOff: (platforms: Platform[]) => void;
  act: (action: PostAction["action"], platforms: Platform[]) => void;
  /** It is out, and where; or not after all. */
  tick: (platform: Platform, posted: boolean, link?: string | null) => void;
}

/** The buttons that fit the state; the first one is the main one. */
export function PostButtons({
  at,
  posts,
  phase,
  channelId,
  posting,
  actions,
}: {
  at: Date;
  posts: readonly CalendarPost[];
  phase: PostPhase;
  channelId: string;
  posting: Posting;
  actions: PostActions;
}) {
  const { confirm } = useUi();
  const { act } = actions;
  const its = asked(posts, phase);
  const left = its.map((p) => p.platform);
  const [free] = posting.of(channelId)?.next ?? [];
  const button = (
    label: string,
    run: () => void,
    kind = "",
    icon?: IconName,
  ) => (
    <button
      type="button"
      className={`btn sm ${kind}`}
      disabled={actions.pending || posting.pending}
      onClick={run}
    >
      {icon && <Icon name={icon} size={13} />}
      {label}
    </button>
  );
  const now = async () => {
    const there = its.filter((p) => p.state === "handed");
    const early = there.length
      ? ` ${names(there)} has it already and publishes it at once instead of at ${timeOf(at)}. It does not go up twice.`
      : "";
    if (
      await confirm({
        title: "Post it now?",
        body: `It goes to ${names(its)} right away. Once it is online it cannot be called back, only deleted there.${early}`,
        confirm: "Post it now",
      })
    )
      act("now", left);
  };
  const notThere = async () => {
    if (
      await confirm({
        title: `It is not on ${names(its)}?`,
        body: `Look at the account itself, not only at a link. If it is there after all, it would be there twice.`,
        confirm: "It is not there: post it",
        danger: true,
      })
    )
      act("not_there", left);
  };
  const postNow = (kind = "") =>
    button("Post it now", () => void now(), kind, "send");
  if (its.length === 0) return null;
  return (
    <div className="actions post-acts">
      {phase === "yes" && (
        <>
          {button(
            `Yes, post it ${on(at)}`,
            () => act("approve", left),
            "primary",
          )}
          {button("Not this one", () => act("stop", left))}
        </>
      )}
      {["planned", "handed", "stop", "late", "sending"].includes(phase) &&
        button(
          "Stop it",
          () => act("stop", left),
          phase === "stop" ? "danger-solid" : "danger",
          "stop",
        )}
      {["planned", "handed", "stop"].includes(phase) && postNow()}
      {phase === "stopped" &&
        button("Let it go out after all", () => act("resume", left), "primary")}
      {phase === "ask" &&
        (isUnsure(its) ? (
          <>
            {button(
              "Look again",
              () => act("look", left),
              "primary",
              "refresh",
            )}
            {button("It is not there: post it", () => void notThere())}
            {button("Leave it out", () => act("stop", left))}
          </>
        ) : (
          <>
            {postNow("primary")}
            {free &&
              button(
                `Next free hour: ${shortDay(new Date(free))}, ${timeOf(new Date(free))}`,
                () => act("next", left),
              )}
            {button("Leave it out", () => actions.takeOff(left))}
          </>
        ))}
      {phase === "failed" &&
        its.every((p) => p.problem !== "no_film") &&
        button(
          "Send a fresh copy",
          () => act("retry", left),
          "primary",
          "refresh",
        )}
      {phase === "held" &&
        (posting.stopped
          ? button(
              "Switch posting on",
              () => posting.setStopped(false),
              "primary",
            )
          : button(
              "Go on posting",
              () => posting.pause(channelId, false),
              "primary",
            ))}
    </div>
  );
}

/** "I posted it myself", for one platform: then the Studio does not. */
export function PostedMyself({
  platform,
  unsure,
  actions,
}: {
  platform: Platform;
  /** The question is only whether it is there. */
  unsure: boolean;
  actions: PostActions;
}) {
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState("");
  const name = PLATFORM_LABELS[platform];
  const label = unsure ? "It is online" : "I posted it myself";
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        className="btn ghost sm"
        aria-label={`${label} on ${name}`}
        aria-haspopup="dialog"
        disabled={actions.pending}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      {open && (
        <Sheet
          title={
            unsure ? `It is online on ${name}` : `You posted it on ${name}`
          }
          light={link === ""}
          onClose={close}
          actions={
            <>
              <button type="button" className="btn" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  close();
                  actions.tick(platform, true, link.trim() || null);
                }}
              >
                Mark it as posted
              </button>
            </>
          }
        >
          <p>Then the Studio does not post it there again.</p>
          <label className="field">
            <span>Link (optional)</span>
            <input
              className="input"
              type="url"
              inputMode="url"
              placeholder="Paste the link"
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
          </label>
        </Sheet>
      )}
    </>
  );
}

/** A platform still has what should not go out: it is said, with the way there. */
export function StuckNote({
  post,
  link,
  actions,
}: {
  post: CalendarPost;
  link: string | null;
  actions: PostActions;
}) {
  if (!post.stuck || isOut(post)) return null;
  const name = PLATFORM_LABELS[post.platform];
  return (
    <div className="post-note bad" role="status">
      <Icon name="alert" size={15} />
      <div>
        <b>{name} may still publish it</b>
        <span>
          The Studio could not take it back or change it there, and goes on
          trying. To be sure, do it on {name}.
        </span>
      </div>
      <div className="actions">
        {link && (
          <a className="btn sm" href={link} target="_blank" rel="noreferrer">
            Open it on {name}
          </a>
        )}
        {post.state === "stopped" && (
          <button
            type="button"
            className="btn sm"
            disabled={actions.pending}
            onClick={() => actions.act("taken_back", [post.platform])}
          >
            I took it back there
          </button>
        )}
      </div>
    </div>
  );
}
