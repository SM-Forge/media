import {
  AVATAR_MOTION,
  EXPRESSIONS,
  fullLook,
  HAIR_STYLES,
  OUTFITS,
  PRESENTER_POSES,
  sameAvatar,
  type AvatarHistory,
  type AvatarLook,
  type AvatarVersion,
  type BrandKit,
  type Channel,
  type PresenterBeat,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getRouteApi,
  Link,
  Navigate,
  useBlocker,
} from "@tanstack/react-router";
import type { PlayerRef } from "@remotion/player";
import {
  Suspense,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useApi } from "./api.js";
import {
  backdropOf,
  BACKDROPS,
  CLOTHES,
  EXPRESSION_NAMES,
  HAIR_NAMES,
  HAIRS,
  INKS,
  OUTFIT_NAMES,
  POSE_NAMES,
  SKINS,
  surprise,
  versionLike,
  versionState,
  type Act,
  type Backdrop,
  type Swatch,
} from "./avatar-draft.js";
import { avatarFromSeed, newSeed } from "./channel-form.js";
import { BrandPreview } from "./channel-parts.js";
import { ChannelGone, isGone } from "./channel-gone.js";
import { Icon } from "./icons.js";
import { useKeys } from "./keys.js";
import { moment } from "./live.js";
import { FPS } from "./playback.js";
import { Rail } from "./phone-rail.js";
import { PanelButton, PanelOver, useSidePanels } from "./side-panels.js";
import { LoadingPage } from "./skeleton.js";
import { QueryState } from "./status.js";
import {
  EmptyState,
  PageHead,
  Segmented,
  Slider,
  usePageHead,
  useUi,
} from "./ui.js";
import { lazyPart } from "./update.js";

// The avatar designer (PRD FR-AV-3): the channels on the left, the presenter
// alive in the middle, its look and its versions on the right.

const route = getRouteApi("/avatars/$channelId");

const LiveAvatar = lazyPart(() =>
  import("./avatar-stage.js").then((m) => m.LiveAvatar),
);
const LazyStill = lazyPart(() =>
  import("./avatar-stage.js").then((m) => m.StillAvatar),
);
function Still(props: { look: AvatarLook } & Partial<Act>) {
  return (
    <Suspense fallback={null}>
      <LazyStill {...props} />
    </Suspense>
  );
}

export function useAvatars() {
  const api = useApi();
  return useQuery({ queryKey: ["avatars"], queryFn: api.avatars });
}
function useChannels() {
  const api = useApi();
  return useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
}

export function AvatarsPage() {
  const channels = useChannels();
  const first = channels.data?.[0];
  if (first)
    return (
      <Navigate
        to="/avatars/$channelId"
        params={{ channelId: first.id }}
        replace
      />
    );
  if (channels.isPending) return <LoadingPage title="Avatars" shape="avatar" />;
  return (
    <section>
      <PageHead title="Avatars">
        The presenter of a channel, drawn by code. You design it here, and every
        video shows the same person.
      </PageHead>
      {channels.data ? (
        <EmptyState
          icon="smile"
          title="No channel yet"
          action={
            <Link className="btn primary" to="/channels/new">
              New channel
            </Link>
          }
        >
          An avatar presents the videos of a channel, so the channel comes
          first.
        </EmptyState>
      ) : (
        <QueryState
          pending={channels.isPending}
          error={channels.error}
          retry={channels.refetch}
        />
      )}
    </section>
  );
}

export function AvatarPage() {
  const { channelId } = route.useParams();
  const api = useApi();
  const channel = useQuery({
    queryKey: ["channel", channelId],
    queryFn: () => api.channel(channelId),
  });
  const avatars = useAvatars();
  const history = avatars.data?.find((h) => h.channelId === channelId);
  if (channel.data && history && !isGone(channel.error))
    return (
      <Designer key={channelId} channel={channel.data} history={history} />
    );
  if (isGone(channel.error)) return <ChannelGone title="Avatar" />;
  const failed = channel.error ? channel : avatars;
  if (
    !failed.error &&
    (channel.isPending || avatars.isPending || avatars.isFetching)
  )
    return <LoadingPage title="Avatar" shape="avatar" />;
  return (
    <section>
      <PageHead title="Avatar" />
      <QueryState
        pending={false}
        error={failed.error ?? new Error("This channel does not exist")}
        retry={failed.refetch}
      />
    </section>
  );
}

const stillWanted = () =>
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The channel's colour is only known here; the style sheet has the other backdrops. */
const channelColour = (colour: string) =>
  ({ "--channel-bg": colour }) as CSSProperties;

/** The last choice, kept by the browser for every channel. */
function useBackdrop() {
  const [backdrop, setBackdrop] = useState(() =>
    backdropOf(localStorage.getItem("avatar-backdrop")),
  );
  useEffect(
    () => localStorage.setItem("avatar-backdrop", backdrop),
    [backdrop],
  );
  return [backdrop, setBackdrop] as const;
}

function Designer({
  channel,
  history,
}: {
  channel: Channel;
  history: AvatarHistory;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast, confirm } = useUi();
  const { versions, inUse } = history;
  const latest = versions[0];
  /** Before the first version: the one its settings would draw. */
  const [first] = useState(() =>
    avatarFromSeed(channel.slug, channel.brandKit.palette),
  );
  const [draft, setDraft] = useState(latest?.avatar ?? first);
  const [compared, setCompared] = useState<number | null>(null);
  const [backdrop, setBackdrop] = useBackdrop();
  const panels = useSidePanels(
    { left: "avatars-list", right: "avatars-look" },
    channel.id,
  );
  usePageHead(channel.name);

  const current = versionLike(history, draft);
  const changed = !current && !sameAvatar(draft, latest?.avatar ?? first);
  const next = (latest?.version ?? 0) + 1;
  const beside = versions.find(
    (v) => v.version === compared && v.version !== current?.version,
  );
  const setLook = (part: Partial<AvatarLook>) =>
    setDraft((was) => ({
      ...was,
      look: { ...was.look, ...part, halo: false },
    }));

  useBlocker({
    shouldBlockFn: async () =>
      !(await confirm({
        title: "Leave without saving?",
        body: `Your changes to the avatar of ${channel.name} are lost. Its saved versions stay.`,
        confirm: "Leave",
        danger: true,
      })),
    enableBeforeUnload: changed,
    disabled: !changed,
  });

  const keep = (now: AvatarHistory) =>
    queryClient.setQueryData<AvatarHistory[]>(["avatars"], (all = []) =>
      all.map((h) => (h.channelId === now.channelId ? now : h)),
    );
  const save = useMutation({
    mutationFn: () => api.saveAvatar(channel.id, draft),
    onSuccess: (now) => {
      keep(now);
      toast({
        text: `Version ${now.versions[0]!.version} is saved`,
        detail: "Approve it to use it in new videos",
      });
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The avatar was not saved",
        detail: error.message,
      }),
  });
  const approve = useMutation({
    mutationFn: (version: number) => api.approveAvatar(channel.id, version),
    onSuccess: (now) => {
      keep(now);
      toast({
        text: `${channel.name} now shows version ${now.inUse}`,
        detail: "From the next video it renders",
      });
      for (const queryKey of [
        ["channel", channel.id],
        ["channels"],
        ["events"],
      ])
        void queryClient.invalidateQueries({ queryKey });
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The version was not approved",
        detail: error.message,
      }),
  });
  const busy = save.isPending || approve.isPending;
  const about = current
    ? `v${current.version} · ${versionState(history, current)}`
    : latest
      ? `v${latest.version} · unsaved changes`
      : "No avatar yet: save this one, or change it first";
  useKeys({
    "mod+s": () => {
      if (!current && !busy) save.mutate();
    },
  });

  const rail = <AvatarRail channelId={channel.id} onOpen={panels.close} />;
  const settings = (
    <>
      <LookSettings
        look={draft.look}
        palette={channel.brandKit.palette}
        set={setLook}
      />
      <section>
        <h3>On screen</h3>
        <Segmented
          label="On screen"
          value={draft.presence}
          options={[
            ["always", "Whole video"],
            ["scenes", "Some scenes"],
          ]}
          onChange={(presence) => setDraft({ ...draft, presence })}
        />
        <p className="hint">
          {draft.presence === "always"
            ? "It presents from start to end, below the scenes."
            : "The storyboard chooses the scenes it appears in."}
        </p>
        <BrandPreview
          draft={{ brandKit: channel.brandKit, avatar: draft }}
          avatar
        />
      </section>
      {versions.length > 0 && (
        <section>
          <h3>Versions</h3>
          <ol className="versions">
            {versions.map((v) => (
              <li key={v.version}>
                <button
                  type="button"
                  className={v === current ? "version on" : "version"}
                  aria-current={v === current || undefined}
                  aria-label={`Open version ${v.version}`}
                  onClick={() => {
                    panels.close();
                    setDraft(v.avatar);
                  }}
                >
                  <span className="mono">v{v.version}</span>
                  <span>{versionState(history, v)}</span>
                  <time dateTime={v.createdAt}>{moment(v.createdAt)}</time>
                </button>
              </li>
            ))}
          </ol>
          <p className="hint">
            {inUse === null &&
              "The avatar is off: approving a version turns it on. "}
            A version never changes. Finished videos keep the look they had.
          </p>
        </section>
      )}
    </>
  );
  return (
    <div
      className={`review lab avatar-lab${panels.folds ? " panels-over" : ""}`}
      data-backdrop={backdrop}
      style={channelColour(channel.brandKit.palette.bg)}
    >
      {!panels.folds && rail}
      <section className="stage" aria-labelledby="stage-title">
        <header className="stage-head">
          {panels.folds && (
            <>
              <h1 className="sr-only">Avatars</h1>
              <PanelButton
                panels={panels}
                side="left"
                name="Avatars"
                hint="Show or hide the channels"
              />
            </>
          )}
          <div className="lab-title">
            <h2
              id="stage-title"
              className={panels.folds ? "two-lines" : undefined}
              title={channel.name}
            >
              {channel.name}
            </h2>
            <small title={about}>{about}</small>
          </div>
          {panels.folds && (
            <PanelButton
              panels={panels}
              side="right"
              name="Look"
              hint="Show or hide how it looks, and its versions"
            />
          )}
          <div className="actions">
            {versions.length > (current ? 1 : 0) && (
              <select
                name="compare"
                className="input compare"
                aria-label="Compare with another version"
                value={beside?.version ?? ""}
                onChange={(e) => setCompared(Number(e.target.value) || null)}
              >
                <option value="">Compare with…</option>
                {versions
                  .filter((v) => v !== current)
                  .map((v) => (
                    <option key={v.version} value={v.version}>
                      Beside v{v.version}
                    </option>
                  ))}
              </select>
            )}
            {changed && (
              <button
                type="button"
                className="btn sm"
                onClick={() => setDraft(latest?.avatar ?? first)}
              >
                Discard
              </button>
            )}
            {!current ? (
              <button
                type="button"
                className="btn sm primary"
                disabled={busy}
                onClick={() => save.mutate()}
              >
                <Icon name="check" size={13} />
                Save as v{next}
              </button>
            ) : current.version === inUse ? (
              <span className="chip">
                <Icon name="check" size={11} />
                In use
              </span>
            ) : (
              <button
                type="button"
                className="btn sm primary"
                disabled={busy}
                onClick={() => approve.mutate(current.version)}
              >
                <Icon name="check" size={13} />
                {current.approvedAt ? "Use this look" : "Approve this look"}
              </button>
            )}
          </div>
        </header>
        <div className="stage-rest">
          <AvatarStage
            look={draft.look}
            label={current ? `v${current.version}` : "Your changes"}
            beside={beside}
            backdrop={backdrop}
            onBackdrop={setBackdrop}
            onSurprise={() => setDraft(surprise(draft, newSeed()))}
          />
          <PanelOver
            panels={panels}
            left={{ name: "Avatars", content: rail }}
            right={{
              name: "Look",
              content: <div className="details">{settings}</div>,
            }}
          />
        </div>
      </section>
      {!panels.folds && (
        <aside className="details" aria-label="Look">
          {settings}
        </aside>
      )}
    </div>
  );
}

function AvatarRail({
  channelId,
  onOpen,
}: {
  channelId: string;
  onOpen: () => void;
}) {
  const channels = useChannels().data ?? [];
  const avatars = useAvatars().data;
  return (
    <Rail
      label="Avatars"
      title="Avatars"
      about="One per channel, so its videos always show the same person."
    >
      <ul className="voice-list">
        {channels.map((c) => {
          const history = avatars?.find((h) => h.channelId === c.id);
          const [latest] = history?.versions ?? [];
          const shown =
            history?.versions.find((v) => v.version === history.inUse) ??
            latest;
          return (
            <li key={c.id}>
              <Link
                onClick={onOpen}
                to="/avatars/$channelId"
                params={{ channelId: c.id }}
                className={`voice-link${c.id === channelId ? " on" : ""}`}
              >
                {shown ? (
                  <span
                    className="avatar-face"
                    style={channelColour(c.palette.bg)}
                    aria-hidden="true"
                  >
                    <Face look={shown.avatar.look} />
                  </span>
                ) : (
                  <span className="voice-icon">
                    <Icon name="plus" size={13} />
                  </span>
                )}
                <span>
                  <b className="two-lines" title={c.name}>
                    {c.name}
                  </b>
                  <small>
                    {!history?.inUse
                      ? latest
                        ? "Not in use"
                        : "No avatar yet"
                      : `v${history.inUse} in use`}
                    {latest && !latest.approvedAt && (
                      <> · v{latest.version} to approve</>
                    )}
                  </small>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="rail-note">
        Drawn by code from the choices here. No photo, no face scan, no paid
        service.
      </p>
    </Rail>
  );
}

function Face({ look, ...act }: { look: AvatarLook } & Partial<Act>) {
  const head = useMemo<AvatarLook>(
    () => ({ ...look, framing: "head" }),
    [look],
  );
  return <Still look={head} {...act} />;
}

function AvatarStage({
  look,
  label,
  beside,
  backdrop,
  onBackdrop,
  onSurprise,
}: {
  look: AvatarLook;
  label: string;
  beside: AvatarVersion | undefined;
  backdrop: Backdrop;
  onBackdrop: (backdrop: Backdrop) => void;
  onSurprise: () => void;
}) {
  const player = useRef<PlayerRef>(null);
  const [startStill] = useState(stillWanted);
  const [moving, setMoving] = useState(!startStill);
  const [talking, setTalking] = useState(false);
  const [beats, setBeats] = useState<PresenterBeat[]>([
    { startMs: 0, pose: "idle", expression: "smile" },
  ]);
  const act = beats.at(-1)!;
  /** From the pose it has to the new one; standing still, it has it at once. */
  const play = (part: Partial<Act>) => {
    const frame = player.current?.getCurrentFrame() ?? 0;
    const to = { ...act, ...part };
    setBeats(
      moving
        ? [
            { ...act, startMs: 0 },
            { ...to, startMs: Math.round((frame * 1_000) / FPS) },
          ]
        : [{ ...to, startMs: 0 }],
    );
  };
  const move = (on: boolean) => {
    if (on) player.current?.play();
    else player.current?.pause();
    setMoving(on);
  };
  const looks = useMemo(
    () => (beside ? [beside.avatar.look, look] : [look]),
    [beside, look],
  );
  // The small ones follow a moment later, so a slider stays smooth.
  const small = useDeferredValue(look);
  return (
    <div className="stage-body">
      <div className="avatar-screen">
        <Suspense fallback={<i className="sk sk-fill" />}>
          <LiveAvatar
            ref={player}
            looks={looks}
            beats={beats}
            talking={talking}
            autoPlay={!startStill}
          />
        </Suspense>
        {beside && (
          <div className="avatar-labels">
            <span>v{beside.version}</span>
            <span>{label}</span>
          </div>
        )}
      </div>
      <div className="actions avatar-controls">
        <button
          type="button"
          className="btn sm"
          aria-pressed={talking}
          onClick={() => {
            if (!talking) move(true);
            setTalking(!talking);
          }}
        >
          {talking ? "Stop talking" : "Make it talk"}
        </button>
        <button type="button" className="btn sm" onClick={() => move(!moving)}>
          <Icon name={moving ? "pause" : "play"} size={12} />
          {moving ? "Hold still" : "Move"}
        </button>
        <button type="button" className="btn sm" onClick={onSurprise}>
          <Icon name="refresh" size={12} />
          Surprise me
        </button>
        <div className="backdrops" role="group" aria-label="Background">
          <span aria-hidden="true">Background</span>
          {BACKDROPS.map(([key, name]) => (
            <button
              key={key}
              type="button"
              className="backdrop"
              data-backdrop={key}
              title={name}
              aria-label={`Background: ${name}`}
              aria-pressed={key === backdrop}
              onClick={() => onBackdrop(key)}
            />
          ))}
        </div>
      </div>
      <h3 className="lab-step">Try a pose</h3>
      {look.framing === "bust" ? (
        <div className="avatar-picks" role="group" aria-label="Pose">
          {PRESENTER_POSES.map((pose) => (
            <Pick
              key={pose}
              on={act.pose === pose}
              name={POSE_NAMES[pose]}
              onPick={() => play({ pose })}
            >
              <Still look={small} pose={pose} />
            </Pick>
          ))}
        </div>
      ) : (
        <p className="hint">
          Poses need the arms: choose the upper body under Drawing.
        </p>
      )}
      <h3 className="lab-step">Try an expression</h3>
      <div className="avatar-picks" role="group" aria-label="Expression">
        {EXPRESSIONS.map((expression) => (
          <Pick
            key={expression}
            on={act.expression === expression}
            name={EXPRESSION_NAMES[expression]}
            onPick={() => play({ expression })}
          >
            <Face look={small} expression={expression} />
          </Pick>
        ))}
      </div>
      <p className="hint">
        These are to try the look; the lips move without sound here. In a
        presented video, the storyboard picks a pose and an expression for each
        scene.
      </p>
    </div>
  );
}

function Pick({
  on,
  name,
  onPick,
  children,
}: {
  on: boolean;
  name: string;
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" aria-pressed={on} onClick={onPick}>
      <span className="avatar-pick" aria-hidden="true">
        {children}
      </span>
      {name}
    </button>
  );
}

function LookSettings({
  look,
  palette,
  set,
}: {
  look: AvatarLook;
  /** The channel's: its own colour is the first one offered for the clothes. */
  palette: BrandKit["palette"];
  set: (part: Partial<AvatarLook>) => void;
}) {
  const full = fullLook(look);
  const small = useDeferredValue(look);
  const accent = palette.accent.toLowerCase();
  const clothes = CLOTHES.some(([c]) => c === accent)
    ? CLOTHES
    : [[accent, "The channel's colour"] as const, ...CLOTHES];
  return (
    <>
      <section>
        <h3>Face</h3>
        <Swatches
          label="Skin"
          value={look.skin}
          colours={SKINS}
          onChange={(skin) => set({ skin })}
        />
        <div className="field">
          <span>Hair</span>
          <Segmented
            label="Hair"
            value={look.hairStyle}
            options={HAIR_STYLES.map((h) => [h, HAIR_NAMES[h]] as const)}
            onChange={(hairStyle) => set({ hairStyle })}
          />
        </div>
        <Swatches
          label="Hair colour"
          value={look.hair}
          colours={HAIRS}
          onChange={(hair) => set({ hair })}
        />
        <Toggle
          label="Beard"
          on={look.beard}
          onChange={(beard) => set({ beard })}
        />
        <Toggle
          label="Glasses"
          on={look.glasses}
          onChange={(glasses) => set({ glasses })}
        />
      </section>
      <section>
        <h3>Outfit</h3>
        {look.framing === "bust" ? (
          <>
            <div
              className="avatar-picks outfits"
              role="group"
              aria-label="Outfit"
            >
              {OUTFITS.map((outfit) => (
                <OutfitPick
                  key={outfit}
                  look={small}
                  outfit={outfit}
                  on={full.outfit === outfit}
                  onPick={() => set({ outfit })}
                />
              ))}
            </div>
            <Swatches
              label="Outfit colour"
              value={look.shirt}
              colours={clothes}
              onChange={(shirt) => set({ shirt })}
            />
          </>
        ) : (
          <p className="hint">Only the head shows: there is no outfit.</p>
        )}
      </section>
      <section>
        <h3>Drawing</h3>
        <div className="field">
          <span>Style</span>
          <Segmented
            label="Style"
            value={full.style}
            options={[
              ["rich", "Rich"],
              ["flat", "Flat"],
            ]}
            onChange={(style) => set({ style })}
          />
        </div>
        <div className="field">
          <span>Framing</span>
          <Segmented
            label="Framing"
            value={look.framing}
            options={[
              ["bust", "Upper body"],
              ["head", "Head only"],
            ]}
            onChange={(framing) => set({ framing })}
          />
        </div>
        <Swatches
          label="Lines"
          value={look.ink}
          colours={INKS}
          onChange={(ink) => set({ ink })}
        />
      </section>
      <section>
        <h3>Motion</h3>
        <Slider
          name="blinkMs"
          label="Blinks every"
          {...AVATAR_MOTION.blinkMs}
          value={full.blinkMs}
          shown={`${(full.blinkMs / 1_000).toFixed(1)} s`}
          step={100}
          onChange={(blinkMs) => set({ blinkMs })}
        />
        <Slider
          name="movement"
          label="Movement at rest"
          {...AVATAR_MOTION.movement}
          value={full.movement}
          shown={`${full.movement} %`}
          step={10}
          ends={["Still", "Lively"]}
          onChange={(movement) => set({ movement })}
        />
      </section>
    </>
  );
}

function OutfitPick({
  look,
  outfit,
  on,
  onPick,
}: {
  look: AvatarLook;
  outfit: (typeof OUTFITS)[number];
  on: boolean;
  onPick: () => void;
}) {
  const worn = useMemo(() => ({ ...look, outfit }), [look, outfit]);
  return (
    <Pick on={on} name={OUTFIT_NAMES[outfit]} onPick={onPick}>
      <Still look={worn} />
    </Pick>
  );
}

function Swatches({
  label,
  value,
  colours,
  onChange,
}: {
  label: string;
  value: string;
  colours: readonly Swatch[];
  onChange: (colour: string) => void;
}) {
  const own = !colours.some(([c]) => c === value);
  return (
    <div className="field">
      <span>{label}</span>
      <div className="swatches" role="group" aria-label={label}>
        {colours.map(([colour, name]) => (
          <button
            key={colour}
            type="button"
            title={name}
            aria-label={`${label}: ${name}`}
            aria-pressed={colour === value}
            style={{ background: colour }}
            onClick={() => onChange(colour)}
          />
        ))}
        <label
          className={own ? "own on" : "own"}
          title="Your own colour"
          style={own ? { background: value } : undefined}
        >
          {!own && <Icon name="plus" size={11} />}
          <input
            type="color"
            aria-label={`${label}: your own`}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        </label>
      </div>
    </div>
  );
}

function Toggle({
  label,
  on,
  onChange,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="toggle">
      <span>{label}</span>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-label={label}
        aria-checked={on}
        onClick={() => onChange(!on)}
      />
    </div>
  );
}
