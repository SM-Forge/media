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
import { ChannelsPage } from "./channels.js";
import { VideosPage } from "./videos.js";

function Layout() {
  return (
    <>
      <header>
        <span className="brand">Media Studio</span>
        <nav aria-label="Main">
          <Link to="/channels" activeProps={{ "aria-current": "page" }}>
            Channels
          </Link>
          <Link
            to="/videos"
            search={{ channel: undefined }}
            activeProps={{ "aria-current": "page" }}
          >
            Videos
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
      <Link to="/channels">Back to the channels</Link>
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
  component: ChannelsPage,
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

const routeTree = rootRoute.addChildren([
  indexRoute,
  channelsRoute,
  videosRoute,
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
