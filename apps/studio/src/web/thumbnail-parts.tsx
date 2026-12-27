import {
  THUMBNAIL_SIZE,
  type ThumbnailDesign,
  type ThumbnailOption,
  type ThumbnailOutput,
  type VideoDetail,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { useId, type ReactNode, type Ref } from "react";
import { useApi } from "./api.js";
import { useAssetUrl } from "./assets.js";
import { Icon, type IconName } from "./icons.js";
import { usePhone } from "./phone.js";
import { LiveThumbnail, useWordIssues } from "./thumbnail-live.js";
import { Poster } from "./video-parts.js";

// What the page of the thumbnail step is made of (V12-101): the options, large
// and in a phone's grid, and the form for their words. thumbnail.tsx decides
// what happens with them; how they look, thumbnail.css.

type Options = Extract<ThumbnailOutput, { type: "options" }>;
export type Words = readonly string[];

/** What the owner typed is saved without the spaces around it. */
export const trimmed = (words: Words) => words.map((w) => w.trim());
export const sameWords = (a: Words, b: Words) =>
  a.length === b.length && a.every((w, i) => w.trim() === b[i]!.trim());

/** Where each platform cuts, as parts of the height of an upright picture. */
const HEIGHT = THUMBNAIL_SIZE.height / THUMBNAIL_SIZE.width;
const cutOf = (height: number) => `${((1 - height / HEIGHT) / 2) * 100}%`;
/** The Instagram feed takes the square in the middle, the profile 3 to 4. */
const CUTS = { "--feed": cutOf(1), "--profile": cutOf(4 / 3) };

export function Cuts() {
  return (
    <span className="thumb-cuts" aria-hidden="true" style={CUTS as object}>
      <i />
      <i />
      <i />
    </span>
  );
}

/** An option as a picture: the stored one, or drawn here while its words differ. */
export function ThumbnailPicture({
  option,
  words,
  input,
}: {
  option: ThumbnailOption;
  words: Words;
  input: unknown;
}) {
  // The JPEG: it is smaller, and it stays when the PNG has expired.
  const { data, error } = useAssetUrl(option.jpegAssetId);
  const design: ThumbnailDesign = { ...option, words: [...words] };
  let picture: ReactNode = null;
  if (!sameWords(words, option.words))
    picture = <LiveThumbnail design={design} input={input} stored={data} />;
  else if (data) picture = <img src={data} alt="" draggable={false} />;
  else if (error) picture = <small>This picture is not stored any more.</small>;
  return <span className="thumb">{picture}</span>;
}

/** What the picture is made of, for the line under its idea. */
function madeOf(option: ThumbnailOption): string | null {
  if (option.credit) return option.credit;
  const types = new Set(option.pictures.map((p) => p.from.type));
  if (types.has("drawing")) return "The video's own drawing";
  if (types.has("frame")) return "A moment of the video";
  return types.size === 0 ? "Only words" : null;
}

export interface Choosing {
  output: Options;
  /** The words of each option as they are now. */
  words: readonly Words[];
  input: unknown;
  selected: number;
  onSelect: (option: number) => void;
  /** What the agent's option is called. */
  tag: string;
}

/** One radio button per option: arrow keys and screen readers work as in any form. */
function OptionInput({
  at,
  choosing: { output, words, selected, onSelect, tag },
  describedBy,
}: {
  at: number;
  choosing: Choosing;
  describedBy: string;
}) {
  const option = output.options[at]!;
  return (
    <>
      <input
        type="radio"
        name="thumbnail"
        className="sr-only"
        value={at}
        checked={at === selected}
        aria-label={`Option ${at + 1}: ${option.idea}`}
        aria-describedby={describedBy}
        onChange={() => onSelect(at)}
      />
      <span id={describedBy} className="sr-only">
        It says: {words[at]!.join(", ")}. {option.why}
        {at === output.tip.option && ` ${tag}.`}
      </span>
    </>
  );
}

export function LargeOptions({
  choosing,
  cuts,
}: {
  choosing: Choosing;
  /** Marks what the platforms cut. */
  cuts: boolean;
}) {
  const id = useId();
  const phone = usePhone();
  const { output, words, input, selected, tag } = choosing;
  const picture = (at: number) => (
    <ThumbnailPicture
      option={output.options[at]!}
      words={words[at]!}
      input={input}
    />
  );
  const chosen = output.options[selected]!;
  const tagOf = (at: number) =>
    at === output.tip.option && <span className="thumb-tag">{tag}</span>;
  return (
    <>
      <div className="thumb-options" role="radiogroup" aria-label="Options">
        {output.options.map((option, at) => (
          <label key={at} className="thumb-option">
            <OptionInput
              at={at}
              choosing={choosing}
              describedBy={`${id}-${at}`}
            />
            <span className="thumb-frame">
              {picture(at)}
              {cuts && !phone && <Cuts />}
            </span>
            <span className="thumb-name" aria-hidden="true">
              <span className="thumb-dot">
                <Icon name="check" size={11} />
              </span>
              <span>{at + 1}</span>
              {!phone && <b>{option.idea}</b>}
              {!phone && tagOf(at)}
            </span>
            {!phone && (
              <span className="thumb-why" aria-hidden="true">
                <span>{option.why}</span>
                {madeOf(option) && <small>{madeOf(option)}</small>}
              </span>
            )}
          </label>
        ))}
      </div>
      {phone && (
        <section className="thumb-one" aria-label={`Option ${selected + 1}`}>
          <span className="thumb-frame">
            {picture(selected)}
            {cuts && <Cuts />}
          </span>
          <b>
            {selected + 1}. {chosen.idea}
          </b>
          {tagOf(selected)}
          <p>{chosen.why}</p>
          {madeOf(chosen) && <small>{madeOf(chosen)}</small>}
        </section>
      )}
      {cuts && (
        <ul className="thumb-key">
          <li>
            <i /> Dark: cut in the Instagram feed
          </li>
          <li>
            <i className="dashed" /> Dashed: what the Instagram profile shows
          </li>
          <li>YouTube Shorts gets the whole picture</li>
        </ul>
      )}
    </>
  );
}

const PLACES = {
  profile: {
    label: "Profile",
    title: "Instagram profile",
    text: "The profile shows the upright middle part of each picture (3 to 4).",
  },
  feed: {
    label: "Feed",
    title: "Instagram feed",
    text: "Instagram cuts out the square in the middle when the video is in the feed.",
  },
  youtube: {
    label: "YouTube",
    title: "YouTube Shorts",
    text: "YouTube takes the whole picture (9 to 16).",
  },
} as const;
export type PlaceName = keyof typeof PLACES;

/** The three options between the channel's other videos, about as small as on a phone. */
export function PhoneGrid({
  video,
  channelName,
  choosing,
  place,
  onPlace,
}: {
  video: VideoDetail;
  channelName: string | undefined;
  choosing: Choosing;
  place: PlaceName;
  onPlace: (place: PlaceName) => void;
}) {
  const id = useId();
  const api = useApi();
  const videos = useQuery({
    queryKey: ["videos", video.channelId],
    queryFn: () => api.videos(video.channelId),
  });
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const palette = channels.data?.find((c) => c.id === video.channelId)?.palette;
  const others = (videos.data ?? []).filter(
    (v) => v.id !== video.id && v.status !== "rejected",
  );
  const cell = (at: number) => (
    <span key={at} className="thumb-cell" aria-hidden="true">
      {others[at] && (
        <Poster
          video={{ ...others[at], durationMs: null }}
          palette={palette}
          large
        />
      )}
    </span>
  );
  const { title, text } = PLACES[place];
  return (
    <div className="thumb-places">
      <div className={`thumb-phone ${place}`}>
        <header>
          <i style={{ background: palette?.accent }} />
          <span>
            <b>{channelName}</b>
            <small>Your three options in the middle row</small>
          </span>
        </header>
        <div className="thumb-grid" role="radiogroup" aria-label="Options">
          {[0, 1, 2].map(cell)}
          {choosing.output.options.map((option, at) => (
            <label key={at} className="thumb-cell">
              <OptionInput
                at={at}
                choosing={choosing}
                describedBy={`${id}-${at}`}
              />
              <ThumbnailPicture
                option={option}
                words={choosing.words[at]!}
                input={choosing.input}
              />
              <span className="thumb-number" aria-hidden="true">
                {at + 1}
              </span>
            </label>
          ))}
          {[3, 4, 5].map(cell)}
        </div>
      </div>
      <div className="thumb-about">
        <h3>{title}</h3>
        <p>{text}</p>
        <Segmented
          label="Where"
          value={place}
          choices={Object.entries(PLACES).map(([key, p]) => [
            key as PlaceName,
            p.label,
          ])}
          onChange={onPlace}
        />
        <p>
          {others.length > 0
            ? "The other pictures are your other videos. "
            : "Your other videos will stand around them. "}
          This is about their real size on a phone.
        </p>
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: T;
  choices: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {choices.map(([key, text]) => (
        <button
          key={key}
          type="button"
          aria-pressed={key === value}
          onClick={() => onChange(key)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const PARTS = ["First part", "Second part", "Third part"];
const MAX_WORDS = 60;

/** The words of the selected option; its picture follows while the owner types. */
export function WordsForm({
  at,
  option,
  words,
  input,
  first,
  onChange,
}: {
  at: number;
  option: ThumbnailOption;
  words: Words;
  input: unknown;
  /** The first field, for the key and the button that lead here. */
  first: Ref<HTMLTextAreaElement>;
  onChange: (words: Words) => void;
}) {
  const hint = useId();
  const agents = option.firstWords ?? option.words;
  const empty = words.some((w) => !w.trim());
  const found = useWordIssues(
    {
      design: { ...option, words: trimmed(words) },
      input,
    },
    !empty && !sameWords(words, option.words),
  );
  const issues = empty ? ["Each part needs a word."] : found;
  return (
    <section className="thumb-words" aria-label={`Words of option ${at + 1}`}>
      <header>
        <h3>Words of option {at + 1}</h3>
        {!sameWords(words, agents) && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => onChange(agents)}
          >
            Take the first words back
          </button>
        )}
      </header>
      <div>
        {words.map((text, i) => (
          <label key={i} className="field prose">
            <span>{words.length > 1 ? PARTS[i] : "Words"}</span>
            <textarea
              ref={i === 0 ? first : undefined}
              name={`words-${i}`}
              rows={Math.max(2, text.split("\n").length)}
              maxLength={MAX_WORDS}
              value={text}
              aria-describedby={hint}
              onChange={(e) =>
                onChange(words.map((w, n) => (n === i ? e.target.value : w)))
              }
            />
          </label>
        ))}
      </div>
      <p
        id={hint}
        className={issues.length > 0 ? "hint warn" : "hint"}
        aria-live="polite"
      >
        {issues.length > 0
          ? issues.join(" ")
          : "The picture follows while you type. Press Enter for a new line."}
      </p>
    </section>
  );
}

/** Something to know before the options: a title, a sentence, and maybe a button. */
export function ThumbnailNote({
  icon,
  tone = "",
  title,
  children,
  action,
}: {
  icon: IconName;
  tone?: "" | "good" | "bad" | "auto";
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={`thumb-note ${tone}`}>
      <Icon name={icon} size={15} />
      <div>
        <b>{title}</b>
        <span>{children}</span>
      </div>
      {action}
    </div>
  );
}
