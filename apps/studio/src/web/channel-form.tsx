import {
  LIBRARY_VOICES,
  CAPTION_STYLES,
  generateLook,
  LANGUAGES,
  STEP_KINDS,
  TopicSource,
  type AgentId,
  type AvatarLook,
  type BrandKit,
  type ChannelAvatar,
  type ChannelInput,
  type Mode,
  type Platform,
  type StepKind,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, useApi, type Issue } from "./api.js";

/** PRD FR-RD-3: the caption styles a channel picks from. */
export const CAPTION_STYLE_LABELS: Record<string, string> = {
  pop: "Pop: a few words at a time, on a pill, at the bottom",
  calm: "Calm: short lines in colour, at the bottom",
  headline: "Headline: a section label and the phrase, at the top",
};

export const PLATFORM_LABELS: Record<Platform, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube_shorts: "YouTube Shorts",
};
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
const AGENT_ORDERS: Record<string, AgentId[]> = {
  "Claude, then Codex": ["claude-cli", "codex-cli"],
  "Codex, then Claude": ["codex-cli", "claude-cli"],
  "Claude only": ["claude-cli"],
  "Codex only": ["codex-cli"],
};

/** A new channel's starting values: a neutral dark brand kit and a stock voice. */
export const NEW_CHANNEL: ChannelInput = {
  slug: "",
  name: "",
  language: "en",
  platforms: ["instagram", "tiktok"],
  brandKit: {
    palette: {
      bg: "#0f1115",
      grid: "#1c2028",
      fg: "#f2f4f8",
      muted: "#8a93a6",
      card: "#181c24",
      accent: "#4fd1c5",
      accentSoft: "#285e61",
      warn: "#f6ad55",
    },
    font: "Inter",
    mono: "JetBrains Mono",
    radius: 16,
    captionStyle: "pop",
    logoAssetId: null,
  },
  styleMd: "",
  ctaKeyword: "",
  voice: { source: "library", engine: "kokoro", voice: "af_heart" },
  avatar: null,
  agentOrder: ["claude-cli", "codex-cli"],
  defaultModes: {},
  topicSources: [],
  topicBrief: "",
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Logo({ assetId }: { assetId: string }) {
  const api = useApi();
  const url = useQuery({
    queryKey: ["asset-url", assetId],
    queryFn: () => api.assetUrl(assetId),
    staleTime: 5 * 60_000,
  });
  return url.data ? <img className="logo" src={url.data} alt="Logo" /> : null;
}

/** Shows what the Studio rejected, field by field. */
export function Problems({ error }: { error: Error | null }) {
  if (!error) return null;
  const issues: Issue[] = error instanceof ApiError ? error.issues : [];
  return (
    <div role="alert" className="error">
      <p>{error.message}</p>
      {issues.length > 0 && (
        <ul>
          {issues.map((i, n) => (
            <li key={n}>
              {i.path.join(".") || "channel"}: {i.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const HAIR_LABELS: Record<AvatarLook["hairStyle"], string> = {
  short: "short hair",
  curly: "curly hair",
  long: "long hair",
  bun: "a bun",
  bald: "no hair",
};

/**
 * The avatar drawn from a seed in the brand's colours, keeping the framing,
 * the presence and the drawing (FR-AV-1). New looks are rich (V11-02f).
 */
export function avatarFromSeed(
  seed: string,
  brand: BrandKit,
  framing: AvatarLook["framing"] = "bust",
  presence: ChannelAvatar["presence"] = "scenes",
  style: NonNullable<AvatarLook["style"]> = "rich",
): ChannelAvatar {
  const look = generateLook(seed, {
    accent: brand.palette.accent,
    fg: brand.palette.fg,
  });
  return { seed, look: { ...look, framing, style }, presence };
}

/** A short description of the look, as the form shows it. */
export function describeLook(look: AvatarLook): string {
  const extras = [look.glasses && "glasses", look.beard && "a beard"].filter(
    Boolean,
  );
  return [
    look.framing === "head" ? "Head only" : "Head and shoulders",
    HAIR_LABELS[look.hairStyle],
    ...extras,
  ].join(", ");
}

/**
 * Every channel setting of PRD FR-CH-1. The cloned voice is set up at CP-1
 * (V1-27); until then a channel uses a stock voice. Trend sources are used
 * from v1.1 and edited as JSON.
 */
export function ChannelForm({
  initial,
  channelId,
  savedVoice = false,
  submitLabel,
  pending,
  error,
  onSubmit,
}: {
  initial: ChannelInput;
  channelId?: string;
  /** The voice is a saved one (FR-VO-8). */
  savedVoice?: boolean;
  submitLabel: string;
  pending: boolean;
  error: Error | null;
  onSubmit: (input: ChannelInput) => void;
}) {
  const api = useApi();
  const [value, setValue] = useState(initial);
  const [sources, setSources] = useState(
    JSON.stringify(initial.topicSources, null, 2),
  );
  const [localError, setLocalError] = useState<Error | null>(null);
  const [uploading, setUploading] = useState(false);
  const ids = useId();
  const set = (patch: Partial<ChannelInput>) =>
    setValue((v) => ({ ...v, ...patch }));
  /** A library voice speaks one language: another one takes its place. */
  const setLanguage = (language: ChannelInput["language"]) =>
    setValue((v) => {
      const voice = LIBRARY_VOICES.find((x) => x.language === language);
      return voice && v.voice.source === "library" && v.language !== language
        ? {
            ...v,
            language,
            voice: { source: "library", engine: "kokoro", voice: voice.id },
          }
        : { ...v, language };
    });
  const setBrand = (patch: Partial<BrandKit>) =>
    setValue((v) => ({ ...v, brandKit: { ...v.brandKit, ...patch } }));

  function submit(event: FormEvent) {
    event.preventDefault();
    let topicSources: TopicSource[];
    try {
      topicSources = TopicSource.array().parse(JSON.parse(sources));
    } catch {
      setLocalError(new Error("Trend sources must be a JSON list of sources."));
      return;
    }
    setLocalError(null);
    onSubmit({ ...value, topicSources });
  }

  async function uploadLogo(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setLocalError(null);
    try {
      setBrand({
        logoAssetId: await api.uploadAsset("brand", file, channelId),
      });
    } catch (e) {
      setLocalError(e as Error);
    } finally {
      setUploading(false);
    }
  }

  const libraryVoice =
    value.voice.source === "library" ? value.voice : undefined;
  const order =
    Object.entries(AGENT_ORDERS).find(
      ([, o]) => o.join() === value.agentOrder.join(),
    )?.[0] ?? "Claude, then Codex";

  return (
    <form onSubmit={submit} noValidate>
      <fieldset>
        <legend>Channel</legend>
        <Field label="Name">
          <input
            name="name"
            value={value.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </Field>
        <Field label="Slug">
          <input
            name="slug"
            value={value.slug}
            readOnly={channelId !== undefined}
            onChange={(e) => set({ slug: e.target.value })}
          />
        </Field>
        <Field label="Language">
          <select
            name="language"
            value={value.language}
            onChange={(e) =>
              setLanguage(e.target.value as ChannelInput["language"])
            }
          >
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {l.toUpperCase()}
              </option>
            ))}
          </select>
        </Field>
        <div className="field" role="group" aria-labelledby={`${ids}-pl`}>
          <span id={`${ids}-pl`}>Platforms</span>
          {(Object.keys(PLATFORM_LABELS) as Platform[]).map((p) => (
            <label key={p} className="inline">
              <input
                type="checkbox"
                name={`platform-${p}`}
                checked={value.platforms.includes(p)}
                onChange={(e) =>
                  set({
                    platforms: e.target.checked
                      ? [...value.platforms, p]
                      : value.platforms.filter((x) => x !== p),
                  })
                }
              />
              {PLATFORM_LABELS[p]}
            </label>
          ))}
        </div>
        <Field label="CTA keyword">
          <input
            name="ctaKeyword"
            value={value.ctaKeyword}
            onChange={(e) => set({ ctaKeyword: e.target.value })}
          />
        </Field>
      </fieldset>

      <fieldset>
        <legend>Brand kit</legend>
        <div className="palette">
          {(Object.keys(PALETTE_LABELS) as (keyof BrandKit["palette"])[]).map(
            (k) => (
              <Field key={k} label={PALETTE_LABELS[k]}>
                <input
                  type="color"
                  name={`palette-${k}`}
                  value={value.brandKit.palette[k]}
                  onChange={(e) =>
                    setBrand({
                      palette: {
                        ...value.brandKit.palette,
                        [k]: e.target.value,
                      },
                    })
                  }
                />
              </Field>
            ),
          )}
        </div>
        <Field label="Font">
          <input
            name="font"
            value={value.brandKit.font}
            onChange={(e) => setBrand({ font: e.target.value })}
          />
        </Field>
        <Field label="Monospace font">
          <input
            name="mono"
            value={value.brandKit.mono}
            onChange={(e) => setBrand({ mono: e.target.value })}
          />
        </Field>
        <Field label="Corner radius (px)">
          <input
            type="number"
            name="radius"
            min={0}
            max={80}
            value={value.brandKit.radius}
            onChange={(e) => setBrand({ radius: Number(e.target.value) })}
          />
        </Field>
        <Field label="Caption style">
          <select
            name="captionStyle"
            value={value.brandKit.captionStyle}
            onChange={(e) => setBrand({ captionStyle: e.target.value })}
          >
            {Object.keys(CAPTION_STYLES).includes(
              value.brandKit.captionStyle,
            ) ? null : (
              <option value={value.brandKit.captionStyle}>
                {value.brandKit.captionStyle} (shown as Pop)
              </option>
            )}
            {Object.keys(CAPTION_STYLES).map((style) => (
              <option key={style} value={style}>
                {CAPTION_STYLE_LABELS[style] ?? style}
              </option>
            ))}
          </select>
        </Field>
        <div className="field">
          <span>Logo</span>
          {value.brandKit.logoAssetId ? (
            <>
              <Logo assetId={value.brandKit.logoAssetId} />
              <button
                type="button"
                className="btn"
                onClick={() => setBrand({ logoAssetId: null })}
              >
                Remove logo
              </button>
            </>
          ) : (
            <span className="muted">None</span>
          )}
          <input
            type="file"
            name="logo"
            aria-label="Upload a logo"
            accept="image/png,image/svg+xml,image/webp"
            disabled={uploading}
            onChange={(e) => void uploadLogo(e.target.files?.[0])}
          />
        </div>
      </fieldset>

      <fieldset>
        <legend>Voice and agents</legend>
        {savedVoice && (
          <p className="muted">
            This channel uses a voice you saved. A change here gives the channel
            its own voice; the saved one stays as it is.
          </p>
        )}
        {channelId && (
          <p>
            {savedVoice ? (
              <Link to="/voices">Tune or change it in Voices</Link>
            ) : (
              <Link to="/voices/new" search={{ channel: channelId }}>
                Hear it and tune it in Voices
              </Link>
            )}
          </p>
        )}
        {libraryVoice ? (
          <>
            <Field label="Voice engine">
              <input
                name="voiceEngine"
                value={libraryVoice.engine}
                onChange={(e) =>
                  set({ voice: { ...libraryVoice, engine: e.target.value } })
                }
              />
            </Field>
            <Field label="Voice">
              <input
                name="voice"
                value={libraryVoice.voice}
                onChange={(e) =>
                  set({ voice: { ...libraryVoice, voice: e.target.value } })
                }
              />
            </Field>
          </>
        ) : (
          <p>
            Cloned voice ({value.voice.engine},{" "}
            {value.voice.source === "clone" &&
              value.voice.sampleAssetIds.length}{" "}
            samples)
          </p>
        )}
        <Field label="Agent order">
          <select
            name="agentOrder"
            value={order}
            onChange={(e) =>
              set({ agentOrder: AGENT_ORDERS[e.target.value] as AgentId[] })
            }
          >
            {Object.keys(AGENT_ORDERS).map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </Field>
      </fieldset>

      <fieldset>
        <legend>Avatar</legend>
        <label className="inline">
          <input
            type="checkbox"
            name="avatar"
            checked={value.avatar !== null}
            onChange={(e) =>
              set({
                avatar: e.target.checked
                  ? avatarFromSeed(value.slug || "avatar", value.brandKit)
                  : null,
              })
            }
          />
          This channel has an avatar, a presenter in some scenes
        </label>
        {value.avatar && (
          <>
            <Field label="On screen">
              <select
                name="avatarPresence"
                value={value.avatar.presence}
                onChange={(e) =>
                  set({
                    avatar: {
                      ...value.avatar!,
                      presence: e.target.value as ChannelAvatar["presence"],
                    },
                  })
                }
              >
                <option value="scenes">
                  In some scenes, as the storyboard picks
                </option>
                <option value="always">
                  The whole video, below the scenes
                </option>
              </select>
            </Field>
            <Field label="Framing">
              <select
                name="avatarFraming"
                value={value.avatar.look.framing}
                onChange={(e) =>
                  set({
                    avatar: {
                      ...value.avatar!,
                      look: {
                        ...value.avatar!.look,
                        framing: e.target.value as AvatarLook["framing"],
                      },
                    },
                  })
                }
              >
                <option value="bust">Head and shoulders</option>
                <option value="head">Head only</option>
              </select>
            </Field>
            <Field label="Drawing">
              <select
                name="avatarStyle"
                value={value.avatar.look.style ?? "flat"}
                onChange={(e) =>
                  set({
                    avatar: {
                      ...value.avatar!,
                      look: {
                        ...value.avatar!.look,
                        style: e.target.value as NonNullable<
                          AvatarLook["style"]
                        >,
                      },
                    },
                  })
                }
              >
                <option value="rich">Rich: outlines and shading</option>
                <option value="flat">Flat</option>
              </select>
            </Field>
            <Field label="Look seed">
              <input
                name="avatarSeed"
                value={value.avatar.seed}
                maxLength={60}
                onChange={(e) =>
                  set({
                    avatar: avatarFromSeed(
                      e.target.value,
                      value.brandKit,
                      value.avatar!.look.framing,
                      value.avatar!.presence,
                      value.avatar!.look.style ?? "flat",
                    ),
                  })
                }
              />
            </Field>
            <div className="field">
              <span>Look</span>
              <span>
                <span
                  className="swatch"
                  aria-hidden="true"
                  style={{ background: value.avatar.look.skin }}
                />{" "}
                {describeLook(value.avatar.look)}
              </span>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  set({
                    avatar: avatarFromSeed(
                      crypto.randomUUID().slice(0, 8),
                      value.brandKit,
                      value.avatar!.look.framing,
                      value.avatar!.presence,
                      value.avatar!.look.style ?? "flat",
                    ),
                  })
                }
              >
                New look
              </button>
            </div>
            <p className="muted">
              The look is drawn from the seed in the brand&apos;s colours and
              kept as it is, so the channel&apos;s videos all show the same
              presenter. A change applies to videos rendered after it.
            </p>
          </>
        )}
      </fieldset>

      <fieldset>
        <legend>Default mode per step</legend>
        <div className="modes">
          {STEP_KINDS.map((k: StepKind) => (
            <Field key={k} label={k.replace("_", " ")}>
              <select
                name={`mode-${k}`}
                value={value.defaultModes[k] ?? ""}
                onChange={(e) => {
                  const modes = { ...value.defaultModes };
                  if (e.target.value) modes[k] = e.target.value as Mode;
                  else delete modes[k];
                  set({ defaultModes: modes });
                }}
              >
                <option value="">Default (manual)</option>
                <option value="manual">Manual</option>
                <option value="auto">Auto</option>
              </select>
            </Field>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>Style and sources</legend>
        <Field label="STYLE.md">
          <textarea
            name="styleMd"
            rows={10}
            value={value.styleMd}
            onChange={(e) => set({ styleMd: e.target.value })}
          />
        </Field>
        <Field label="What the channel covers (for trend scoring)">
          <textarea
            name="topicBrief"
            rows={2}
            maxLength={1000}
            value={value.topicBrief}
            onChange={(e) => set({ topicBrief: e.target.value })}
          />
        </Field>
        <Field label="Trend sources (JSON)">
          <textarea
            name="topicSources"
            rows={4}
            value={sources}
            onChange={(e) => setSources(e.target.value)}
          />
        </Field>
        <p className="muted">
          A list of sources, for example{" "}
          <code>
            {
              '[{"type":"hacker_news"},{"type":"github_trending","language":null},{"type":"product_hunt"},{"type":"rss","url":"https://example.org/feed.xml"}]'
            }
          </code>
          . Also <code>youtube_search</code> (<code>query</code>, needs a
          YouTube API key on the worker).
        </p>
      </fieldset>

      <Problems error={localError ?? error} />
      <button
        type="submit"
        className="btn primary"
        disabled={pending || uploading}
      >
        {pending ? "Saving…" : submitLabel}
      </button>
    </form>
  );
}
