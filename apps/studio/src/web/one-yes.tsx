import {
  PLATFORM_LABELS,
  YES_WHY,
  type ChannelSummary,
  type OneYes,
  type OneYesAnswer,
  type WaitingForYes,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ApiError, useApi } from "./api.js";
import { useAssetUrl } from "./assets.js";
import { addDays, dayOf, shortDay, timeOf } from "./calendar-week.js";
import { Icon } from "./icons.js";
import { REFRESH_MS, useNow } from "./live.js";
import { wordsOf } from "./platform-texts.js";
import { PlatformIcon } from "./platform-icon.js";
import { Sheet } from "./sheet.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead, useUi } from "./ui.js";
import { ChannelTag, Poster } from "./video-parts.js";
import "./one-yes.css";

// The one yes for a finished video of the Autopilot (PRD FR-AP-5, ADR-M27): its
// page, and its card in the Inbox. What is sent back stands for what was shown,
// so a yes for something that changed meanwhile is refused.

const route = getRouteApi("/videos/$videoId/yes");
const WAITING = ["one-yes", "waiting"] as const;

/** `tomorrow at 17:30`, `today at 18:00`, `on Thu 7 Jan at 18:00`. */
export function dayAndTime(iso: string, now: number): string {
  const at = new Date(iso);
  const today = new Date(now);
  const day =
    dayOf(at) === dayOf(today)
      ? "today"
      : dayOf(at) === dayOf(addDays(today, 1))
        ? "tomorrow"
        : dayOf(at) === dayOf(addDays(today, -1))
          ? "yesterday"
          : `on ${shortDay(at)}`;
  return `${day} at ${timeOf(at)}`;
}
export const names = (o: Pick<OneYes, "platforms">) =>
  o.platforms
    .filter((p) => p.by !== "none")
    .map((p) => PLATFORM_LABELS[p.platform])
    .join(", ");
const seconds = (ms: number) => `${Math.round(ms / 1000)} seconds`;

export function useWaitingForYes() {
  const api = useApi();
  return useQuery({
    queryKey: WAITING,
    queryFn: () => api.waitingForYes(),
    refetchInterval: REFRESH_MS,
  });
}

/** The owner's answers. Refused ones show what is true now. */
export function useAnswers(videoId: string) {
  const api = useApi();
  const cache = useQueryClient();
  const { toast } = useUi();
  const again = () => {
    for (const key of [
      "one-yes",
      "autopilot",
      "calendar",
      "videos",
      "video",
      "posting",
    ])
      void cache.invalidateQueries({ queryKey: [key] });
  };
  const saved = (now: OneYes) => {
    cache.setQueryData(["one-yes", videoId], now);
    again();
  };
  const onError = (error: Error) => {
    toast({ kind: "error", text: "Nothing was done", detail: error.message });
    again();
  };
  const yes = useMutation({
    mutationFn: (answer: OneYesAnswer) => api.sayYes(videoId, answer),
    onSuccess: (now, { at }) => {
      saved(now);
      toast({
        text:
          at === "now" || Date.parse(at) <= Date.now()
            ? "It goes out now"
            : `It goes out ${dayAndTime(at, Date.now())}`,
        detail: `On ${names(now)}`,
      });
    },
    onError,
  });
  const no = useMutation({
    mutationFn: () => api.sayNo(videoId),
    onSuccess: (now) => {
      saved(now);
      toast({
        text:
          now.state === "posting"
            ? "Already being sent. It may still go online."
            : now.state === "posted"
              ? "It is already online"
              : "It does not go out",
        detail:
          now.state === "no"
            ? "The video stays in Videos"
            : "Check its posts in the calendar",
      });
    },
    onError,
  });
  const change = useMutation({
    mutationFn: () => api.changeFilm(videoId),
    onSuccess: saved,
    onError,
  });
  return {
    yes,
    no,
    change,
    pending: yes.isPending || no.isPending || change.isPending,
  };
}
type Answers = ReturnType<typeof useAnswers>;

/** The yes at its own hour; one that has none any more gets the hour the owner chooses. */
export function YesButtons({
  offer,
  answers,
  now,
  small = false,
}: {
  offer: Pick<OneYes, "state" | "hour" | "next" | "seen">;
  answers: Answers;
  now: number;
  /** In the Inbox: the button says the hour, which a page shows above it. */
  small?: boolean;
}) {
  const { state, hour, next, seen } = offer;
  const button = (
    label: string,
    at: OneYesAnswer["at"],
    kind: "primary" | "" = "primary",
  ) => (
    <button
      type="button"
      className={`btn ${small ? "sm" : ""} ${kind}`}
      disabled={answers.pending}
      onClick={() => answers.yes.mutate({ seen, at })}
    >
      <Icon name={kind ? "check" : "send"} size={13} />
      {label}
    </button>
  );
  if (hour && state !== "late") {
    const its =
      Date.parse(hour) > now
        ? `post it ${dayAndTime(hour, now)}`
        : "post it now";
    if (state === "no") return button("Let it go out after all", hour);
    return button(
      small || its.endsWith("now") ? `Yes, ${its}` : "Yes, post it",
      hour,
    );
  }
  return (
    <>
      {next && button(`Yes, post it ${dayAndTime(next, now)}`, next)}
      {button("Post it now", "now", next ? "" : "primary")}
    </>
  );
}

/** One that waits, in the Inbox and on the Autopilot's page. */
export function Waiting({
  its,
  channel,
}: {
  its: WaitingForYes[number];
  channel: ChannelSummary | undefined;
}) {
  const now = useNow();
  const answers = useAnswers(its.videoId);
  const { title, hour, state, why, durationMs, cannot } = its;
  const when = hour
    ? Date.parse(hour) > now
      ? `Its hour is ${dayAndTime(hour, now)}.`
      : `Its hour was ${dayAndTime(hour, now)}.`
    : null;
  return (
    <li className="need">
      <Poster video={its} palette={channel?.palette} large />
      <div className="need-text">
        <ChannelTag channel={channel} />
        <b>Post “{title}”?</b>
        <p>
          {[
            durationMs !== null && `Finished, ${seconds(durationMs)}.`,
            when,
            state === "late" ? "Say when it goes out." : why && YES_WHY[why],
            cannot,
          ]
            .filter(Boolean)
            .join(" ")}
        </p>
      </div>
      <div className="actions">
        {!cannot && (
          <YesButtons offer={its} answers={answers} now={now} small />
        )}
        <Link
          className="btn sm"
          to="/videos/$videoId/yes"
          params={{ videoId: its.videoId }}
        >
          <Icon name="play" size={13} />
          Watch it
        </Link>
        <button
          type="button"
          className="btn sm"
          disabled={answers.pending}
          onClick={() => answers.no.mutate()}
        >
          Not this one
        </button>
      </div>
    </li>
  );
}

export function WaitsForYou({
  waiting,
  channels,
}: {
  waiting: WaitingForYes;
  channels: readonly ChannelSummary[];
}) {
  if (waiting.length === 0) return null;
  return (
    <section className="card needs" aria-label="Waits for your yes">
      <div className="card-head">
        <h2>Waits for your yes ({waiting.length})</h2>
      </div>
      <ul>
        {waiting.map((w) => (
          <Waiting
            key={w.videoId}
            its={w}
            channel={channels.find((c) => c.id === w.channelId)}
          />
        ))}
      </ul>
    </section>
  );
}

/** What it is now, in a line and a sentence. */
function says(o: OneYes, now: number): [title: string, text: string] {
  const hour = o.hour ? dayAndTime(o.hour, now) : "";
  const ahead = o.hour !== null && Date.parse(o.hour) > now;
  switch (o.state) {
    case "waits":
      return [
        ahead ? `Post it ${hour}?` : "Post it?",
        `${o.hour && !ahead ? `Its hour was ${hour}. ` : ""}${YES_WHY[o.why ?? "mode"]}`,
      ];
    case "late":
      return [
        "Its hour has passed",
        `It was ${hour}. It does not go out before you say when.`,
      ];
    case "approved":
      return [
        ahead ? `Goes out ${hour}` : "Goes out now",
        "You said yes. If anything of it changes, it asks you again.",
      ];
    case "will_tell":
      return [
        `Goes out ${hour} unless you stop it`,
        `You get a message ${dayAndTime(o.tellsAt!, now)}. If it does not reach you, the video waits for your yes.`,
      ];
    case "told":
      return [
        `Goes out ${hour} unless you stop it`,
        "You were told. If you do nothing, it goes out.",
      ];
    case "free":
      return [`Goes out ${hour}`, "This channel posts without asking you."];
    case "no":
      return [
        "It does not go out",
        "You said no, or stopped it. The video stays in Videos.",
      ];
    case "posting":
      return [
        "Its hour has come",
        "Already being sent. It may still go online. Check its posts in the calendar.",
      ];
    case "failed":
      return ["A platform did not take it", "Its posts say why."];
    case "posted":
      return ["It is online", "Its posts have the links."];
    case "making":
      return [
        "It is being made",
        `It comes back here once it is finished.${o.hour ? ` Its hour, ${hour}, is kept.` : ""}`,
      ];
  }
}

/** What to change, and what becomes of the video meanwhile. */
function ChangeSheet({
  offer,
  answers,
  onClose,
}: {
  offer: OneYes;
  answers: Answers;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const { videoId } = offer;
  const step = (kind: "thumbnail" | "publish_pack") => ({
    to: "/videos/$videoId" as const,
    params: { videoId },
    search: { step: kind },
  });
  return (
    <Sheet title="Change something" onClose={onClose}>
      <ul className="yes-change">
        <li>
          <Link className="btn" {...step("publish_pack")}>
            <Icon name="pencil" size={14} />
            The texts
          </Link>
          <small>
            It keeps its hour, and asks you again with the new ones.
          </small>
        </li>
        <li>
          <Link className="btn" {...step("thumbnail")}>
            <Icon name="palette" size={14} />
            The cover
          </Link>
          <small>The same: its hour stays.</small>
        </li>
        <li>
          <Link className="btn" to="/calendar" search={{ video: videoId }}>
            <Icon name="calendar" size={14} />
            The hour
          </Link>
          <small>In the calendar. Then it asks you again.</small>
        </li>
        <li>
          <button
            type="button"
            className="btn"
            disabled={answers.pending}
            onClick={() =>
              answers.change.mutate(undefined, {
                onSuccess: () =>
                  void navigate({ ...step("publish_pack"), search: {} }),
                onSettled: onClose,
              })
            }
          >
            <Icon name="film" size={14} />
            The film
          </button>
          <small>
            The video goes back to its film. Its hour is kept for it, and it
            does not go out before it is finished and you said yes.
          </small>
        </li>
      </ul>
    </Sheet>
  );
}

function Film({
  offer,
  channel,
}: {
  offer: OneYes;
  channel: ChannelSummary | undefined;
}) {
  const film = useAssetUrl(offer.film?.assetId);
  const cover = useAssetUrl(offer.coverAssetId ?? undefined);
  if (film.data)
    return (
      <video
        className="yes-film"
        aria-label={`The film: ${offer.title}`}
        src={film.data}
        poster={cover.data}
        controls
        playsInline
        preload="metadata"
        onError={film.renew}
      />
    );
  return (
    <Poster
      video={{ ...offer, durationMs: offer.film?.durationMs ?? null }}
      palette={channel?.palette}
      large
    />
  );
}

function Texts({ offer, now }: { offer: OneYes; now: number }) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>What goes out</h2>
      </div>
      <ul className="yes-texts">
        {offer.platforms.map((p) => (
          <li key={p.platform}>
            <h3>
              <PlatformIcon platform={p.platform} decorative size={15} />
              {PLATFORM_LABELS[p.platform]}
              <small>
                {[
                  p.by === "hand"
                    ? "you post it by hand"
                    : p.by === "none"
                      ? "left out"
                      : p.account,
                  p.at && dayAndTime(p.at, now),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </h3>
            {p.obstacle && (
              <p className="yes-obstacle">
                {wordsOf(p.obstacle, PLATFORM_LABELS[p.platform])}
              </p>
            )}
            <dl>
              {p.texts.map((t) => (
                <div key={t.field}>
                  <dt>{t.field}</dt>
                  <dd>{t.text}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Of these there is nothing more to decide here. */
const OVER: readonly OneYes["state"][] = [
  "posted",
  "posting",
  "failed",
  "making",
];

export function OneYesPage() {
  const { videoId } = route.useParams();
  const api = useApi();
  const now = useNow();
  const answers = useAnswers(videoId);
  const [changing, setChanging] = useState(false);
  const {
    data: offer,
    error,
    refetch,
  } = useQuery({
    queryKey: ["one-yes", videoId],
    queryFn: () => api.oneYes(videoId),
    refetchInterval: REFRESH_MS,
  });
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  if (error instanceof ApiError && error.status === 404)
    return (
      <section>
        <PageHead title="One yes" />
        <EmptyState
          icon="film"
          title="There is no yes to give here"
          action={
            <Link
              className="btn primary"
              to="/videos/$videoId"
              params={{ videoId }}
            >
              Open the video
            </Link>
          }
        >
          You began this video yourself, or it is gone. Its own page has its
          steps.
        </EmptyState>
      </section>
    );
  if (!offer)
    return (
      <section>
        <PageHead title="One yes" />
        <QueryState
          pending={!error}
          shape="settings"
          error={error}
          retry={() => void refetch()}
        />
      </section>
    );
  const channel = channels.data?.find((c) => c.id === offer.channelId);
  const { state, first, cannot } = offer;
  const [title, text] = says(offer, now);
  const over = OVER.includes(state);
  const asks = ["waits", "late", "no"].includes(state);
  const [posted] = offer.platforms;
  return (
    <section className="yes-page">
      <PageHead title={offer.title}>
        <ChannelTag channel={channel} />
      </PageHead>
      <div className="card">
        <div className="card-body yes-body">
          <Film offer={offer} channel={channel} />
          <div>
            <h2>{title}</h2>
            <p>{text}</p>
            {offer.repaired && (
              <p>One scene was repaired. Then it passed its check.</p>
            )}
            <dl className="facts">
              {offer.hour && (
                <div>
                  <dt>Hour</dt>
                  <dd>{dayAndTime(offer.hour, now)}</dd>
                </div>
              )}
              {names(offer) && (
                <div>
                  <dt>Goes to</dt>
                  <dd>{names(offer)}</dd>
                </div>
              )}
              {offer.film?.durationMs != null && (
                <div>
                  <dt>Length</dt>
                  <dd>{seconds(offer.film.durationMs)}</dd>
                </div>
              )}
              {offer.why === "first" && (
                <div>
                  <dt>First videos</dt>
                  <dd>
                    {first.yeses} of {first.of} have your yes
                  </dd>
                </div>
              )}
            </dl>
            {asks && cannot && (
              <p className="yes-cannot" role="status">
                <Icon name="warning" size={14} />
                {cannot}
              </p>
            )}
          </div>
        </div>
        <div className="yes-foot">
          {over ? (
            state === "making" || !posted ? (
              <Link className="btn" to="/videos/$videoId" params={{ videoId }}>
                Open the video
              </Link>
            ) : (
              <Link className="btn" to="/calendar" search={{ video: videoId }}>
                See its posts
              </Link>
            )
          ) : (
            <>
              <button
                type="button"
                className="btn ghost"
                aria-haspopup="dialog"
                onClick={() => setChanging(true)}
              >
                Change something
              </button>
              {state !== "no" && (
                <button
                  type="button"
                  className={asks ? "btn" : "btn danger"}
                  disabled={answers.pending}
                  onClick={() => answers.no.mutate()}
                >
                  {!asks && <Icon name="stop" size={13} />}
                  {asks ? "Not this one" : "Stop this video"}
                </button>
              )}
              {asks && !cannot && (
                <YesButtons offer={offer} answers={answers} now={now} />
              )}
            </>
          )}
        </div>
      </div>
      {offer.platforms.length > 0 && <Texts offer={offer} now={now} />}
      {changing && (
        <ChangeSheet
          offer={offer}
          answers={answers}
          onClose={() => setChanging(false)}
        />
      )}
    </section>
  );
}
