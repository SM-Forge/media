import {
  CAPTION_STYLES,
  sameVoice,
  STEP_KINDS,
  STEP_LABELS,
  type AgentId,
  type AvatarLook,
  type BrandKit,
  type ChannelAvatar,
  type Platform,
  type TopicSource,
  type VoiceConfig,
} from "@media/schema";
import { useMutation } from "@tanstack/react-query";
import { lazy, Suspense, type ReactNode } from "react";
import { useApi } from "./api.js";
import { useAssetUrl } from "./assets.js";
import {
  inChannelLanguage,
  PALETTES,
  type ChannelDraft,
} from "./channel-draft.js";
import {
  avatarFromSeed,
  CAPTION_STYLE_LABELS,
  describeLook,
  PLATFORM_LABELS,
} from "./channel-form.js";
import { Icon } from "./icons.js";
import { AGENT_LABELS, SOURCE_LABELS, STEP_ICONS } from "./labels.js";
import { QueryState } from "./status.js";
import { Segmented } from "./ui.js";
import { draftOf, settingsLine, speakerLine } from "./voice-draft.js";
import { LibraryPicker } from "./voice-speaker.js";
import { useTakes } from "./voice-takes.js";
import { useVoices } from "./voices.js";

// The settings of a channel (PRD FR-CH-1), in the parts that the tabs of its
// page and the wizard show.

export interface PartProps {
  draft: ChannelDraft;
  set: (part: Partial<ChannelDraft>) => void;
  /** What is not right with a field, by its path. */
  problem: (path: string) => string | undefined;
}

export function Field({
  label,
  hint,
  problem,
  children,
}: {
  label: string;
  hint?: ReactNode;
  problem?: string | undefined;
  children: ReactNode;
}) {
  return (
    <label className={problem ? "field wrong" : "field"}>
      <span>{label}</span>
      {children}
      {problem ? (
        <small className="error">{problem}</small>
      ) : (
        hint && <small>{hint}</small>
      )}
    </label>
  );
}

export function BasicsFields({
  draft,
  set,
  problem,
  slugFixed = false,
}: PartProps & {
  /** The slug names the channel's storage folder: it is chosen once. */
  slugFixed?: boolean;
}) {
  return (
    <>
      <Field label="Name" problem={problem("name")}>
        <input
          name="name"
          data-autofocus
          placeholder="Rust in 60 seconds"
          value={draft.name}
          onChange={(e) => set({ name: e.target.value })}
        />
      </Field>
      <div className="field">
        <span>Language</span>
        <div>
          <Segmented
            label="Language"
            value={draft.language}
            options={[
              ["en", "English"],
              ["fr", "French"],
            ]}
            onChange={(language) => set(inChannelLanguage(draft, language))}
          />
        </div>
        <small>One per channel. Another language also changes the voice.</small>
      </div>
      <div className={problem("platforms") ? "field wrong" : "field"}>
        <span>Platforms</span>
        <div className="toggles" role="group" aria-label="Platforms">
          {(Object.keys(PLATFORM_LABELS) as Platform[]).map((p) => (
            <label key={p} className="toggle">
              <input
                type="checkbox"
                name={`platform-${p}`}
                checked={draft.platforms.includes(p)}
                onChange={(e) =>
                  set({
                    platforms: e.target.checked
                      ? [...draft.platforms, p]
                      : draft.platforms.filter((x) => x !== p),
                  })
                }
              />
              {PLATFORM_LABELS[p]}
            </label>
          ))}
        </div>
        {problem("platforms") ? (
          <small className="error">{problem("platforms")}</small>
        ) : (
          <small>Text stays clear of what each app draws over a video.</small>
        )}
      </div>
      <div className="field-pair">
        <Field
          label="Slug"
          problem={problem("slug")}
          hint={
            slugFixed
              ? "Its folder in the storage: it does not change."
              : "Its folder in the storage. It cannot change later."
          }
        >
          <input
            name="slug"
            className="mono"
            value={draft.slug}
            readOnly={slugFixed}
            onChange={(e) => set({ slug: e.target.value })}
          />
        </Field>
        <Field
          label="CTA keyword"
          problem={problem("ctaKeyword")}
          hint="The word the videos ask viewers to comment."
        >
          <input
            name="ctaKeyword"
            className="mono"
            value={draft.ctaKeyword}
            onChange={(e) => set({ ctaKeyword: e.target.value.toUpperCase() })}
          />
        </Field>
      </div>
    </>
  );
}

const PALETTE_LABELS: Record<keyof BrandKit["palette"], string> = {
  bg: "Background",
  grid: "Grid",
  fg: "Text",
  muted: "Muted text",
  card: "Card",
  accent: "Accent",
  accentSoft: "Soft accent",
  warn: "Warning",
};

const brandOf = ({ draft, set }: PartProps) => ({
  kit: draft.brandKit,
  setBrand: (part: Partial<BrandKit>) =>
    set({ brandKit: { ...draft.brandKit, ...part } }),
});

export function PaletteFields(props: PartProps) {
  const { kit, setBrand } = brandOf(props);
  return (
    <>
      <div className="field">
        <span>Start from</span>
        <div className="presets" role="group" aria-label="Start from">
          {Object.entries(PALETTES).map(([name, palette]) => (
            <button
              key={name}
              type="button"
              aria-pressed={
                JSON.stringify(palette) === JSON.stringify(kit.palette)
              }
              onClick={() => setBrand({ palette })}
            >
              <span aria-hidden="true" style={{ background: palette.bg }}>
                <i style={{ background: palette.card }} />
                <i style={{ background: palette.accent }} />
              </span>
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="palette">
        {(Object.keys(PALETTE_LABELS) as (keyof BrandKit["palette"])[]).map(
          (k) => (
            <label key={k}>
              <input
                type="color"
                name={`palette-${k}`}
                value={kit.palette[k]}
                onChange={(e) =>
                  setBrand({
                    palette: { ...kit.palette, [k]: e.target.value },
                  })
                }
              />
              <span>{PALETTE_LABELS[k]}</span>
              <small className="mono">{kit.palette[k]}</small>
            </label>
          ),
        )}
      </div>
    </>
  );
}

export function LettersFields(props: PartProps) {
  const { kit, setBrand } = brandOf(props);
  const { problem } = props;
  return (
    <>
      <Field
        label="Caption style"
        hint="How the spoken words show on the video."
      >
        <select
          name="captionStyle"
          value={kit.captionStyle}
          onChange={(e) => setBrand({ captionStyle: e.target.value })}
        >
          {Object.keys(CAPTION_STYLES).includes(kit.captionStyle) ? null : (
            <option value={kit.captionStyle}>
              {kit.captionStyle} (shown as Pop)
            </option>
          )}
          {Object.keys(CAPTION_STYLES).map((style) => (
            <option key={style} value={style}>
              {CAPTION_STYLE_LABELS[style] ?? style}
            </option>
          ))}
        </select>
      </Field>
      <div className="field-pair">
        <Field label="Font" problem={problem("brandKit.font")}>
          <input
            name="font"
            value={kit.font}
            onChange={(e) => setBrand({ font: e.target.value })}
          />
        </Field>
        <Field label="Code font" problem={problem("brandKit.mono")}>
          <input
            name="mono"
            value={kit.mono}
            onChange={(e) => setBrand({ mono: e.target.value })}
          />
        </Field>
      </div>
      <p className="hint">
        Inter and JetBrains Mono come with the Studio. Another font shows as a
        plain one.
      </p>
      <Field label="Corner radius (px)" problem={problem("brandKit.radius")}>
        <input
          type="number"
          name="radius"
          min={0}
          max={80}
          value={kit.radius}
          onChange={(e) => setBrand({ radius: Number(e.target.value) })}
        />
      </Field>
    </>
  );
}

function Logo({ assetId }: { assetId: string }) {
  const url = useAssetUrl(assetId);
  return url.data ? <img className="logo" src={url.data} alt="Logo" /> : null;
}

export function LogoField({
  channelId,
  onBusy,
  ...props
}: PartProps & {
  channelId: string;
  /** While the file is on its way. */
  onBusy: (busy: boolean) => void;
}) {
  const api = useApi();
  const { kit, setBrand } = brandOf(props);
  const upload = useMutation({
    mutationFn: (file: File) => api.uploadAsset("brand", file, channelId),
    onMutate: () => onBusy(true),
    onSuccess: (logoAssetId) => setBrand({ logoAssetId }),
    onSettled: () => onBusy(false),
  });
  return (
    <div className="field">
      <span>Logo</span>
      {kit.logoAssetId ? (
        <div className="actions">
          <Logo assetId={kit.logoAssetId} />
          <button
            type="button"
            className="btn sm"
            onClick={() => setBrand({ logoAssetId: null })}
          >
            Remove logo
          </button>
        </div>
      ) : (
        <span className="muted">None</span>
      )}
      <input
        type="file"
        name="logo"
        aria-label="Upload a logo"
        accept="image/png,image/svg+xml,image/webp"
        disabled={upload.isPending}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) upload.mutate(file);
        }}
      />
      {upload.error && (
        <small role="alert" className="error">
          {upload.error.message}
        </small>
      )}
    </div>
  );
}

// With Remotion and the scenes, in the chunk the preview uses.
const Still = lazy(() =>
  import("./scene-catalogue.js").then((m) => ({ default: m.BrandStill })),
);
/** A frame of a video with these settings, as they are changed. */
export function BrandPreview({
  draft,
  avatar = false,
}: {
  draft: ChannelDraft;
  /** Show the presenter. */
  avatar?: boolean;
}) {
  return (
    <div className="brand-still" aria-hidden="true">
      <Suspense fallback={null}>
        <Still
          brandKit={draft.brandKit}
          look={(avatar && draft.avatar?.look) || null}
        />
      </Suspense>
    </div>
  );
}

const newSeed = () => crypto.randomUUID().slice(0, 8);

export function AvatarSwitch({ draft, set }: Pick<PartProps, "draft" | "set">) {
  const on = draft.avatar !== null;
  return (
    <div className="setting">
      <Icon name="smile" size={18} />
      <div>
        <b>Avatar</b>
        <small>
          A presenter drawn in the brand&apos;s colours, whose mouth follows the
          voice.
        </small>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        name="avatar"
        aria-label="This channel has an avatar"
        aria-checked={on}
        onClick={() =>
          set({
            avatar: on
              ? null
              : avatarFromSeed(draft.slug || newSeed(), draft.brandKit),
          })
        }
      />
    </div>
  );
}

export function AvatarFields({ draft, set }: PartProps) {
  const { avatar, brandKit } = draft;
  if (!avatar) return null;
  const setLook = (part: Partial<AvatarLook>) =>
    set({ avatar: { ...avatar, look: { ...avatar.look, ...part } } });
  const redraw = (seed: string) =>
    set({
      avatar: avatarFromSeed(
        seed,
        brandKit,
        avatar.look.framing,
        avatar.presence,
        avatar.look.style ?? "flat",
      ),
    });
  return (
    <>
      <Field label="On screen">
        <select
          name="avatarPresence"
          value={avatar.presence}
          onChange={(e) =>
            set({
              avatar: {
                ...avatar,
                presence: e.target.value as ChannelAvatar["presence"],
              },
            })
          }
        >
          <option value="scenes">
            In some scenes, as the storyboard picks
          </option>
          <option value="always">The whole video, below the scenes</option>
        </select>
      </Field>
      <div className="field-pair">
        <Field label="Framing">
          <select
            name="avatarFraming"
            value={avatar.look.framing}
            onChange={(e) =>
              setLook({ framing: e.target.value as AvatarLook["framing"] })
            }
          >
            <option value="bust">Head and shoulders</option>
            <option value="head">Head only</option>
          </select>
        </Field>
        <Field label="Drawing">
          <select
            name="avatarStyle"
            value={avatar.look.style ?? "flat"}
            onChange={(e) =>
              setLook({
                style: e.target.value as NonNullable<AvatarLook["style"]>,
              })
            }
          >
            <option value="rich">Rich: outlines and shading</option>
            <option value="flat">Flat</option>
          </select>
        </Field>
      </div>
      <Field
        label="Look seed"
        hint={`The same seed always draws the same person: ${describeLook(avatar.look).toLowerCase()}.`}
      >
        <input
          name="avatarSeed"
          value={avatar.seed}
          maxLength={60}
          onChange={(e) => redraw(e.target.value)}
        />
      </Field>
      <div>
        <button type="button" className="btn" onClick={() => redraw(newSeed())}>
          <Icon name="refresh" size={13} />
          New look
        </button>
      </div>
      <p className="hint">
        The look is kept as it is, so every video shows the same presenter. A
        change applies to videos rendered after it.
      </p>
    </>
  );
}

/** The channel's own voice, a saved one (FR-VO-8), or an AI voice as it is. */
export function VoiceFields({
  draft,
  set,
  own,
}: Pick<PartProps, "draft" | "set"> & {
  /** The voice the channel had, when it was tuned or cloned but never saved. */
  own?: VoiceConfig | undefined;
}) {
  const voices = useVoices();
  const takes = useTakes().data ?? [];
  const { voice, language, voiceVersionId } = draft;
  const saved = voices.data?.filter((v) => v.language === language) ?? [];
  const isOwn = !voiceVersionId && !!own && sameVoice(voice, own, language);
  const library = draftOf(
    { source: "library", engine: "kokoro", voice: "" },
    language,
  );
  const picked =
    !voiceVersionId && !isOwn && voice.source === "library" ? voice.voice : "";
  return (
    <>
      <QueryState
        pending={voices.isPending}
        error={voices.error}
        retry={voices.refetch}
      />
      {(own || saved.length > 0) && (
        <div className="field">
          <span>Your voices</span>
          <div className="choices">
            {own && (
              <button
                type="button"
                aria-pressed={isOwn}
                onClick={() => set({ voice: own, voiceVersionId: null })}
              >
                <b>This channel&apos;s own voice</b>
                <small>
                  {speakerLine(own, language)}
                  <br />
                  {settingsLine(own, language)}
                </small>
              </button>
            )}
            {saved.map((v) => {
              const newest = v.versions[0]!;
              const used = v.versions.find((x) => x.id === voiceVersionId);
              const shown = used ?? newest;
              return (
                <button
                  key={v.id}
                  type="button"
                  aria-pressed={used !== undefined}
                  onClick={() =>
                    set({ voice: newest.config, voiceVersionId: newest.id })
                  }
                >
                  <b>
                    {v.name} <span className="muted">v{shown.version}</span>
                  </b>
                  <small>
                    {speakerLine(shown.config, language)}
                    <br />
                    {shown === newest
                      ? settingsLine(shown.config, language)
                      : `v${newest.version} is newer: click to use it`}
                  </small>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="field">
        <span>AI voices, as they are</span>
        <LibraryPicker
          draft={{ ...library, voice: picked }}
          change={(part) =>
            part.voice !== undefined &&
            set({
              voice: { source: "library", engine: "kokoro", voice: part.voice },
              voiceVersionId: null,
            })
          }
          takes={takes}
        />
      </div>
    </>
  );
}

export function StyleField({ draft, set }: PartProps) {
  return (
    <Field
      label="STYLE.md"
      hint="The rules the agents follow when they write and plan a video. Measurable ones work best: “a cut every 2 seconds”, “170 words per minute”."
    >
      <textarea
        name="styleMd"
        rows={18}
        value={draft.styleMd}
        onChange={(e) => set({ styleMd: e.target.value })}
      />
    </Field>
  );
}

/** A step without a mode of its own waits for the owner, as a manual one (FR-PL-4). */
export function ModeFields({ draft, set }: PartProps) {
  return (
    <ul className="modes">
      {STEP_KINDS.map((k) => (
        <li key={k}>
          <Icon name={STEP_ICONS[k]} size={13} />
          <span>{STEP_LABELS[k]}</span>
          <Segmented
            label={`Mode of ${STEP_LABELS[k]}`}
            value={draft.defaultModes[k] ?? "manual"}
            options={[
              ["manual", "Manual"],
              ["auto", "Auto"],
            ]}
            onChange={(mode) => {
              const modes = { ...draft.defaultModes };
              if (mode === "auto") modes[k] = mode;
              else delete modes[k];
              set({ defaultModes: modes });
            }}
          />
        </li>
      ))}
    </ul>
  );
}

const AGENT_ORDERS: Record<string, AgentId[]> = {
  "Claude, then Codex": ["claude-cli", "codex-cli"],
  "Codex, then Claude": ["codex-cli", "claude-cli"],
  "Claude only": ["claude-cli"],
  "Codex only": ["codex-cli"],
};
export function AgentFields({ draft, set }: PartProps) {
  const order = Object.keys(AGENT_ORDERS).find(
    (o) => AGENT_ORDERS[o]!.join() === draft.agentOrder.join(),
  );
  return (
    <>
      <Field label="Agent order">
        <select
          name="agentOrder"
          value={order}
          onChange={(e) => set({ agentOrder: AGENT_ORDERS[e.target.value]! })}
        >
          {Object.keys(AGENT_ORDERS).map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      </Field>
      <ol className="order">
        {draft.agentOrder.map((a) => (
          <li key={a}>
            {AGENT_LABELS[a]} <span className="mono muted">{a}</span>
          </li>
        ))}
      </ol>
      <p className="hint">
        {draft.agentOrder.length > 1
          ? "When the first one reaches its usage limit, the other takes the job. When both are limited, the job waits for the earliest reset."
          : "When it reaches its usage limit, the job waits for its reset."}
      </p>
    </>
  );
}

const NEW_SOURCES: Record<TopicSource["type"], TopicSource> = {
  hacker_news: { type: "hacker_news" },
  github_trending: { type: "github_trending", language: null },
  product_hunt: { type: "product_hunt" },
  youtube_search: { type: "youtube_search", query: "" },
  rss: { type: "rss", url: "" },
};
const SOURCE_NOTES: Record<TopicSource["type"], string> = {
  hacker_news: "The front page",
  github_trending: "Trending repositories",
  product_hunt: "Today's launches",
  youtube_search: "Recent videos; needs a YouTube API key on the worker",
  rss: "An RSS or Atom feed",
};
/** One of each is enough. */
const ONCE = new Set<TopicSource["type"]>(["hacker_news", "product_hunt"]);

function SourceField({
  source,
  name,
  problem,
  onChange,
}: {
  source: TopicSource;
  name: string;
  problem: string | undefined;
  onChange: (source: TopicSource) => void;
}) {
  if (source.type === "github_trending")
    return (
      <input
        className="input"
        name={name}
        aria-label="Programming language"
        placeholder="Any language"
        value={source.language ?? ""}
        onChange={(e) =>
          onChange({ ...source, language: e.target.value || null })
        }
      />
    );
  if (source.type !== "youtube_search" && source.type !== "rss") return null;
  const search = source.type === "youtube_search";
  return (
    <span className="field">
      <input
        className="input"
        name={name}
        aria-label={search ? "Search for" : "Address of the feed"}
        aria-invalid={problem !== undefined}
        placeholder={search ? "terminal tips" : "https://example.org/feed.xml"}
        value={search ? source.query : source.url}
        onChange={(e) =>
          onChange(
            search
              ? { ...source, query: e.target.value }
              : { ...source, url: e.target.value.trim() },
          )
        }
      />
      {problem && <small className="error">{problem}</small>}
    </span>
  );
}

export function SourcesFields({ draft, set, problem }: PartProps) {
  const sources = draft.topicSources;
  const put = (topicSources: TopicSource[]) => set({ topicSources });
  return (
    <>
      {sources.length > 0 ? (
        <ul className="source-list">
          {sources.map((s, i) => (
            <li key={i}>
              <div>
                <b>{SOURCE_LABELS[s.type]}</b>
                <small>{SOURCE_NOTES[s.type]}</small>
              </div>
              <SourceField
                source={s}
                name={`source-${i}`}
                problem={
                  problem(`topicSources.${i}.url`) ??
                  problem(`topicSources.${i}.query`)
                }
                onChange={(next) =>
                  put(sources.map((x, at) => (at === i ? next : x)))
                }
              />
              <button
                type="button"
                className="btn ghost sm icon-only"
                aria-label={`Remove ${SOURCE_LABELS[s.type]}`}
                title="Remove"
                onClick={() => put(sources.filter((_, at) => at !== i))}
              >
                <Icon name="x" size={13} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="hint">
          No sources: this channel gets no daily topics. You can still start a
          video from your own.
        </p>
      )}
      <div className="views" role="group" aria-label="Add a source">
        {(Object.keys(NEW_SOURCES) as TopicSource["type"][])
          .filter((t) => !ONCE.has(t) || !sources.some((s) => s.type === t))
          .map((t) => (
            <button
              key={t}
              type="button"
              className="view view-add"
              onClick={() => put([...sources, NEW_SOURCES[t]])}
            >
              <Icon name="plus" size={12} />
              {SOURCE_LABELS[t]}
            </button>
          ))}
      </div>
    </>
  );
}

export function BriefField({ draft, set }: PartProps) {
  return (
    <Field
      label="What the channel covers"
      hint="The agent that scores the topics reads this first."
    >
      <textarea
        name="topicBrief"
        rows={4}
        maxLength={1000}
        placeholder="Short, practical terminal tips for developers who know the basics."
        value={draft.topicBrief}
        onChange={(e) => set({ topicBrief: e.target.value })}
      />
    </Field>
  );
}
