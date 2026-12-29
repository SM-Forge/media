import {
  latestSteps,
  isBroken,
  type CheckedFilm,
  obstacles,
  PLATFORM_LABELS,
  POST_LIMITS,
  PostingPlatform,
  postTexts,
  PublishPackOutput,
  type CalendarPost,
  type ChannelAccounts,
  type Obstacle,
  type PackTextsAction,
  type Platform,
  type Posts,
  type PostText,
  type Step,
  type VideoDetail,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { useCopy } from "./copy.js";
import { Icon } from "./icons.js";
import { PlatformIcon } from "./platform-icon.js";
import { useIsSample } from "./sample.js";
import "./platform-texts.css";

// What each platform gets (PRD FR-PP-2, FR-PO-11): the texts of a pack below
// each other, what stops a platform, and the owner's own words.

/** The three the Studio can post to first; TikTok, which stays by hand, last. */
const ORDER: readonly Platform[] = [...PostingPlatform.options, "tiktok"];

type Account = ChannelAccounts["accounts"][number]["state"] | "off";
type Fields = Record<string, string>;

/**
 * What the owner typed and did not save. A saved text is a new version of the
 * step, and the page of a version starts anew: the others' words must not go.
 */
const drafts = new Map<string, Fields>();
/** The card the cursor goes to once it is there; after a save, that of the next version. */
let next: { card: string; after?: string } | undefined;

/** The newest version, or the last good one below versions that failed. */
function isOpen(video: VideoDetail, step: Step): boolean {
  return (
    ["in_progress", "done"].includes(video.status) &&
    ["waiting_owner", "approved"].includes(step.status) &&
    video.steps.every(
      (s) =>
        s.kind !== step.kind ||
        s.version <= step.version ||
        s.status === "failed",
    )
  );
}

function useTexts(video: VideoDetail, step: Step, onSaved?: () => void) {
  const api = useApi();
  const queryClient = useQueryClient();
  const sample = useIsSample(video.channelId);
  const change = useMutation({
    mutationFn: (action: PackTextsAction) => api.packTexts(step.id, action),
    // Here and not at the click: the card is gone once the new version shows.
    onSuccess: (updated, action) => {
      if (action.action === "save") onSaved?.();
      queryClient.setQueryData(["video", video.id], updated);
    },
  });
  return { change, open: !sample && isOpen(video, step) };
}

/** The zip is made by the worker: after a change by hand it has the words from before. */
export function OldZip({
  video,
  step,
  pack,
}: {
  video: VideoDetail;
  step: Step;
  pack: PublishPackOutput;
}) {
  const { change, open } = useTexts(video, step);
  const [made] = video.steps
    .filter((s) => s.kind === step.kind)
    .sort((a, b) => a.version - b.version)
    .flatMap((s) => PublishPackOutput.safeParse(s.output).data ?? [])
    .filter((p) => p.zipAssetId === pack.zipAssetId);
  if (!made || JSON.stringify(made.posts) === JSON.stringify(pack.posts))
    return null;
  return (
    <div className="old-zip">
      <p className="muted">The zip has the texts from before your change.</p>
      {open && (
        <button
          type="button"
          className="btn sm"
          disabled={change.isPending}
          onClick={() => change.mutate({ action: "zip" })}
        >
          Make the zip again
        </button>
      )}
      <Problems error={change.error} />
    </div>
  );
}

const lengthOf = (seconds: number) => {
  // Up, so that a film just over a limit does not read as the limit.
  const s = Math.ceil(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** What stops a platform, for the owner to read. */
export function wordsOf(o: Obstacle, name: string): string {
  switch (o.type) {
    case "off_list":
      return `This channel does not post on ${name}: it is not on its list of platforms.`;
    case "account":
      return {
        off: `No ${name} account is connected.`,
        sign_in: `${name} wants you to sign in again.`,
        refused: `${name} refuses posts from this account.`,
      }[o.state];
    case "film":
      return `The film is ${lengthOf(o.seconds)} long. ${name} takes ${lengthOf(o.max)} at most, so it is left out there.`;
    case "broken_film":
      return "The film is broken, so it goes nowhere. Make the final again.";
    case "no_text":
      return `There is no text for ${name} yet.`;
    case "too_long":
      return `The ${o.field} is ${o.over} ${o.over === 1 ? "character" : "characters"} too long.`;
    case "refused_characters":
      return `The ${o.field} has < or >, which ${name} refuses.`;
  }
}
const FIX = { off: "Connect it", sign_in: "Sign in", refused: "See why" };

function Field({
  name,
  text,
  value,
  open,
  onChange,
}: {
  /** "Instagram caption" */
  name: string;
  text: PostText;
  value: string;
  open: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const { field, limit, tail } = text;
  const whole = `${value.trim()}${tail}`;
  const { copied, failed, copy } = useCopy(whole);
  const over = limit !== null && whole.length > limit;
  // The browsers that size a field by its text do so; for the others, a guess.
  const rows = value
    .split("\n")
    .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 60)), 0);
  return (
    <div className="pack-text">
      <header>
        <label htmlFor={id}>{field}</label>
        <span id={`${id}-n`} className={over ? "mono over" : "mono muted"}>
          {whole.length}
          {limit === null ? " characters" : ` / ${limit}`}
        </span>
      </header>
      <textarea
        id={id}
        name={`${text.platform}-${field}`}
        aria-label={name}
        aria-describedby={`${id}-n${tail ? ` ${id}-t` : ""}`}
        aria-invalid={over || undefined}
        rows={rows}
        readOnly={!open}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {tail && (
        <p id={`${id}-t`} className="pack-tags muted">
          <span className="sr-only">Ends with: </span>
          {tail.trim()}
        </p>
      )}
      {failed && (
        <p role="alert" className="error">
          The browser did not allow the copy. Select the text to copy it.
        </p>
      )}
      <button
        type="button"
        className={copied ? "btn sm copied" : "btn sm"}
        aria-label={copied ? `Copied: the ${name}` : `Copy the ${name}`}
        disabled={!value.trim()}
        onClick={copy}
      >
        <Icon name={copied ? "check" : "copy"} size={13} />
        {copied ? "Copied" : `Copy the ${field}`}
      </button>
    </div>
  );
}

function PlatformCard({
  video,
  step,
  pack,
  platform,
  account,
  listed,
  post,
}: {
  video: VideoDetail;
  step: Step;
  pack: PublishPackOutput;
  platform: Platform;
  /** Undefined: accounts cannot be connected, so the owner posts by hand. */
  account: Account | undefined;
  /** On the channel's list; else only what was planned or posted there is shown. */
  listed: boolean;
  post: CalendarPost | undefined;
}) {
  const { change, open } = useTexts(video, step, () => {
    next = { card: key, after: step.id };
    type(undefined);
  });
  const card = useRef<HTMLElement>(null);
  const key = `${video.id}/${platform}`;
  const [draft, setDraft] = useState(() => drafts.get(key));
  const type = (words: Fields | undefined) => {
    if (words) drafts.set(key, words);
    else drafts.delete(key);
    setDraft(words);
  };
  const field = (name: string) =>
    card.current?.querySelector<HTMLTextAreaElement>(
      `[name="${platform}-${name}"]`,
    );
  const firstField = Object.keys(POST_LIMITS[platform])[0]!;
  useEffect(() => {
    if (next?.card !== key || next.after === step.id) return;
    next = undefined;
    field(firstField)?.focus();
  });

  const name = PLATFORM_LABELS[platform];
  const stored = pack.posts[platform] as Fields | null | undefined;
  const now = open && draft ? draft : stored;
  // A field that is empty is one the owner still writes.
  const texts = now
    ? postTexts({ ...pack.posts, [platform]: now }, pack.hashtags).filter(
        (t) => t.platform === platform,
      )
    : [];
  const changed =
    open &&
    !!draft &&
    Object.entries(draft).some(([f, text]) => text !== (stored?.[f] ?? ""));
  const empty = texts.find((t) => !t.body.trim());
  const stops: Obstacle[] = post?.postedAt
    ? []
    : !listed
      ? [{ type: "off_list" }]
      : platform === "tiktok"
        ? // By hand, so only its text can be wrong.
          texts.flatMap(({ field, limit, file }) =>
            limit !== null && file.text.length > limit
              ? [
                  {
                    type: "too_long" as const,
                    field,
                    over: file.text.length - limit,
                  },
                ]
              : [],
          )
        : obstacles(platform, {
            account,
            ...filmOf(video),
            texts,
          });
  if (platform === "tiktok" && listed && !now) stops.push({ type: "no_text" });
  const wrong = texts.find((t) =>
    stops.some((o) => "field" in o && o.field === t.field),
  );
  const write = () => {
    type(
      Object.fromEntries(
        Object.keys(POST_LIMITS[platform]).map((f) => [f, ""]),
      ),
    );
    next = { card: key };
  };
  const save = () => {
    const first = wrong ?? empty;
    if (first) return field(first.field)?.focus();
    change.mutate({
      action: "save",
      posts: { [platform]: draft } as Partial<Posts>,
    });
  };

  const fix = (o: Obstacle): ReactNode => {
    if (o.type === "account")
      return (
        <Link
          className="btn sm"
          to="/channels/$channelId"
          params={{ channelId: video.channelId }}
          search={{ tab: "accounts" }}
          aria-label={`${FIX[o.state]}: ${name}`}
        >
          {FIX[o.state]}
        </Link>
      );
    if (o.type === "off_list")
      return (
        <Link
          className="btn sm"
          to="/channels/$channelId"
          params={{ channelId: video.channelId }}
          search={{ tab: "basics" }}
        >
          See its platforms
        </Link>
      );
    if (!open || o.type === "film" || o.type === "broken_film") return null;
    if (o.type === "no_text")
      return (
        <div className="actions">
          <button
            type="button"
            className="btn sm"
            aria-label={`Write the ${name} text yourself`}
            onClick={write}
          >
            Write it
          </button>
          <button
            type="button"
            className="btn sm"
            aria-label={`Have the ${name} text made`}
            disabled={change.isPending}
            onClick={() => change.mutate({ action: "write", platform })}
          >
            Have it made
          </button>
        </div>
      );
    return (
      <button
        type="button"
        className="btn sm"
        aria-label={`Edit the ${name} ${o.field}`}
        onClick={() => field(o.field)?.focus()}
      >
        Edit the {o.field}
      </button>
    );
  };

  return (
    <section ref={card} className="card pack-platform" aria-label={name}>
      <div className="card-head">
        <PlatformIcon platform={platform} decorative size={18} />
        <h4>{name}</h4>
        <State
          posted={!!post?.postedAt}
          stops={stops}
          byHand={platform === "tiktok" || account === undefined}
        />
      </div>
      {stops.map((o) => (
        <div
          className="pack-stop"
          key={`${o.type}-${"field" in o ? o.field : ""}`}
        >
          <Icon name="alert" size={15} />
          <p role={"field" in o ? "alert" : undefined}>{wordsOf(o, name)}</p>
          {fix(o)}
        </div>
      ))}
      {texts.map((t) => (
        <Field
          key={t.field}
          name={`${name} ${t.field}`}
          text={t}
          value={t.body}
          open={open}
          onChange={(value) => type({ ...now, [t.field]: value })}
        />
      ))}
      <div className="pack-foot">
        <Problems error={change.error} />
        {post?.postedAt && (
          <p className="muted">
            Online. A change here does not change the post.
          </p>
        )}
        {open && draft && (changed || !stored) && (
          <div className="actions">
            <button
              type="button"
              className="btn primary sm"
              aria-label={`Save the ${name} text`}
              disabled={change.isPending}
              onClick={save}
            >
              Save
            </button>
            <button
              type="button"
              className="btn ghost sm"
              aria-label={`Undo the change of the ${name} text`}
              disabled={change.isPending}
              onClick={() => type(undefined)}
            >
              Undo
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function State({
  posted,
  stops,
  byHand,
}: {
  posted: boolean;
  stops: Obstacle[];
  byHand: boolean;
}) {
  const [tone, words] = posted
    ? ["done", "Posted"]
    : stops.some((o) => o.type === "film" || o.type === "broken_film")
      ? ["failed", "Left out"]
      : stops.length > 0
        ? ["failed", "Not ready"]
        : byHand
          ? ["pending", "You post it"]
          : ["approved", "Ready"];
  return <span className={`status status-${tone}`}>{words}</span>;
}

/** How long the approved film is (null: there is none yet), and whether it is broken. */
function filmOf(video: VideoDetail) {
  const film = latestSteps(
    video.steps.filter((s) => s.kind === "final" && s.output !== null),
  )[0];
  // Not `FinalOutput`: it refuses a film as long as the one to warn about.
  const output = film?.output as
    (CheckedFilm & { durationMs?: unknown }) | null | undefined;
  const ms = output?.durationMs;
  return {
    durationMs: typeof ms === "number" ? ms : null,
    broken: isBroken(output ?? undefined),
  };
}

export function PlatformTexts({
  video,
  step,
  pack,
}: {
  video: VideoDetail;
  step: Step;
  pack: PublishPackOutput;
}) {
  const api = useApi();
  const { channelId } = video;
  const accounts = useQuery({
    queryKey: ["accounts", channelId],
    queryFn: () => api.accounts(channelId),
    refetchInterval: 60_000,
  });
  const posts = useQuery({
    queryKey: ["calendar", "of", video.id],
    queryFn: () => {
      const now = new Date().toISOString();
      return api.calendar({ from: now, to: now, videoId: video.id });
    },
    enabled: video.status === "done",
  });
  const connected = accounts.data?.available ? accounts.data : undefined;
  const stateOf = (p: Platform): Account | undefined =>
    connected &&
    (connected.accounts.find((a) => a.platform === p)?.state ??
      // One the Studio cannot connect is posted by hand, as without any.
      (connected.on.some((o) => o === p) ? "off" : undefined));
  const postOn = (p: Platform) =>
    posts.data?.posts.find((x) => x.videoId === video.id && x.platform === p);
  // The channel's list decides (FR-PO-12). Until it is known: what has a text.
  const listed = (p: Platform) =>
    accounts.data?.platforms.includes(p) ?? pack.posts[p] !== undefined;
  const platforms = ORDER.filter((p) => listed(p) || postOn(p));
  return (
    <section className="sub pack-platforms">
      <h3>What each platform gets</h3>
      {platforms.map((platform) => (
        <PlatformCard
          key={platform}
          video={video}
          step={step}
          pack={pack}
          platform={platform}
          account={stateOf(platform)}
          listed={listed(platform)}
          post={postOn(platform)}
        />
      ))}
      <p className="muted">
        What stops one platform does not stop the others.
        {connected && (
          <>
            {" "}
            {connected.aiLabel
              ? "Every post says that it is made with AI."
              : "The posts do not say that they are made with AI."}{" "}
            <Link
              to="/channels/$channelId"
              params={{ channelId }}
              search={{ tab: "accounts" }}
              aria-label="Change the AI label"
            >
              Change it
            </Link>
          </>
        )}
      </p>
    </section>
  );
}
