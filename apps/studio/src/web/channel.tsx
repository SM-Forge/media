import { ChannelPicture } from "./channel-picture.js";
import { AccountsPanel } from "./accounts.js";
import {
  VIDEO_LIST_LIMIT,
  changeOf,
  withChange,
  type Channel,
  type PlatformChange,
  type Platform,
  type StoppedPost,
} from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  getRouteApi,
  useBlocker,
  useNavigate,
} from "@tanstack/react-router";
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useApi } from "./api.js";
import {
  changedKeys,
  problemsOf,
  TAB_IDS,
  TAB_OF,
  tabOfPath,
  TABS,
  toSave,
  type ChannelDraft,
  type Tab,
} from "./channel-draft.js";
import { describeLook, Problems } from "./channel-form.js";
import {
  AccentPreview,
  AgentFields,
  DrawingFields,
  AvatarSwitch,
  BasicsFields,
  BrandPreview,
  BriefField,
  LettersFields,
  LogoField,
  ModeFields,
  PaletteFields,
  SourcesFields,
  StyleField,
  VoiceFields,
  type PartProps,
} from "./channel-parts.js";
import { ChannelGone, isGone } from "./channel-gone.js";
import { DeleteChannel, HalfDeleted } from "./delete-channel.js";
import { lastUsed } from "./avatar-draft.js";
import { useAvatars } from "./avatars.js";
import { Icon } from "./icons.js";
import { PostingTab } from "./posting-tab.js";
import { ChannelStatistics } from "./channel-statistics.js";
import { ReferencesTab } from "./references.js";
import { useKeys } from "./keys.js";
import { REFRESH_MS } from "./live.js";
import { sending } from "./refusal.js";
import { StoppedPosts, stopsQuestion } from "./stopped-posts.js";
import { useIsSample } from "./sample.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { EmptyState, PageHead, useUi } from "./ui.js";
import { VideoGrid } from "./videos.js";
import { useVoices } from "./voices.js";

// The page of a channel (PRD FR-CH-1): one draft, edited in tabs and saved
// as a whole.

const route = getRouteApi("/channels/$channelId");

export function ChannelPage() {
  const api = useApi();
  const { channelId } = route.useParams();
  const channel = useQuery({
    queryKey: ["channel", channelId],
    queryFn: () => api.channel(channelId),
  });
  // Deleted, maybe in another tab while this one still shows it.
  const gone = isGone(channel.error);
  if (channel.data?.deletingAt && !gone)
    return <HalfDeleted channel={channel.data} />;
  if (channel.data && !gone)
    return <Editor key={channelId} channel={channel.data} />;
  if (gone) return <ChannelGone title="Channel" />;
  return (
    <section>
      <PageHead title="Channel" />
      <QueryState
        pending={channel.isPending}
        shape="channel"
        error={channel.error}
        retry={channel.refetch}
      />
    </section>
  );
}

function Card({
  title,
  actions,
  children,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card">
      <div className="card-head">
        <h2>{title}</h2>
        {actions && <div className="actions">{actions}</div>}
      </div>
      <div className="card-body">{children}</div>
    </section>
  );
}

const UNCHANGED: PlatformChange = { add: [], off: [] };

function Editor({ channel }: { channel: Channel }) {
  const { deletingAt, pictureAssetId, ...about } = channel;
  void deletingAt;
  const { id, archivedAt, ...saved } = about;
  const api = useApi();
  const { tab = "basics" } = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { confirm, toast } = useUi();
  const { newVideo } = useShell();
  // The sample workspace goes as a whole.
  const sample = useIsSample(id);
  /** What the owner changed, over what the Studio has. */
  const [changes, setChanges] = useState<Partial<ChannelDraft>>({});
  /** Of the platforms, what they added and took off: the list itself also changes in Accounts and in other windows. */
  const [platforms, setPlatforms] = useState<PlatformChange>(UNCHANGED);
  /** Problems show once the owner tried to save. */
  const [tried, setTried] = useState(false);
  const [uploading, setUploading] = useState(false);
  /** What the last save stopped: it stays until the owner has read it. */
  const [stopped, setStopped] = useState<StoppedPost[]>([]);

  const draft: ChannelDraft = {
    ...saved,
    ...changes,
    platforms: withChange(saved.platforms, platforms),
  };
  const problems = problemsOf(draft);
  const changed = new Set(changedKeys(saved, draft).map((k) => TAB_OF[k]));
  const wrong = new Set([...problems.keys()].map(tabOfPath));
  const dirty = changed.size > 0;
  const open = (to: Tab) =>
    void navigate({
      to: "/channels/$channelId",
      params: { channelId: id },
      search: { tab: to },
      replace: true,
    });

  /** Not awaited: the page is right already, and its buttons stay usable. */
  const refresh = () =>
    void queryClient.invalidateQueries({ queryKey: ["channels"] });
  const save = useMutation({
    mutationFn: async ({
      change,
    }: {
      from: Platform[];
      change: PlatformChange;
    }) => {
      const stops =
        change.off.length > 0 ? await api.channelStops(id, change.off) : [];
      if (stops.length > 0 && !(await confirm(stopsQuestion(stops))))
        return undefined;
      return api.updateChannel(id, {
        ...toSave(draft),
        platformChange: change,
      });
    },
    onSuccess: (its, { from, change }) => {
      if (!its) return;
      const { stopped = [], ...now } = its;
      setStopped(stopped);
      queryClient.setQueryData(["channel", id], now);
      // What was typed while it was saved stays to be saved.
      setChanges((later) => (later === changes ? {} : later));
      setPlatforms((later) =>
        changeOf(withChange(from, change), withChange(from, later)),
      );
      setTried(false);
      toast({
        text: "Saved.",
        detail: "It applies to the steps that run from now on",
      });
      refresh();
      for (const key of ["voices", "calendar", "posting", "accounts"])
        void queryClient.invalidateQueries({ queryKey: [key] });
    },
  });
  const page = useRef<HTMLElement>(null);
  const trySave = () => {
    if (!dirty || uploading || save.isPending) return;
    const [first] = problems.keys();
    if (first === undefined)
      return save.mutate({ from: saved.platforms, change: platforms });
    setTried(true);
    sending(page.current);
    if (!wrong.has(tab)) open(tabOfPath(first));
  };
  useKeys({ "mod+s": trySave });

  const archive = useMutation({
    mutationFn: (archived: boolean) => api.setArchived(id, archived),
    onSuccess: (now, archived) => {
      queryClient.setQueryData(["channel", id], now);
      toast({
        text: archived ? "Channel archived" : "Channel restored",
        detail: archived
          ? "It is hidden from the lists; its videos stay"
          : "It is back in the lists",
        action: { label: "Undo", run: () => archive.mutate(!archived) },
      });
      refresh();
    },
  });
  useBlocker({
    // Another tab of the same channel keeps the draft.
    shouldBlockFn: async ({ current, next }) =>
      next.pathname !== current.pathname &&
      !(await confirm({
        title: "Leave without saving?",
        body: `Your changes to ${saved.name} are lost.`,
        confirm: "Leave",
        danger: true,
      })),
    enableBeforeUnload: dirty,
    disabled: !dirty,
  });

  const part: PartProps = {
    draft,
    set: ({ platforms: list, ...change }) => {
      save.reset();
      if (list) setPlatforms(changeOf(saved.platforms, list));
      setChanges((was) => ({ ...was, ...change }));
    },
    problem: (path) => (tried ? problems.get(path) : undefined),
  };
  const { palette } = saved.brandKit;
  return (
    <section ref={page} data-sends>
      <PageHead
        title={saved.name}
        note={archivedAt ? "(archived)" : undefined}
        mark={
          <span
            className="channel-mark"
            aria-hidden="true"
            style={{ background: palette.bg, color: palette.accent }}
          >
            <ChannelPicture id={pictureAssetId} name={saved.name} />
          </span>
        }
        actions={
          <>
            <a className="btn" href={api.exportUrl(id)} download>
              Export
            </a>
            <button
              type="button"
              className="btn"
              disabled={archive.isPending}
              onClick={() => archive.mutate(!archivedAt)}
            >
              {archivedAt ? "Restore" : "Archive"}
            </button>
            {!sample && <DeleteChannel channel={channel} />}
            {!archivedAt && (
              <button
                type="button"
                className="btn primary"
                onClick={() => newVideo(id)}
              >
                <Icon name="plus" size={13} />
                Make a video
              </button>
            )}
          </>
        }
      >
        {archivedAt ? (
          "This channel is archived: restore it to make videos for it again."
        ) : (
          <span className="mono">
            {saved.slug} · {saved.language.toUpperCase()}
          </span>
        )}
      </PageHead>
      <Problems error={archive.error} />
      {stopped.length > 0 && (
        <StoppedPosts posts={stopped} onClose={() => setStopped([])} />
      )}
      <nav className="tabs" aria-label="Settings of the channel">
        {TAB_IDS.map((t) => (
          <Link
            key={t}
            to="/channels/$channelId"
            params={{ channelId: id }}
            search={{ tab: t }}
            replace
            aria-current={t === tab ? "page" : undefined}
          >
            {TABS[t]}
            {tried && wrong.has(t) ? (
              <i className="wrong" title="Something to fix" />
            ) : (
              changed.has(t) && <i title="Not saved yet" />
            )}
          </Link>
        ))}
      </nav>
      {tab === "accounts" ? (
        <AccountsPanel channel={channel} locked={sample || !!archivedAt} />
      ) : tab === "posting" ? (
        <PostingTab channel={channel} locked={sample || !!archivedAt} />
      ) : tab === "statistics" ? (
        <ChannelStatistics channel={channel} sample={sample} />
      ) : tab === "videos" ? (
        <ChannelVideos channelId={id} archived={archivedAt !== null} />
      ) : tab === "references" ? (
        <ReferencesTab
          channel={channel}
          onUsed={(now) => {
            queryClient.setQueryData(["channel", id], now);
            // The rules typed before are replaced too; the rest stays to be saved.
            setChanges((was) => {
              const others = { ...was };
              delete others.styleMd;
              return others;
            });
            toast({
              text: `${now.name} has its new STYLE.md`,
              detail: "It applies to the steps that run from now on",
              action: { label: "Open it", run: () => open("style") },
            });
          }}
        />
      ) : (
        <form
          className="channel-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            trySave();
          }}
          noValidate
        >
          <TabBody
            tab={tab}
            part={part}
            channel={channel}
            onUpload={setUploading}
          />
          <button type="submit" hidden />
        </form>
      )}
      {dirty && (
        <div className="savebar" role="region" aria-label="Unsaved changes">
          <Problems error={save.error} />
          <p>
            <b>Not saved yet:</b>{" "}
            {TAB_IDS.filter((t) => changed.has(t))
              .map((t) => TABS[t])
              .join(", ")}
            {tried && problems.size > 0 && (
              <span className="error"> · Something needs a fix first</span>
            )}
          </p>
          <button
            type="button"
            className="btn ghost"
            disabled={save.isPending}
            onClick={() => {
              setChanges({});
              setTried(false);
              save.reset();
            }}
          >
            Discard
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={save.isPending || uploading}
            onClick={trySave}
          >
            Save<kbd>⌘S</kbd>
          </button>
        </div>
      )}
    </section>
  );
}

function TabBody({
  tab,
  part,
  channel,
  onUpload,
}: {
  tab: Exclude<
    Tab,
    "videos" | "references" | "accounts" | "posting" | "statistics"
  >;
  part: PartProps;
  channel: Channel;
  onUpload: (busy: boolean) => void;
}) {
  const { draft } = part;
  if (tab === "basics")
    return (
      <Card title="Basics">
        <BasicsFields {...part} slugFixed />
      </Card>
    );
  if (tab === "brand")
    return (
      <div className="channel-cols">
        <div>
          <Card title="Colour">
            <PaletteFields {...part} />
          </Card>
          <Card title="Letters and logo">
            <LettersFields {...part} />
            <LogoField {...part} channelId={channel.id} onBusy={onUpload} />
          </Card>
        </div>
        <Card title="How it looks">
          <AccentPreview draft={draft} />
          <p className="hint">
            A dark and a light scene of one look, Night; there are three more.
            Where the accent is hard to read, a darker or lighter shade of it
            takes its place. Videos already rendered stay as they are.
          </p>
        </Card>
      </div>
    );
  if (tab === "avatar") return <AvatarTab part={part} channel={channel} />;
  if (tab === "voice") return <VoiceTab part={part} channel={channel} />;
  if (tab === "style")
    return (
      <Card
        title="The rules of its videos"
        actions={
          <Link
            className="btn ghost sm"
            to="/channels/$channelId"
            params={{ channelId: channel.id }}
            search={{ tab: "references" }}
            replace
          >
            <Icon name="film" size={13} />
            Write it from reference videos
          </Link>
        }
      >
        <StyleField {...part} />
      </Card>
    );
  if (tab === "pipeline")
    return (
      <div className="channel-cols even">
        <Card title="Default mode per step">
          <ModeFields {...part} />
          <p className="hint">
            A manual step waits for your review. A video can have its own modes.
            This is for the videos you start; for a channel that runs by itself,
            see its{" "}
            <Link to="/autopilot/$channelId" params={{ channelId: channel.id }}>
              Autopilot
            </Link>
            .
          </p>
        </Card>
        <Card title="Agents">
          <AgentFields {...part} />
          <DrawingFields {...part} />
        </Card>
      </div>
    );
  return (
    <div className="channel-cols even">
      <Card
        title="Sources"
        actions={
          <Link
            className="btn ghost sm"
            to="/topics"
            search={{ channel: channel.id }}
          >
            Topics found
          </Link>
        }
      >
        <SourcesFields {...part} />
      </Card>
      <Card title="Brief for scoring">
        <BriefField {...part} />
      </Card>
    </div>
  );
}

function AvatarTab({ part, channel }: { part: PartProps; channel: Channel }) {
  const { draft, set } = part;
  const { avatar } = draft;
  const history = useAvatars().data?.find((h) => h.channelId === channel.id);
  const waiting = history?.versions.find((v) => !v.approvedAt);
  return (
    <div className={avatar ? "channel-cols" : undefined}>
      <div className="card">
        <AvatarSwitch draft={draft} set={set} last={lastUsed(history)} />
        {avatar && (
          <div className="card-body">
            <p>
              {describeLook(avatar.look)}.{" "}
              {avatar.presence === "always"
                ? "On screen for the whole video, below the scenes."
                : "In some scenes, as the storyboard picks."}
              {channel.avatar &&
                waiting &&
                ` Version ${waiting.version} is waiting for your approval.`}
            </p>
            {channel.avatar ? (
              <div>
                <Link
                  className="btn"
                  to="/avatars/$channelId"
                  params={{ channelId: channel.id }}
                >
                  <Icon name="smile" size={13} />
                  Design it in Avatars
                </Link>
              </div>
            ) : (
              <p className="hint">
                Save the channel to use it, then design it in Avatars.
              </p>
            )}
          </div>
        )}
      </div>
      {avatar && (
        <Card title="How it looks">
          <BrandPreview draft={draft} avatar />
        </Card>
      )}
    </div>
  );
}

function VoiceTab({ part, channel }: { part: PartProps; channel: Channel }) {
  const { draft, set } = part;
  const voices = useVoices();
  const saved = voices.data?.find((v) =>
    v.versions.some((x) => x.id === channel.voiceVersionId),
  );
  // An AI voice without settings is one of the cards already.
  const own =
    !channel.voiceVersionId &&
    channel.language === draft.language &&
    (channel.voice.source === "clone" || channel.voice.settings)
      ? channel.voice
      : undefined;
  return (
    <Card
      title="Voice"
      actions={
        saved ? (
          <Link
            className="btn ghost sm"
            to="/voices/$voiceId"
            params={{ voiceId: saved.id }}
          >
            Tune {saved.name} in Voices
          </Link>
        ) : (
          <Link
            className="btn ghost sm"
            to="/voices/new"
            search={{ channel: channel.id }}
          >
            Hear it and tune it in Voices
          </Link>
        )
      }
    >
      <VoiceFields draft={draft} set={set} own={own} />
    </Card>
  );
}

/** Whole rows of the grid at every width, as on the Videos page. */
const SHOWN = 12;
function ChannelVideos({
  channelId,
  archived,
}: {
  channelId: string;
  archived: boolean;
}) {
  const api = useApi();
  const { newVideo } = useShell();
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const videos = useQuery({
    queryKey: ["videos", channelId],
    queryFn: () => api.videos(channelId),
    refetchInterval: REFRESH_MS,
  });
  if (!videos.data)
    return (
      <QueryState
        pending={videos.isPending}
        shape="videoRows"
        error={videos.error}
        retry={videos.refetch}
      />
    );
  const { length } = videos.data;
  if (length === 0)
    return (
      <EmptyState
        icon="film"
        title="No video yet"
        action={
          !archived && (
            <button
              type="button"
              className="btn primary"
              onClick={() => newVideo(channelId)}
            >
              Make the first one
            </button>
          )
        }
      >
        A video starts from a topic: your own, a page, or one the daily scan
        found.
      </EmptyState>
    );
  return (
    <>
      <VideoGrid
        videos={videos.data.slice(0, SHOWN)}
        channels={new Map(channels.data?.map((c) => [c.id, c]))}
      />
      <Link className="btn" to="/videos" search={{ channel: channelId }}>
        {length > SHOWN && length < VIDEO_LIST_LIMIT
          ? `All ${length} in Videos`
          : "Open in Videos"}
      </Link>
    </>
  );
}
