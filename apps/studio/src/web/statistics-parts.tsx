import {
  PLATFORM_LABELS,
  PostingPlatform,
  type Compared,
  type NumbersProblem,
} from "@media/schema";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { shortDay } from "./calendar-week.js";
import { TIKTOK_LOST } from "./channel-accounts.js";
import { Stroke } from "./chart.js";
import { Icon, type IconName } from "./icons.js";
import { PlatformIcon } from "./platform-icon.js";

// What both statistics pages say in the same words (PRD FR-ST-2).

export const DAY = 24 * 60 * 60_000;
/** Before this age the numbers jump around. */
export const EARLY_MS = 2 * DAY;
export const NUMBERS_REFRESH_MS = 5 * 60_000;
export const PLATFORMS = PostingPlatform.options;

/** Short: beside a number there is little room. */
export const nameOf = (p: PostingPlatform) =>
  p === "youtube_shorts" ? "YouTube" : PLATFORM_LABELS[p];
export const count = (n: number) => n.toLocaleString("en-GB");
export const dayOn = (iso: string) => shortDay(new Date(iso));
export const times = (k: number) =>
  `${k >= 10 ? Math.round(k) : k.toFixed(1)}×`;
export const isAbout = (k: number) => k > 0.85 && k < 1.15;

/** Said with its age, or it would look like the total. */
export const againstUsual = (c: Compared) =>
  `after ${c.days} days ${isAbout(c.times) ? "about" : times(c.times)} this channel’s usual`;

export const Key = ({
  platform,
  line = false,
}: {
  platform: PostingPlatform;
  /** As the chart draws it. */
  line?: boolean;
}) => (
  <span className="key">
    {line ? <Stroke id={platform} /> : <i className={`on-${platform}`} />}
    <PlatformIcon platform={platform} decorative size={13} />
    {nameOf(platform)}
  </span>
);

export const Nope = ({ children }: { children: ReactNode }) => (
  <span className="nope">{children}</span>
);

export const Card = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <section className="card">
    <div className="card-head">
      <h2>{title}</h2>
    </div>
    <div className="card-body">{children}</div>
  </section>
);

export function Tile({
  platform,
  value,
  children,
}: {
  platform: PostingPlatform;
  /** Null: there is none. */
  value: number | null;
  children: ReactNode;
}) {
  return (
    <div className="tile">
      <Key platform={platform} />
      {value === null ? (
        <b className="none" aria-hidden="true">
          –
        </b>
      ) : (
        <b>{count(value)}</b>
      )}
      <small>{children}</small>
    </div>
  );
}

export const StatNote = ({
  icon = "info",
  title,
  children,
  action,
}: {
  icon?: IconName;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) => (
  <div className="post-note" role="note">
    <Icon name={icon} size={15} />
    <div>
      <b>{title}</b>
      <span>{children}</span>
    </div>
    {action}
  </div>
);

export const AsTable = ({
  head,
  rows,
  note,
}: {
  head: readonly string[];
  /** The first of each row is what it is about. */
  rows: readonly (readonly ReactNode[])[];
  note?: string;
}) => (
  <details className="as-table">
    <summary>Show as a table</summary>
    {note && <p className="hint">{note}</p>}
    <NumbersTable label="Table" head={head} rows={rows} />
  </details>
);

/** In a box of its own, where the names stay and the numbers scroll. */
export const NumbersTable = ({
  label,
  head,
  rows,
}: {
  label: string;
  head: readonly ReactNode[];
  rows: readonly (readonly ReactNode[])[];
}) => (
  // It scrolls: so the keyboard must reach it.
  <div className="table-scroll" tabIndex={0} role="group" aria-label={label}>
    <table className="numbers-table">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={i} scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([about, ...cells], i) => (
          <tr key={i}>
            <th scope="row">{about}</th>
            {cells.map((c, k) => (
              <td key={k}>{c}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** Why a post is not read now. Its old numbers stay. */
const PROBLEMS: Record<NumbersProblem, (name: string) => string> = {
  no_link: () =>
    "You posted it by hand. With its link, the Studio can read its numbers.",
  off: (name) => `No ${name} account is connected.`,
  sign_in: (name) => `${name} wants you to sign in again.`,
  account_refused: (name) =>
    `${name} does not let this account read its numbers.`,
  other_account: (name) =>
    `Another ${name} account is connected now than the one it was read with.`,
  not_found: (name) =>
    `The connected ${name} account has no post at the link you gave.`,
  gone: (name) => `${name} does not have the post any more.`,
  refused: (name) => `${name} does not tell its numbers.`,
  odd_answer: (name) =>
    `${name} answered something the Studio does not understand. It asks again.`,
  no_answer: (name) => `${name} did not answer. The Studio asks again.`,
  limit: (name) =>
    `${name} wants fewer questions for now. The Studio asks again later.`,
};
/** TikTok is read through Buffer, which lists the posts of the account (ADR-M33). */
const TIKTOK: Partial<typeof PROBLEMS> = {
  sign_in: () => `${TIKTOK_LOST.sign_in}.`,
  not_found: () =>
    "Buffer lists no post at the link you gave. Paste the full link, with /video/ and a number in it: a short one (vm.tiktok.com) cannot be matched. A new post can take a day.",
  gone: () => "Buffer does not list this TikTok post any more.",
  account_refused: () =>
    "Buffer does not let the Studio read these numbers. Check that Buffer still has the account, and that the key allows insightsRead; if not, replace the key. The Studio asks again within a day.",
};
/** What can be done about it, and where. */
const FIXES: Partial<Record<NumbersProblem, [text: string, where: string]>> = {
  no_link: ["Add its link", "calendar"],
  not_found: ["Check its link", "calendar"],
  off: ["See the accounts", "accounts"],
  sign_in: ["Sign in", "accounts"],
  account_refused: ["See the accounts", "accounts"],
  other_account: ["See the accounts", "accounts"],
};

export function ProblemNote({
  platform,
  problem,
  readAt,
  channelId,
  videoId,
}: {
  platform: PostingPlatform;
  problem: NumbersProblem;
  readAt: string | null;
  channelId: string;
  videoId: string;
}) {
  const name = nameOf(platform);
  const [text, where] =
    // Its key is replaced there: TikTok has no sign-in.
    FIXES[platform === "tiktok" && problem === "sign_in" ? "off" : problem] ??
    [];
  return (
    <StatNote
      title={((platform === "tiktok" && TIKTOK[problem]) || PROBLEMS[problem])(
        name,
      )}
      icon={where ? "alert" : "info"}
      action={
        where === "calendar" ? (
          <Link
            className="btn sm"
            to="/calendar"
            // The calendar goes to the week of that post itself.
            search={{ video: videoId, platform }}
          >
            {text}
          </Link>
        ) : (
          where && (
            <Link
              className="btn sm"
              to="/channels/$channelId"
              params={{ channelId }}
              search={{ tab: "accounts" }}
            >
              {text}
            </Link>
          )
        )
      }
    >
      {readAt
        ? `Its numbers here are from ${dayOn(readAt)}.`
        : "There are no numbers from there yet."}
    </StatNote>
  );
}
