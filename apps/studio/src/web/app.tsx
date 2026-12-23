import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  type RouterHistory,
} from "@tanstack/react-router";
import { ApiContext, type StudioApi } from "./api.js";
import { ChannelPage, NewChannelPage } from "./channel.js";
import { ChannelsPage } from "./channels.js";
import { LibraryPage } from "./library.js";
import { SettingsPage } from "./settings.js";
import { TopicsPage } from "./topics.js";
import { VideoPage } from "./video.js";
import { VideosPage } from "./videos.js";

function Layout() {
  return (
    <>
      <header>
        <span className="brand">Media Studio</span>
        <nav aria-label="Main">
          <Link
            to="/channels"
            search={{}}
            activeOptions={{ exact: true }}
            activeProps={{ "aria-current": "page" }}
          >
            Channels
          </Link>
          <Link
            to="/videos"
            search={{ channel: undefined }}
            activeProps={{ "aria-current": "page" }}
          >
            Videos
          </Link>
          <Link
            to="/topics"
            search={{ channel: undefined }}
            activeProps={{ "aria-current": "page" }}
          >
            Topics
          </Link>
          <Link
            to="/library"
            search={{}}
            activeProps={{ "aria-current": "page" }}
          >
            Library
          </Link>
          <Link to="/settings" activeProps={{ "aria-current": "page" }}>
            Settings
          </Link>
        </nav>
      </header>
      <main>
        <Outlet />
      </main>
    </>
  );
}

function NotFound() {
  return (
    <section>
      <h1>Page not found</h1>
      <Link to="/channels" search={{}}>
        Back to the channels
      </Link>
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
    throw redirect({ to: "/channels" });
  },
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
  component: ChannelPage,
});
const videosRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/videos",
  validateSearch: (search: Record<string, unknown>): { channel?: string } =>
    typeof search.channel === "string" && search.channel
      ? { channel: search.channel }
      : {},
  component: VideosPage,
});

const videoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/videos/$videoId",
  component: VideoPage,
});
const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  validateSearch: (search: Record<string, unknown>): { channel?: string } =>
    typeof search.channel === "string" && search.channel
      ? { channel: search.channel }
      : {},
  component: LibraryPage,
});

const topicsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/topics",
  validateSearch: (search: Record<string, unknown>): { channel?: string } =>
    typeof search.channel === "string" && search.channel
      ? { channel: search.channel }
      : {},
  component: TopicsPage,
});

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/settings",
  component: SettingsPage,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  channelsRoute,
  newChannelRoute,
  channelRoute,
  videosRoute,
  videoRoute,
  libraryRoute,
  topicsRoute,
  settingsRoute,
]);

/** The browser uses its own history; tests pass a memory history. */
export function createStudioRouter(history?: RouterHistory) {
  return createRouter({ routeTree, history });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createStudioRouter>;
  }
}

export function App({
  api,
  queryClient = new QueryClient(),
  history,
}: {
  api: StudioApi;
  queryClient?: QueryClient;
  history?: RouterHistory;
}) {
  return (
    <ApiContext.Provider value={api}>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={createStudioRouter(history)} />
      </QueryClientProvider>
    </ApiContext.Provider>
  );
}
