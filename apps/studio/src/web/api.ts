import {
  ChannelAccounts,
  OneYes,
  type OneYesAnswer,
  AutopilotOverview,
  AutopilotCount,
  AutopilotDay,
  type AutopilotChange,
  type AutopilotForAllChange,
  DecisionPage,
  type DecisionQuery,
  HourDecided,
  type HourLeft,
  type TopicGiven,
  TopicDetail,
  TopicLibraryPage,
  type TopicDetailQuery,
  type TopicLibraryQuery,
  type TopicMoved,
  type TopicOfHour,
  type TopicPick,
  type TopicRefused,
  TopicStarted,
  type WeekDraft,
  WeekPreview,
  WaitingForYes,
  ChannelNumbers,
  SignInAttempt,
  type BufferSignIn,
  type AccountAction,
  type PostingPlatform,
  StorageFreed,
  StorageOverview,
  VideoFiles,
  VideoNumbers,
  Calendar,
  CalendarPost,
  PostingOverview,
  PostStory,
  AvatarHistory,
  AvatarHistoryList,
  Channel,
  ChannelSaved,
  PlatformStops,
  ChannelDeletionPlan,
  ChannelList,
  type ChannelDelete,
  ChannelReferences,
  ChannelTopic,
  ChannelTopics,
  EventPage,
  Notifications,
  NotificationsCleared,
  StudioStatus,
  SearchResults,
  SystemInfo,
  TrendScanSummary,
  ChannelDiscovery,
  type DiscoveryPreferences,
  LastNight,
  LibraryItem,
  LibraryList,
  Settings,
  StyleRun,
  StepDiff,
  Video,
  Voice,
  VoiceList,
  Setup,
  VoiceSample,
  VoiceSampleList,
  VoiceTake,
  VoiceTakeList,
  VideoDetail,
  VideoList,
  type VideoSummary,
  type AssetKind,
  type CalendarQuery,
  type PostAction,
  type PostingChange,
  type PackTextsAction,
  type Platform,
  type PostPlan,
  type PostUpdate,
  type ChannelAvatar,
  type ChannelSave,
  type ChannelUpdate,
  type CommentCreate,
  type CommentUpdate,
  type ChannelSummary,
  type EventQuery,
  type LibraryItemInput,
  type LibraryQuery,
  type GateAction,
  type Mode,
  type NotificationsRead,
  type ReferenceCreate,
  type SettingsUpdate,
  type SoundBan,
  type StepKind,
  type ThumbnailAction,
  BlindTest,
  BlindTestList,
  type BlindTestCreate,
  type BlindVoteCreate,
  type VideoCreate,
  type VoiceConfig,
  type VoiceCreate,
  type VoiceSampleCreate,
  type VoiceTakeCreate,
  type VideoVoiceChoice,
  type NoteSeen,
} from "@media/schema";
import { createContext, useContext } from "react";

/** One validation problem the Studio reported (Zod issue). */
export interface Issue {
  path: (string | number)[];
  message: string;
}

/** An API call that did not answer 2xx; `message` is the Studio's `error` text when it sent one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly issues: Issue[] = [],
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** What the pages read from and send to the Studio API. Answers are validated with the shared Zod schemas. */
export interface StudioApi {
  channels(options?: { archived?: boolean }): Promise<ChannelSummary[]>;
  accounts(id: string): Promise<ChannelAccounts>;
  bufferSignIn(input: BufferSignIn): Promise<SignInAttempt>;
  signIn(
    platform: PostingPlatform,
    instagramOnly: boolean,
  ): Promise<SignInAttempt>;
  /** How far the sign-in in the other window is. */
  signInNow(id: string): Promise<SignInAttempt>;
  changeAccounts(id: string, input: AccountAction): Promise<ChannelAccounts>;
  channel(id: string): Promise<Channel>;
  createChannel(input: ChannelSave): Promise<Channel>;
  updateChannel(id: string, input: ChannelUpdate): Promise<ChannelSaved>;
  /** How many posts this list would stop, by platform (FR-PO-12). */
  channelStops(id: string, off: Platform[]): Promise<PlatformStops>;
  /** The versions of every channel's avatar (FR-AV-3). */
  avatars(): Promise<AvatarHistory[]>;
  saveAvatar(channelId: string, avatar: ChannelAvatar): Promise<AvatarHistory>;
  /** The channel's next videos show this version. */
  approveAvatar(channelId: string, version: number): Promise<AvatarHistory>;
  setArchived(id: string, archived: boolean): Promise<Channel>;
  /** What a deletion of the channel takes with it (V12-93). */
  channelDeletion(id: string): Promise<ChannelDeletionPlan>;
  deleteChannel(id: string, asked: ChannelDelete): Promise<void>;
  /** The URL that downloads the channel archive (FR-CH-2). */
  exportUrl(id: string): string;
  importChannel(archive: Blob): Promise<Channel>;
  /** Owner upload (TRD §4.2): asset row, then a PUT of the bytes to the presigned URL. */
  uploadAsset(kind: AssetKind, file: Blob, channelId?: string): Promise<string>;
  /** With `download`, the URL saves the file under that name instead of opening it. */
  assetUrl(id: string, download?: string): Promise<string>;
  videos(channelId?: string): Promise<VideoSummary[]>;
  /** The videos set for the last night, and what became of each (FR-PL-12). */
  lastNight(): Promise<LastNight>;
  /** Starts a video from a manual topic (FR-TP-1): now, or at its `startAt`. */
  createVideo(input: VideoCreate): Promise<Video>;
  /** The video with every version of its steps. */
  video(id: string): Promise<VideoDetail>;
  /** A video that waits for its hour (FR-PL-12): starts now, at another one, or never. */
  startVideo(id: string): Promise<VideoDetail>;
  moveStart(id: string, startAt: string): Promise<VideoDetail>;
  deleteVideo(id: string): Promise<void>;
  discardVideo(id: string): Promise<VideoDetail>;
  /** A gate action on the latest version of a step (FR-PL-3). */
  gate(stepId: string, action: GateAction): Promise<VideoDetail>;
  /** What only a thumbnail step can do (V12-99): each makes a new version. */
  thumbnail(stepId: string, action: ThumbnailAction): Promise<VideoDetail>;
  /** What the owner does with the texts of a publish pack (FR-PP-2). */
  packTexts(stepId: string, action: PackTextsAction): Promise<VideoDetail>;
  /** Runs a failed step again (TRD §6). */
  retryStep(stepId: string): Promise<VideoDetail>;
  /** Stops a step's job (FR-PL-10); `retryStep` starts it again. */
  cancelStep(stepId: string): Promise<VideoDetail>;
  cancelScan(scanId: string): Promise<TrendScanSummary>;
  /** The channel's reference videos and its latest STYLE.md made from them (FR-CH-5). */
  references(channelId: string): Promise<ChannelReferences>;
  addReference(
    channelId: string,
    reference: ReferenceCreate,
  ): Promise<ChannelReferences>;
  deleteReference(id: string): Promise<void>;
  /** Asks the worker for a STYLE.md from the references. */
  writeStyle(channelId: string): Promise<StyleRun>;
  cancelStyle(runId: string): Promise<StyleRun>;
  /** The channel's STYLE.md is this one from now on. */
  useStyle(runId: string): Promise<Channel>;
  dismissStyle(runId: string): Promise<StyleRun>;
  /** The saved voices (FR-VO-8), by name. */
  voices(): Promise<Voice[]>;
  createVoice(input: VoiceCreate): Promise<Voice>;
  /** Saves the next version; the channels keep the one they use. */
  addVoiceVersion(id: string, voice: VoiceConfig): Promise<Voice>;
  renameVoice(id: string, name: string): Promise<Voice>;
  deleteVoice(id: string): Promise<void>;
  /** The channel speaks with this version from its next video on. */
  assignVoice(channelId: string, versionId: string): Promise<Channel>;
  /** The recordings of the owner's voice (FR-VO-6). */
  voiceSamples(): Promise<VoiceSample[]>;
  addVoiceSample(input: VoiceSampleCreate): Promise<VoiceSample>;
  deleteVoiceSample(id: string): Promise<void>;
  /** The test takes of the last 14 days, the newest first (FR-VO-7). */
  voiceTakes(): Promise<VoiceTake[]>;
  createVoiceTake(input: VoiceTakeCreate): Promise<VoiceTake>;
  /** The blind tests (FR-VO-9), the newest first. */
  blindTests(): Promise<BlindTest[]>;
  /** Who speaks is in it only after the last vote. */
  blindTest(id: string): Promise<BlindTest>;
  createBlindTest(input: BlindTestCreate): Promise<BlindTest>;
  voteBlind(id: string, vote: BlindVoteCreate): Promise<BlindTest>;
  deleteBlindTest(id: string): Promise<void>;
  /** Deletes a test take of the Voice Lab; one that is not finished is stopped. */
  deleteVoiceTake(takeId: string): Promise<void>;
  /** The workers, and every job that has not finished (FR-UI-3). */
  status(): Promise<StudioStatus>;
  /** The activity log, newest first (FR-UI-4). */
  events(query?: Partial<EventQuery>): Promise<EventPage>;
  notifications(): Promise<Notifications>;
  readNotifications(which: NotificationsRead): Promise<Notifications>;
  /** Every one up to this id. */
  clearNotifications(upTo: number): Promise<NotificationsCleared>;
  restoreNotifications(clearedAt: string): Promise<Notifications>;
  /** A version's output against the previous version's (FR-PL-7). */
  stepDiff(stepId: string): Promise<StepDiff>;
  /** FR-PL-9: a comment at a time of a preview or a final. */
  addComment(stepId: string, comment: CommentCreate): Promise<VideoDetail>;
  updateComment(id: string, update: CommentUpdate): Promise<VideoDetail>;
  deleteComment(id: string): Promise<VideoDetail>;
  /** The video's own mode for a step; null falls back to the channel default (FR-PL-4). */
  setMode(
    videoId: string,
    kind: StepKind,
    mode: Mode | null,
  ): Promise<VideoDetail>;
  /** The video's own voice; null: the channel's (FR-VO-11). */
  setVoice(
    videoId: string,
    choice: VideoVoiceChoice | null,
  ): Promise<VideoDetail>;
  /** Titles, topics and script lines with every word of `q` (FR-UI-6). */
  search(q: string): Promise<SearchResults>;
  /** What takes the space, by channel, video and kind (V12-94). */
  storage(): Promise<StorageOverview>;
  /** What deleting the files of these videos would give back. */
  checkFree(videoIds: string[]): Promise<StorageFreed>;
  freeFiles(videoIds: string[]): Promise<StorageFreed>;
  videoFiles(id: string): Promise<VideoFiles>;
  /** Keeps the film past its days, or lets it go. */
  keepFilm(id: string, keep: boolean): Promise<VideoFiles>;
  /** What the Studio is connected to and what it stores. */
  system(): Promise<SystemInfo>;
  settings(): Promise<Settings>;
  /** What is really set up; the sample workspace never counts (FR-UI-7). */
  setup(): Promise<Setup>;
  addSample(): Promise<Setup>;
  /** Everything in the sample workspace, and nothing else. */
  removeSample(): Promise<Setup>;
  /** The posts of a week, the finished videos without a date, and the free hours (FR-CA-1). */
  calendar(query: CalendarQuery): Promise<Calendar>;
  /** Plans, moves or (`plannedAt: null`) takes off; answers with the video's posts. */
  planPosts(videoId: string, plan: PostPlan): Promise<CalendarPost[]>;
  /** The next free hour, the owner's yes, their stop, and that taken back (FR-PO-3 to FR-PO-5). */
  actOnPosts(videoId: string, action: PostAction): Promise<CalendarPost[]>;
  /** The Autopilot of every channel, and what holds for all of them (FR-AP-1, FR-AP-2). */
  autopilot(): Promise<AutopilotOverview>;
  changeAutopilotForAll(
    change: AutopilotForAllChange,
  ): Promise<AutopilotOverview>;
  changeAutopilot(
    channelId: string,
    change: AutopilotChange,
  ): Promise<AutopilotOverview>;
  /** The coming week for settings that are not saved; it changes nothing (FR-AP-6). */
  autopilotWeek(channelId: string, draft: WeekDraft): Promise<WeekPreview>;
  /** The one Stop for everything, and going on (FR-AP-3). */
  stopAutopilot(
    stopped: boolean,
    shown?: string | null,
  ): Promise<AutopilotOverview>;
  /** The same for one channel. */
  stopChannel(
    channelId: string,
    stopped: boolean,
    shown?: string,
  ): Promise<AutopilotOverview>;
  /** Ends the pause after failures. */
  endPause(channelId: string, shown?: string): Promise<AutopilotOverview>;
  /** The daily view (FR-AP-8): what waits, what comes, what stopped it. */
  autopilotDay(): Promise<AutopilotDay>;
  /** What the menu and the Inbox say of it, on every page. */
  autopilotCount(): Promise<AutopilotCount>;
  /** What it did, and why (FR-AP-4). */
  autopilotLog(
    query: Partial<Pick<DecisionQuery, "channelId" | "show" | "before">>,
  ): Promise<DecisionPage>;
  noteSeen(note: NoteSeen): Promise<void>;
  /** The owner's answers about the topic of an hour. */
  pickTopic(channelId: string, pick: TopicPick): Promise<void>;
  giveTopic(channelId: string, topic: TopicGiven): Promise<void>;
  leaveHour(channelId: string, hour: HourLeft): Promise<HourDecided>;
  refuseTopic(channelId: string, topic: TopicRefused): Promise<void>;
  /** The topic goes to another hour, or nothing changes. */
  moveTopic(channelId: string, move: TopicMoved): Promise<HourDecided>;
  /** Out of the plan; the Autopilot does not take it again by itself. */
  removeTopic(channelId: string, topic: TopicOfHour): Promise<HourDecided>;
  /** Its video is made now, for its hour. */
  startTopic(channelId: string, topic: TopicOfHour): Promise<TopicStarted>;
  /** The finished videos of the Autopilot that wait for the owner (FR-AP-5). */
  waitingForYes(): Promise<WaitingForYes>;
  /** All that one yes approves; 404 for a video the owner began. */
  oneYes(videoId: string): Promise<OneYes>;
  /** Refused (409) when it is not what was shown any more. */
  sayYes(videoId: string, answer: OneYesAnswer): Promise<OneYes>;
  sayNo(videoId: string): Promise<OneYes>;
  /** Back to its film, with its hour kept. */
  changeFilm(videoId: string): Promise<OneYes>;
  posting(): Promise<PostingOverview>;
  /** A channel's settings together, or its pause alone. */
  changePosting(
    channelId: string,
    change: PostingChange,
  ): Promise<PostingOverview>;
  /** The one Stop for everything. */
  stopPosting(stopped: boolean): Promise<PostingOverview>;
  /** The owner has read that the Studio was away. */
  seenAway(): Promise<PostingOverview>;
  /** Asks the platforms that do not answer now, not in a minute. */
  tryPlatforms(): Promise<PostingOverview>;
  /** The stored numbers of its posts (FR-ST-1); no platform is asked. */
  videoNumbers(id: string): Promise<VideoNumbers>;
  channelNumbers(id: string): Promise<ChannelNumbers>;
  /** One post, and all that happened to it (FR-PO-10). */
  postStory(videoId: string, platform: Platform): Promise<PostStory>;
  /** The owner posted it, or did not after all, and where it is (FR-CA-3). */
  updatePost(
    videoId: string,
    platform: Platform,
    update: PostUpdate,
  ): Promise<CalendarPost[]>;
  /** The agents (FR-PL-11), and the calendar's Telegram reminders (FR-CA-2). */
  updateSettings(update: SettingsUpdate): Promise<Settings>;
  /** Every global item, plus one channel's (FR-LIB-1). */
  library(query: LibraryQuery): Promise<LibraryItem[]>;
  /** One item per (kind, key): what the channel (or the global scope) uses. */
  libraryResolved(query: LibraryQuery): Promise<LibraryItem[]>;
  createLibraryItem(input: LibraryItemInput): Promise<LibraryItem>;
  deleteLibraryItem(id: string): Promise<void>;
  /** Never this sound again, or that taken back (FR-SD-4). */
  banSound(ban: SoundBan): Promise<void>;
  /** The channel's latest scan and the topics of its newest finished one (FR-TP-2). */
  topics(channelId: string): Promise<ChannelTopics>;
  /** A page of the topic library: one or all channels (FR-TP-2). */
  topicLibrary(query: Partial<TopicLibraryQuery>): Promise<TopicLibraryPage>;
  topicDetail(
    channelId: string,
    topicId: string,
    query: Partial<TopicDetailQuery>,
  ): Promise<TopicDetail>;
  /** How a channel searches for topics and keeps them. */
  discovery(channelId: string): Promise<ChannelDiscovery>;
  saveDiscovery(
    channelId: string,
    preferences: DiscoveryPreferences,
  ): Promise<ChannelDiscovery>;
  /** Starts a trend scan now. */
  scanTopics(channelId: string): Promise<TrendScanSummary>;
  dismissTopic(topicId: string): Promise<ChannelTopic>;
  restoreTopic(topicId: string): Promise<ChannelTopic>;
  /** Starts a video on the topic's page (a URL topic); the topic is marked used. */
  videoFromTopic(
    topicId: string,
    startAt?: string,
    title?: string,
  ): Promise<Video>;
}

interface Schema<T> {
  parse(value: unknown): T;
}

const asIssues = (value: unknown): Issue[] =>
  Array.isArray(value)
    ? value.filter(
        (i): i is Issue =>
          typeof i === "object" &&
          i !== null &&
          Array.isArray((i as Issue).path) &&
          typeof (i as Issue).message === "string",
      )
    : [];

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** `baseUrl` is empty in the browser (same origin); tests point it at a real Studio. */
export function createApi(
  baseUrl = "",
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): StudioApi {
  async function call(path: string, init: RequestInit = {}): Promise<Response> {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers: { accept: "application/json", ...init.headers },
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined);
      const fields =
        body && typeof body === "object"
          ? (body as { error?: unknown; issues?: unknown })
          : {};
      throw new ApiError(
        response.status,
        fields.error === undefined
          ? `HTTP ${response.status}`
          : String(fields.error),
        asIssues(fields.issues),
      );
    }
    return response;
  }
  /** For an answer the page does not read: it asks for the whole again. */
  const done = async (path: string, init: RequestInit): Promise<void> => {
    await call(path, init);
  };
  async function json<T>(
    path: string,
    schema: Schema<T>,
    init?: RequestInit,
  ): Promise<T> {
    return schema.parse(await (await call(path, init)).json());
  }
  const send = (method: string, body?: unknown): RequestInit => ({
    method,
    ...(body === undefined
      ? {}
      : {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }),
  });
  const libraryQuery = (q: LibraryQuery) => {
    const params = new URLSearchParams();
    if (q.channelId) params.set("channelId", q.channelId);
    if (q.kind) params.set("kind", q.kind);
    const query = params.toString();
    return query ? `?${query}` : "";
  };
  const postsPath = (videoId: string) =>
    `/api/videos/${encodeURIComponent(videoId)}/posts`;
  const videoPath = (id: string) => `/api/videos/${encodeURIComponent(id)}`;
  const blindPath = (id: string) =>
    `/api/blind-tests/${encodeURIComponent(id)}`;
  const stylePath = (id: string) => `/api/style-runs/${encodeURIComponent(id)}`;
  const voicePath = (id: string) => `/api/voices/${encodeURIComponent(id)}`;
  const channelPath = (id: string) => `/api/channels/${encodeURIComponent(id)}`;

  return {
    channels: (options) =>
      json(
        options?.archived ? "/api/channels?archived=true" : "/api/channels",
        ChannelList,
      ),
    accounts: (id) => json(`${channelPath(id)}/accounts`, ChannelAccounts),
    bufferSignIn: (input) =>
      json("/api/accounts/buffer", SignInAttempt, {
        ...send("POST", input),
        redirect: "error",
      }),
    signIn: (platform, instagramOnly) =>
      json(
        "/api/accounts/sign-in",
        SignInAttempt,
        send("POST", { platform, instagramOnly }),
      ),
    signInNow: (id) =>
      json(`/api/accounts/sign-in/${encodeURIComponent(id)}`, SignInAttempt),
    changeAccounts: (id, input) =>
      json(`${channelPath(id)}/accounts`, ChannelAccounts, send("POST", input)),
    channel: (id) => json(channelPath(id), Channel),
    createChannel: (input) =>
      json("/api/channels", Channel, send("POST", input)),
    updateChannel: (id, input) =>
      json(channelPath(id), ChannelSaved, send("PUT", input)),
    channelStops: (id, off) =>
      json(`${channelPath(id)}/stops?off=${off.join(",")}`, PlatformStops),
    avatars: () => json("/api/avatars", AvatarHistoryList),
    saveAvatar: (channelId, avatar) =>
      json(
        `${channelPath(channelId)}/avatars`,
        AvatarHistory,
        send("POST", avatar),
      ),
    approveAvatar: (channelId, version) =>
      json(
        `${channelPath(channelId)}/avatar`,
        AvatarHistory,
        send("PUT", { version }),
      ),
    setArchived: (id, archived) =>
      json(
        `${channelPath(id)}/${archived ? "archive" : "restore"}`,
        Channel,
        send("POST"),
      ),
    channelDeletion: (id) =>
      json(`${channelPath(id)}/deletion`, ChannelDeletionPlan),
    deleteChannel: async (id, asked) => {
      await call(`${channelPath(id)}/deletion`, send("POST", asked));
    },
    exportUrl: (id) => `${baseUrl}${channelPath(id)}/export`,
    importChannel: async (archive) =>
      json("/api/channels/import", Channel, {
        method: "POST",
        headers: { "content-type": "application/gzip" },
        body: new Uint8Array(await archive.arrayBuffer()),
      }),
    uploadAsset: async (kind, file, channelId) => {
      // Over plain http a browser can't make the checksum, and the storage only
      // takes files from the origins it knows.
      if (!(crypto.subtle as SubtleCrypto | undefined))
        throw new Error(
          "Files can't be added from here. Open the Studio on the computer.",
        );
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mime = file.type || "application/octet-stream";
      const created = (await (
        await call(
          "/api/assets",
          send("POST", {
            kind,
            bytes: bytes.byteLength,
            sha256: await sha256(bytes),
            mime,
            ...(channelId ? { channelId } : {}),
          }),
        )
      ).json()) as { assetId: string; uploadUrl: string };
      const put = await fetchImpl(created.uploadUrl, {
        method: "PUT",
        body: bytes,
        headers: { "content-type": mime },
      });
      if (!put.ok)
        throw new ApiError(put.status, `upload failed (HTTP ${put.status})`);
      return created.assetId;
    },
    assetUrl: async (id, download) =>
      (
        (await (
          await call(
            `/api/assets/${encodeURIComponent(id)}/url${download ? `?download=${encodeURIComponent(download)}` : ""}`,
          )
        ).json()) as { url: string }
      ).url,
    library: (q) => json(`/api/library${libraryQuery(q)}`, LibraryList),
    libraryResolved: (q) =>
      json(`/api/library/resolved${libraryQuery(q)}`, LibraryList),
    createLibraryItem: (input) =>
      json("/api/library", LibraryItem, send("POST", input)),
    deleteLibraryItem: async (id) => {
      await call(`/api/library/${encodeURIComponent(id)}`, send("DELETE"));
    },
    banSound: async (ban) => {
      await call("/api/library/sounds/ban", send("PUT", ban));
    },
    videos: (channelId) =>
      json(
        channelId
          ? `/api/videos?channelId=${encodeURIComponent(channelId)}`
          : "/api/videos",
        VideoList,
      ),
    lastNight: () => json("/api/videos/last-night", LastNight),
    createVideo: (input) => json("/api/videos", Video, send("POST", input)),
    video: (id) => json(videoPath(id), VideoDetail),
    startVideo: (id) =>
      json(`${videoPath(id)}/start`, VideoDetail, send("POST")),
    moveStart: (id, startAt) =>
      json(`${videoPath(id)}/start-at`, VideoDetail, send("PUT", { startAt })),
    deleteVideo: async (id) => {
      await call(videoPath(id), send("DELETE"));
    },
    storage: () => json("/api/storage", StorageOverview),
    checkFree: (videoIds) =>
      json(
        "/api/storage/free",
        StorageFreed,
        send("POST", { videoIds, check: true }),
      ),
    freeFiles: (videoIds) =>
      json("/api/storage/free", StorageFreed, send("POST", { videoIds })),
    videoFiles: (id) => json(`${videoPath(id)}/files`, VideoFiles),
    keepFilm: (id, keep) =>
      json(`${videoPath(id)}/keep`, VideoFiles, send("PUT", { keep })),
    discardVideo: (id) =>
      json(`${videoPath(id)}/discard`, VideoDetail, send("POST")),
    gate: (stepId, action) =>
      json(
        `/api/steps/${encodeURIComponent(stepId)}/gate`,
        VideoDetail,
        send("POST", action),
      ),
    thumbnail: (stepId, action) =>
      json(
        `/api/steps/${encodeURIComponent(stepId)}/thumbnail`,
        VideoDetail,
        send("POST", action),
      ),
    packTexts: (stepId, action) =>
      json(
        `/api/steps/${encodeURIComponent(stepId)}/texts`,
        VideoDetail,
        send("POST", action),
      ),
    retryStep: (stepId) =>
      json(
        `/api/steps/${encodeURIComponent(stepId)}/retry`,
        VideoDetail,
        send("POST", {}),
      ),
    cancelStep: (stepId) =>
      json(
        `/api/steps/${encodeURIComponent(stepId)}/cancel`,
        VideoDetail,
        send("POST", {}),
      ),
    cancelScan: (scanId) =>
      json(
        `/api/scans/${encodeURIComponent(scanId)}/cancel`,
        TrendScanSummary,
        send("POST", {}),
      ),
    references: (channelId) =>
      json(`${channelPath(channelId)}/references`, ChannelReferences),
    addReference: (channelId, reference) =>
      json(
        `${channelPath(channelId)}/references`,
        ChannelReferences,
        send("POST", reference),
      ),
    deleteReference: async (id) => {
      await call(`/api/references/${encodeURIComponent(id)}`, send("DELETE"));
    },
    writeStyle: (channelId) =>
      json(`${channelPath(channelId)}/style-runs`, StyleRun, send("POST", {})),
    cancelStyle: (id) =>
      json(`${stylePath(id)}/cancel`, StyleRun, send("POST", {})),
    useStyle: (id) => json(`${stylePath(id)}/use`, Channel, send("POST", {})),
    dismissStyle: (id) =>
      json(`${stylePath(id)}/dismiss`, StyleRun, send("POST", {})),
    voices: () => json("/api/voices", VoiceList),
    createVoice: (input) => json("/api/voices", Voice, send("POST", input)),
    addVoiceVersion: (id, voice) =>
      json(`${voicePath(id)}/versions`, Voice, send("POST", { voice })),
    renameVoice: (id, name) =>
      json(voicePath(id), Voice, send("PATCH", { name })),
    deleteVoice: async (id) => {
      await call(voicePath(id), send("DELETE"));
    },
    assignVoice: (channelId, versionId) =>
      json(
        `${channelPath(channelId)}/voice`,
        Channel,
        send("PUT", { versionId }),
      ),
    voiceSamples: () => json("/api/voice-samples", VoiceSampleList),
    addVoiceSample: (input) =>
      json("/api/voice-samples", VoiceSample, send("POST", input)),
    deleteVoiceSample: async (id) => {
      await call(
        `/api/voice-samples/${encodeURIComponent(id)}`,
        send("DELETE"),
      );
    },
    voiceTakes: () => json("/api/voice-takes", VoiceTakeList),
    createVoiceTake: (input) =>
      json("/api/voice-takes", VoiceTake, send("POST", input)),
    blindTests: () => json("/api/blind-tests", BlindTestList),
    blindTest: (id) => json(blindPath(id), BlindTest),
    createBlindTest: (input) =>
      json("/api/blind-tests", BlindTest, send("POST", input)),
    voteBlind: (id, vote) =>
      json(`${blindPath(id)}/votes`, BlindTest, send("POST", vote)),
    deleteBlindTest: async (id) => {
      await call(blindPath(id), send("DELETE"));
    },
    deleteVoiceTake: async (takeId) => {
      await call(
        `/api/voice-takes/${encodeURIComponent(takeId)}`,
        send("DELETE"),
      );
    },
    status: () => json("/api/status", StudioStatus),
    events: (query = {}) => {
      const search = new URLSearchParams();
      for (const [name, value] of Object.entries(query))
        if (value !== undefined) search.set(name, String(value));
      return json(`/api/events?${search}`, EventPage);
    },
    notifications: () => json("/api/notifications", Notifications),
    readNotifications: (which) =>
      json("/api/notifications/read", Notifications, send("POST", which)),
    clearNotifications: (upTo) =>
      json(
        "/api/notifications/clear",
        NotificationsCleared,
        send("POST", { upTo }),
      ),
    restoreNotifications: (clearedAt) =>
      json(
        "/api/notifications/restore",
        Notifications,
        send("POST", { clearedAt }),
      ),
    stepDiff: (stepId) =>
      json(`/api/steps/${encodeURIComponent(stepId)}/diff`, StepDiff),
    addComment: (stepId, comment) =>
      json(
        `/api/steps/${encodeURIComponent(stepId)}/comments`,
        VideoDetail,
        send("POST", comment),
      ),
    updateComment: (id, update) =>
      json(
        `/api/comments/${encodeURIComponent(id)}`,
        VideoDetail,
        send("PATCH", update),
      ),
    deleteComment: (id) =>
      json(
        `/api/comments/${encodeURIComponent(id)}`,
        VideoDetail,
        send("DELETE"),
      ),
    setMode: (videoId, kind, mode) =>
      json(
        `/api/videos/${encodeURIComponent(videoId)}/modes/${kind}`,
        VideoDetail,
        send("PUT", { mode }),
      ),
    setVoice: (videoId, choice) =>
      json(
        `/api/videos/${encodeURIComponent(videoId)}/voice`,
        VideoDetail,
        send("PUT", { choice }),
      ),
    topics: (channelId) =>
      json(
        `/api/channels/${encodeURIComponent(channelId)}/topics`,
        ChannelTopics,
      ),
    topicLibrary: (query) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query))
        if (value !== undefined && value !== "") params.set(key, String(value));
      return json(`/api/topic-library?${params}`, TopicLibraryPage);
    },
    topicDetail: (channelId, topicId, query) => {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query))
        if (value !== undefined) params.set(key, String(value));
      return json(
        `${channelPath(channelId)}/topics/${encodeURIComponent(topicId)}?${params}`,
        TopicDetail,
      );
    },
    discovery: (channelId) =>
      json(`${channelPath(channelId)}/discovery`, ChannelDiscovery),
    saveDiscovery: (channelId, preferences) =>
      json(
        `${channelPath(channelId)}/discovery`,
        ChannelDiscovery,
        send("PUT", preferences),
      ),
    scanTopics: (channelId) =>
      json(
        `/api/channels/${encodeURIComponent(channelId)}/topics/scan`,
        TrendScanSummary,
        send("POST", {}),
      ),
    dismissTopic: (topicId) =>
      json(
        `/api/topics/${encodeURIComponent(topicId)}/dismiss`,
        ChannelTopic,
        send("POST", {}),
      ),
    restoreTopic: (topicId) =>
      json(
        `/api/topics/${encodeURIComponent(topicId)}/restore`,
        ChannelTopic,
        send("POST", {}),
      ),
    videoFromTopic: (topicId, startAt, title) =>
      json(
        `/api/topics/${encodeURIComponent(topicId)}/video`,
        Video,
        send("POST", { startAt, title }),
      ),
    search: (q) =>
      json(`/api/search?q=${encodeURIComponent(q)}`, SearchResults),
    system: () => json("/api/system?backup=1", SystemInfo),
    setup: () => json("/api/setup", Setup),
    addSample: () => json("/api/sample", Setup, send("POST", {})),
    removeSample: () => json("/api/sample", Setup, send("DELETE")),
    autopilot: () => json("/api/autopilot", AutopilotOverview),
    changeAutopilotForAll: (change) =>
      json("/api/autopilot", AutopilotOverview, send("PUT", change)),
    changeAutopilot: (id, change) =>
      json(
        `${channelPath(id)}/autopilot`,
        AutopilotOverview,
        send("PUT", change),
      ),
    autopilotWeek: (id, draft) =>
      json(
        `${channelPath(id)}/autopilot/week`,
        WeekPreview,
        send("POST", draft),
      ),
    stopAutopilot: (stopped, shown) =>
      json(
        "/api/autopilot/stop",
        AutopilotOverview,
        send("PUT", { stopped, shown }),
      ),
    stopChannel: (id, stopped, shown) =>
      json(
        `${channelPath(id)}/autopilot/stop`,
        AutopilotOverview,
        send("PUT", { stopped, shown }),
      ),
    endPause: (id, shown) =>
      json(
        `${channelPath(id)}/autopilot/pause`,
        AutopilotOverview,
        send("PUT", { paused: false, shown }),
      ),
    autopilotDay: () => json("/api/autopilot/day", AutopilotDay),
    autopilotCount: () => json("/api/autopilot/count", AutopilotCount),
    autopilotLog: (query) =>
      json(
        `/api/autopilot/log?${new URLSearchParams(
          Object.entries(query).map(([k, v]) => [k, String(v)]),
        )}`,
        DecisionPage,
      ),
    noteSeen: (note) => done("/api/autopilot/notes/seen", send("PUT", note)),
    pickTopic: (id, pick) =>
      done(`${channelPath(id)}/autopilot/pick`, send("POST", pick)),
    giveTopic: (id, topic) =>
      done(`${channelPath(id)}/autopilot/topic`, send("POST", topic)),
    leaveHour: (id, hour) =>
      json(`${channelPath(id)}/autopilot/hour`, HourDecided, send("PUT", hour)),
    refuseTopic: (id, topic) =>
      done(`${channelPath(id)}/autopilot/refuse`, send("POST", topic)),
    moveTopic: (id, move) =>
      json(
        `${channelPath(id)}/autopilot/move`,
        HourDecided,
        send("POST", move),
      ),
    removeTopic: (id, topic) =>
      json(
        `${channelPath(id)}/autopilot/remove`,
        HourDecided,
        send("POST", topic),
      ),
    startTopic: (id, topic) =>
      json(
        `${channelPath(id)}/autopilot/start`,
        TopicStarted,
        send("POST", topic),
      ),
    waitingForYes: () => json("/api/autopilot/waiting", WaitingForYes),
    oneYes: (id) => json(`${videoPath(id)}/yes`, OneYes),
    sayYes: (id, answer) =>
      json(`${videoPath(id)}/yes`, OneYes, send("POST", answer)),
    sayNo: (id) => json(`${videoPath(id)}/no`, OneYes, send("POST")),
    changeFilm: (id) =>
      json(`${videoPath(id)}/change`, OneYes, send("POST", { what: "film" })),
    calendar: (query) =>
      json(`/api/calendar?${new URLSearchParams({ ...query })}`, Calendar),
    planPosts: (videoId, plan) =>
      json(postsPath(videoId), CalendarPost.array(), send("PUT", plan)),
    actOnPosts: (videoId, action) =>
      json(postsPath(videoId), CalendarPost.array(), send("POST", action)),
    posting: () => json("/api/posting", PostingOverview),
    changePosting: (channelId, change) =>
      json(
        `/api/channels/${encodeURIComponent(channelId)}/posting`,
        PostingOverview,
        send("PUT", change),
      ),
    stopPosting: (stopped) =>
      json("/api/posting", PostingOverview, send("PUT", { stopped })),
    seenAway: () =>
      json("/api/posting", PostingOverview, send("PUT", { seen: true })),
    tryPlatforms: () =>
      json("/api/posting", PostingOverview, send("PUT", { tryNow: true })),
    videoNumbers: (id) =>
      json(`/api/videos/${encodeURIComponent(id)}/numbers`, VideoNumbers),
    channelNumbers: (id) =>
      json(`/api/channels/${encodeURIComponent(id)}/numbers`, ChannelNumbers),
    postStory: (videoId, platform) =>
      json(`${postsPath(videoId)}/${platform}`, PostStory),
    updatePost: (videoId, platform, update) =>
      json(
        `${postsPath(videoId)}/${platform}`,
        CalendarPost.array(),
        send("PATCH", update),
      ),
    settings: () => json("/api/settings", Settings),
    updateSettings: (update) =>
      json("/api/settings", Settings, send("PUT", update)),
  };
}

export const ApiContext = createContext<StudioApi | undefined>(undefined);

export function useApi(): StudioApi {
  const api = useContext(ApiContext);
  if (!api) throw new Error("useApi needs an <ApiContext.Provider>");
  return api;
}
