import {
  PLATFORM_LABELS,
  stillComes,
  type CalendarPost,
  type Platform,
  type PostAction,
  type PostPhase,
  type PostProblem,
} from "@media/schema";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { pasteLink, shortDay, timeOf } from "./calendar-week.js";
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
/** Nothing goes, or goes again, where the channel does not post (FR-PO-12). */
export const isListed = (p: CalendarPost) => p.obstacle?.type !== "off_list";
/** Posted through Buffer: the owner can look there too (ADR-M33). */
const hasTikTok = (posts: readonly CalendarPost[]) =>
  posts.some((p) => p.platform === "tiktok");
const isUnsure = (posts: readonly CalendarPost[]) =>
  posts.some((p) => p.problem === "unsure");

/** Left there with an hour: it goes online by itself, and nothing the Studio does stops it. */
const coming = (posts: readonly CalendarPost[], now: number) =>
  posts.filter((p) => stillComes(p.left?.at ?? null, now));
/** Left there with an hour, passed or not: the owner can remove it there. */
const wasLeft = (posts: readonly CalendarPost[]) =>
  posts.filter((p) => p.left?.at);
const itsHour = (p: CalendarPost) =>
  `${names([p])} has it with the hour ${on(new Date(p.left!.at!))}, and publishes it by itself unless you remove it there. Its account was disconnected, so the Studio cannot.`;

/** Why a platform does not have it. */
const refusal = (problem: PostProblem | null, name: string): string =>
  ({
    film_refused: `${name} refused the film.`,
    text_refused: `${name} refused the text. Change it in the publish pack first.`,
    no_film: "Its film is not stored any more, so the Studio cannot send it.",
    broken_film: "The film is broken, so the Studio does not send it.",
  })[problem as string] ?? `${name} refused it, twice.`;

/** It missed its hour: a question only where the channel posts. */
function late(
  its: readonly CalendarPost[],
  at: Date,
  also: string,
): [title: string, text: string] {
  const off = its.filter((p) => !isListed(p));
  const open = its.filter(isListed);
  const missed = `${names(its)} missed ${on(at)}.`;
  if (off.length === 0)
    return ["Too late to go out without asking", `${missed}${also}`];
  const why = ` This channel does not post on ${names(off)}, so nothing goes out there.`;
  return [
    open.length > 0
      ? "Too late to go out without asking"
      : `It does not go out on ${names(off)}`,
    `${missed}${why}${also}`,
  ];
}

export function says(
  { at, posts }: { at: Date; posts: readonly CalendarPost[] },
  phase: PostPhase,
  { lateHours, stopped }: { lateHours: number; stopped: boolean },
  channel: string,
  now: number,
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
          : `You can stop it any time before its hour.${
              // Buffer has nothing of it yet, so it cannot be changed there.
              hasTikTok(its)
                ? " Change it for TikTok here in the Studio, not in Buffer."
                : ""
            }`,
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
    case "ask": {
      const comes = coming(its, now);
      const open = its.filter((p) => !comes.includes(p));
      if (comes.length > 0)
        return [
          open.length > 0
            ? `Is it online on ${names(open)}?`
            : `${names(comes)} puts it online by itself`,
          `${comes.map(itsHour).join(" ")} Nothing is sent again before you say so.${also}`,
        ];
      return isUnsure(its)
        ? [
            `Is it online on ${names(its)}?`,
            `${wasLeft(its).length > 0 ? "Its account was disconnected with the video still there, so the Studio cannot see it." : hasTikTok(its) ? "The Studio got no clear answer from Buffer." : "The Studio got no clear answer."} Look there${hasTikTok(its) ? ", and in Buffer whether it still waits to go out" : ""}: nothing is sent again before you say so.${also}`,
          ]
        : late(its, at, also);
    }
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
    case "stopped": {
      const comes = coming(its, now);
      const open = its.filter((p) => p.left && !comes.includes(p));
      if (comes.length + open.length > 0)
        return [
          comes.length > 0
            ? `Stopped, but ${names(comes)} still publishes it`
            : "Stopped",
          [
            ...comes.map(itsHour),
            ...(open.length > 0
              ? [
                  `It may be online on ${names(open)}, where the Studio cannot see it: look there.`,
                ]
              : []),
            "The Studio sends nothing more.",
          ].join(" "),
        ];
      return [
        "Stopped",
        its.some((p) => p.stuck)
          ? "The Studio sends nothing more, but it could still go out:"
          : "It does not go out. Its hour is free again.",
      ];
    }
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
  now: time,
}: {
  at: Date;
  posts: readonly CalendarPost[];
  phase: PostPhase;
  channelId: string;
  posting: Posting;
  actions: PostActions;
  now: number;
}) {
  const { confirm } = useUi();
  const { act } = actions;
  const its = asked(posts, phase);
  const comes = coming(its, time);
  // Only of these "it is not there" can be the last word, and it posts them again.
  const settled = its.filter((p) => !comes.includes(p) && isListed(p));
  const left = its.map((p) => p.platform);
  const listed = its.filter(isListed);
  const again = listed.map((p) => p.platform);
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
    const there = listed.filter((p) => p.state === "handed");
    const early = there.length
      ? ` ${names(there)} has it already and publishes it at once instead of at ${timeOf(at)}. It does not go up twice.`
      : "";
    if (
      await confirm({
        title: "Post it now?",
        body: `It goes to ${names(listed)} right away. Once it is online it cannot be called back, only deleted there.${early}`,
        confirm: "Post it now",
      })
    )
      act("now", again);
  };
  const notThere = async () => {
    if (
      await confirm({
        title: `It is not on ${names(settled)}?`,
        body: `Look at the account itself, not only at a link. If it is there after all, it would be there twice.${hasTikTok(settled) ? " Look in Buffer too: what has an hour there still goes out." : ""}`,
        confirm: "It is not there: post it",
        danger: true,
      })
    )
      act(
        "not_there",
        settled.map((p) => p.platform),
      );
  };
  const removed = async () => {
    const those = wasLeft(its);
    if (
      await confirm({
        title: `You removed it from ${names(those)}?`,
        body: "Say so only once it is gone there. Else it could be there twice when you let it go out again.",
        confirm: "It is gone there",
        danger: true,
      })
    )
      act(
        "taken_back",
        those.map((p) => p.platform),
      );
  };
  const atPlatform = wasLeft(its).length > 0 && (
    <>
      {wasLeft(its).map(
        (p) =>
          p.left?.link && (
            <a
              key={p.platform}
              className="btn sm"
              href={p.left.link}
              target="_blank"
              rel="noreferrer"
            >
              Open it on {names([p])}
            </a>
          ),
      )}
      {button("I removed it there", () => void removed())}
    </>
  );
  const postNow = (kind = "") =>
    again.length > 0 && button("Post it now", () => void now(), kind, "send");
  const [one] = its;
  if (!one) return null;
  // Of a video the Autopilot made: one yes, on the page that shows all of it.
  const whole = one.autopilot && again.length > 0 && (
    <Link
      className="btn sm primary"
      to="/videos/$videoId/yes"
      params={{ videoId: one.videoId }}
    >
      {phase === "yes" ? "See it and say yes" : "See it and say when"}
    </Link>
  );
  const mayNow =
    !one.autopilot ||
    (one.autopilot.before === "yes" && one.autopilot.why === null);
  return (
    <div className="actions post-acts">
      {phase === "yes" && (
        <>
          {whole ||
            (again.length > 0 &&
              button(
                `Yes, post it ${on(at)}`,
                () => act("approve", again),
                "primary",
              ))}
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
      {["planned", "handed", "stop"].includes(phase) && mayNow && postNow()}
      {phase === "stopped" && atPlatform}
      {phase === "stopped" &&
        again.length > 0 &&
        button(
          "Let it go out after all",
          () => act("resume", again),
          "primary",
        )}
      {phase === "ask" &&
        (isUnsure(its) ? (
          <>
            {its.some((p) => !p.left?.at) &&
              button(
                "Look again",
                () => act("look", left),
                "primary",
                "refresh",
              )}
            {atPlatform}
            {settled.length > 0 &&
              button("It is not there: post it", () => void notThere())}
            {button("Leave it out", () => act("stop", left))}
          </>
        ) : (
          <>
            {whole || postNow("primary")}
            {!whole &&
              free &&
              again.length > 0 &&
              button(
                `Next free hour: ${shortDay(new Date(free))}, ${timeOf(new Date(free))}`,
                () => act("next", again),
              )}
            {button("Leave it out", () => actions.takeOff(left))}
          </>
        ))}
      {phase === "failed" &&
        again.length > 0 &&
        its.every(
          (p) => p.problem !== "no_film" && p.problem !== "broken_film",
        ) &&
        button(
          "Send a fresh copy",
          () => act("retry", again),
          "primary",
          "refresh",
        )}
      {phase === "held" &&
        (posting.stopped
          ? button(
              "Go on with everything",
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
              placeholder={pasteLink(platform)}
              value={link}
              onChange={(e) => setLink(e.target.value)}
            />
          </label>
        </Sheet>
      )}
    </>
  );
}

/** Its account wants a new sign-in before its hour: no post is promised without saying so. */
export function AccessNote({ post }: { post: CalendarPost }) {
  if (!post.accessEndsAt || isOut(post)) return null;
  const name = PLATFORM_LABELS[post.platform];
  return (
    <div className="post-note bad" role="status">
      <Icon name="alert" size={15} />
      <div>
        <b>The access to {name} ends before this hour</b>
        <span>
          It ends on {on(new Date(post.accessEndsAt))}. After that the Studio
          cannot send, stop or check this post, so sign in again before then.
        </span>
      </div>
      <div className="actions">
        <Link
          className="btn sm"
          to="/channels/$channelId"
          params={{ channelId: post.channelId }}
          search={{ tab: "accounts" }}
        >
          See the accounts
        </Link>
      </div>
    </div>
  );
}

/** Its platform is not on the channel's list: why it does not go out, and where to change that. */
export function OffListNote({ post }: { post: CalendarPost }) {
  if (post.obstacle?.type !== "off_list") return null;
  const name = PLATFORM_LABELS[post.platform];
  return (
    <div className="post-note" role="status">
      <Icon name="info" size={15} />
      <div>
        <b>This channel does not post on {name}</b>
        <span>
          It is not on the channel’s list of platforms, so nothing goes out
          there. Once it is on the list again, you can let this post go out
          after all.
        </span>
      </div>
      <div className="actions">
        <Link
          className="btn sm"
          to="/channels/$channelId"
          params={{ channelId: post.channelId }}
          search={{ tab: "basics" }}
        >
          See its platforms
        </Link>
      </div>
    </div>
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
          {post.platform === "tiktok"
            ? "It was being sent, and Buffer gives no clear answer. The Studio goes on looking. To be sure, look at the account in the TikTok app, and delete it there if it is online."
            : `It has not given it back or taken the change yet. The Studio goes on trying. To be sure, do it on ${name}.`}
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
