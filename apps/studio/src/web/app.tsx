import {
  LibraryItemKind,
  TopicTab,
  STEP_KINDS,
  type StepKind,
} from "@media/schema";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Link,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  type ErrorComponentProps,
  type RouterHistory,
} from "@tanstack/react-router";
import { useState } from "react";
import { ActivityPage } from "./activity.js";
import { ApiContext, ApiError, type StudioApi } from "./api.js";
import {
  AutopilotChannelPage,
  AutopilotSettingsPage,
} from "./autopilot-channel.js";
import { AutopilotGuardrailsPage } from "./autopilot-guardrails.js";
import { AutopilotWeekPage } from "./autopilot-week.js";
import { AutopilotPage } from "./autopilot.js";
import { AvatarPage, AvatarsPage } from "./avatars.js";
import { BlindTestPage, BlindTestsPage } from "./blind-test.js";
import { CalendarPage, calendarSearch } from "./calendar.js";
import { ChannelPage } from "./channel.js";
import { TAB_IDS, type Tab } from "./channel-draft.js";
import { NewChannelPage } from "./channel-wizard.js";
import { ChannelsPage } from "./channels.js";
import { HelpPage } from "./help.js";
import { InboxPage } from "./inbox.js";
import { LibraryPage } from "./library.js";
import { VideoPage } from "./review.js";
import { OneYesPage } from "./one-yes.js";
import { PostPage } from "./post-page.js";
import { MorePage } from "./phone-more.js";
import { SettingsPage } from "./settings.js";
import { StoragePage } from "./storage.js";
import { Layout } from "./shell.js";
import { TopicPage } from "./topic-page.js";
import { TopicsPage } from "./topics.js";
import { PageHead, UiProvider } from "./ui.js";
import { videoFilter } from "./video-filter.js";
import { VideosPage } from "./videos.js";
import { NewVoicePage, VoicePage, VoicesPage } from "./voices.js";

function NotFound() {
  return (
    <section>
      <PageHead title="Page not found">
        The address is wrong, or what it showed was deleted.
      </PageHead>
      <Link className="btn" to="/inbox">
        Back to the Inbox
      </Link>
    </section>
  );
}

/** A page that breaks keeps the menu, so the owner can go elsewhere. */
function PageError({ error, reset }: ErrorComponentProps) {
  return (
    <section>
      <PageHead title="This page stopped working">
        Nothing was changed. Try again, or open another page.
      </PageHead>
      <p role="alert" className="error">
        {error instanceof Error ? error.message : String(error)}
      </p>
      <button type="button" className="btn" onClick={reset}>
        Try again
      </button>
    </section>
  );
}

const rootRoute = createRootRoute({
  component: Layout,
  notFoundComponent: NotFound,
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/inbox" });
  },
});
const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/inbox",
  validateSearch: ({
    channel,
  }: Record<string, unknown>): { channel?: string | undefined } =>
    typeof channel === "string" && channel ? { channel } : {},
  component: InboxPage,
});
const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/activity",
  validateSearch: (
    search: Record<string, unknown>,
  ): { channel?: string | undefined; video?: string | undefined } => {
    const { channel, video } = search;
    return {
      ...(typeof channel === "string" && channel ? { channel } : {}),
      ...(typeof video === "string" && video ? { video } : {}),
    };
  },
  component: ActivityPage,
});
const channelsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channels",
  validateSearch: (search: Record<string, unknown>): { archived?: boolean } =>
    search.archived === true || search.archived === "true"
      ? { archived: true }
      : {},
  component: ChannelsPage,
});
const newChannelRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channels/new",
  component: NewChannelPage,
});
const channelRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/channels/$channelId",
  validateSearch: (search: Record<string, unknown>): { tab?: Tab } => {
    const tab = TAB_IDS.find((t) => t === search.tab);
    return tab ? { tab } : {};
  },
  component: ChannelPage,
});
const autopilotRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/autopilot",
  component: AutopilotPage,
});
const autopilotGuardrailsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/autopilot/guardrails",
  component: AutopilotGuardrailsPage,
});
/** Holds the draft, which its two pages share. */
const autopilotChannelRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/autopilot/$channelId",
  component: AutopilotChannelPage,
});
const autopilotSettingsRoute = createRoute({
  getParentRoute: () => autopilotChannelRoute,
  path: "/",
  component: AutopilotSettingsPage,
});
const autopilotWeekRoute = createRoute({
  getParentRoute: () => autopilotChannelRoute,
  path: "/week",
  component: AutopilotWeekPage,
});
const videosRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/videos",
  validateSearch: videoFilter,
  component: VideosPage,
});

const videoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/videos/$videoId",
  // Neither: where the video is now, and the page follows it.
  validateSearch: (
    search: Record<string, unknown>,
  ): { step?: StepKind; v?: number; view?: "statistics" } => {
    if (search.view === "statistics") return { view: "statistics" };
    const step = STEP_KINDS.find((kind) => kind === search.step);
    const v = Number(search.v);
    if (!step) return {};
    return Number.isInteger(v) && v > 0 ? { step, v } : { step };
  },
  component: VideoPage,
});
const oneYesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/videos/$videoId/yes",
  component: OneYesPage,
});
const calendarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/calendar",
  validateSearch: calendarSearch,
  component: CalendarPage,
});
const postRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/posts/$videoId/$platform",
  component: PostPage,
});
const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  validateSearch: (
    search: Record<string, unknown>,
  ): { channel?: string; kind?: LibraryItemKind } => {
    const kind = LibraryItemKind.safeParse(search.kind).data;
    return {
      ...(typeof search.channel === "string" && search.channel
        ? { channel: search.channel }
        : {}),
      ...(kind ? { kind } : {}),
    };
  },
  component: LibraryPage,
});

const topicsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/topics",
  // `channel`: one channel's id, or `all`.
  validateSearch: (
    search: Record<string, unknown>,
  ): { channel?: string; tab?: TopicTab } => {
    const tab = TopicTab.safeParse(search.tab).data;
    return {
      ...(typeof search.channel === "string" && search.channel
        ? { channel: search.channel }
        : {}),
      ...(tab ? { tab } : {}),
    };
  },
  component: TopicsPage,
});

const topicRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/topics/$channelId/$topicId",
  component: TopicPage,
});

const voicesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/voices",
  component: VoicesPage,
});
const newVoiceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/voices/new",
  // `channel`: start from the voice that channel has.
  validateSearch: (
    search: Record<string, unknown>,
  ): { from?: "clone"; channel?: string } => ({
    ...(search.from === "clone" ? { from: "clone" as const } : {}),
    ...(typeof search.channel === "string" && search.channel
      ? { channel: search.channel }
      : {}),
  }),
  component: NewVoicePage,
});
const voiceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/voices/$voiceId",
  component: VoicePage,
});
const blindTestsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/voices/blind-test",
  component: BlindTestsPage,
});
const blindTestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/voices/blind-test/$testId",
  component: BlindTestPage,
});

const avatarsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/avatars",
  component: AvatarsPage,
});
const avatarRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/avatars/$channelId",
  component: AvatarPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsPage,
});

const storageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings/storage",
  component: StoragePage,
});

const helpRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/help",
  component: HelpPage,
});

/** What a phone's bottom bar has no room for. */
const moreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/more",
  component: MorePage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  inboxRoute,
  activityRoute,
  channelsRoute,
  newChannelRoute,
  channelRoute,
  autopilotRoute,
  autopilotGuardrailsRoute,
  autopilotChannelRoute.addChildren([
    autopilotSettingsRoute,
    autopilotWeekRoute,
  ]),
  videosRoute,
  videoRoute,
  oneYesRoute,
  calendarRoute,
  postRoute,
  libraryRoute,
  topicsRoute,
  topicRoute,
  voicesRoute,
  newVoiceRoute,
  voiceRoute,
  blindTestsRoute,
  blindTestRoute,
  avatarsRoute,
  avatarRoute,
  settingsRoute,
  storageRoute,
  helpRoute,
  moreRoute,
]);

/** The browser uses its own history; tests pass a memory history. */
export function createStudioRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    history,
    defaultErrorComponent: PageError,
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createStudioRouter>;
  }
}

/** Three times, but not what the Studio refused or does not have, such as a deleted file. */
const retry = (failures: number, error: Error) =>
  failures < 3 && !(error instanceof ApiError && error.status < 500);

export function App({
  api,
  queryClient = new QueryClient({ defaultOptions: { queries: { retry } } }),
  history,
}: {
  api: StudioApi;
  queryClient?: QueryClient;
  history?: RouterHistory;
}) {
  const [router] = useState(() => createStudioRouter(history));
  return (
    <ApiContext.Provider value={api}>
      <QueryClientProvider client={queryClient}>
        <UiProvider>
          <RouterProvider router={router} />
        </UiProvider>
      </QueryClientProvider>
    </ApiContext.Provider>
  );
}
