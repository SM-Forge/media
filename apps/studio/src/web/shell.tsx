import { PRODUCT_NAME } from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import {
  Link,
  Outlet,
  useLocation,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useApi } from "./api.js";
import { useGlobalAuto } from "./global-auto.js";
import { Icon } from "./icons.js";
import { workersState } from "./jobs.js";
import { ShortcutsSheet, useKeys } from "./keys.js";
import { REFRESH_MS, useStatus } from "./live.js";
import { NotificationBell } from "./notifications.js";
import { NewVideo } from "./new-video.js";
import {
  isFirstVisit,
  notFirstVisit,
  SampleBanner,
  SetupWidget,
  Tour,
  Welcome,
} from "./onboarding.js";
import { PAGES } from "./pages.js";
import { CommandPalette } from "./palette.js";
import { useRemembered } from "./player.js";
import { setTheme, useTheme } from "./theme.js";
import { Modal, usePageTitle } from "./ui.js";
import { useUpdateNotice } from "./update.js";

const ShellContext = createContext<{
  newVideo: (channelId?: string) => void;
  /** Shows the main screens, one by one (FR-UI-7). */
  tour: () => void;
  /** The dialog of the first visit. */
  welcome: () => void;
  /** The left panel: with its names, or collapsed to icons. */
  sidebar: boolean;
  toggleSidebar: () => void;
} | null>(null);

/** What any page can open: the New video dialog, the tour, the welcome, the left panel. */
export function useShell() {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error("useShell needs the <Layout>");
  return shell;
}

function GlobalAuto() {
  const { on, pending, set, settings } = useGlobalAuto();
  const state = settings.isError
    ? "Not available"
    : on
      ? "Every step passes its gate"
      : "Each step follows its own mode";
  return (
    <div
      className={on ? "auto-row on" : "auto-row"}
      title={`Global auto: ${state}`}
    >
      <Icon name="bolt" />
      <div>
        <b>Global auto</b>
        <small>{state}</small>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-label="Global auto"
        aria-checked={on ?? false}
        disabled={on === undefined || pending}
        onClick={() => set(!on)}
      />
    </div>
  );
}

const WORKER_STATES = {
  busy: "The worker is working",
  idle: "The worker is ready",
  offline: "The worker is not connected",
  none: "No worker yet",
} as const;

/** FR-UI-3: seen from every page, because without it every job waits. */
function WorkerState() {
  const state = workersState(useStatus().data);
  if (!state) return null;
  return (
    <Link to="/inbox" className="worker-state" title={WORKER_STATES[state]}>
      <span className={`dot dot-${state}`} />
      <span>{WORKER_STATES[state]}</span>
    </Link>
  );
}

/** The videos at a gate or failed and the STYLE.md to review, on the Inbox's entry. */
function InboxCount() {
  const api = useApi();
  const { data } = useQuery({
    queryKey: ["videos", "all"],
    queryFn: () => api.videos(),
    refetchInterval: REFRESH_MS,
  });
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
    refetchInterval: REFRESH_MS,
  });
  const videos =
    data?.filter(
      (v) =>
        v.status === "in_progress" &&
        (v.step?.status === "waiting_owner" || v.step?.status === "failed"),
    ).length ?? 0;
  const n =
    videos + (channels.data?.filter((c) => c.styleToReview).length ?? 0);
  return n > 0 ? (
    <span className="count" aria-label={`${n} need you`}>
      {n}
    </span>
  ) : null;
}

function Sidebar({
  collapsed,
  onSearch,
}: {
  collapsed: boolean;
  onSearch: () => void;
}) {
  const api = useApi();
  const { theme } = useTheme();
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  const other = theme === "dark" ? "light" : "dark";
  /** Its names are hidden then, so the pointer shows them. */
  const hint = (name: string) => (collapsed ? { title: name } : {});
  return (
    <div className="sidebar">
      <Link
        to="/inbox"
        className="workspace"
        aria-label={`${PRODUCT_NAME}, home`}
        title="Home"
      >
        <span className="mark" aria-hidden="true">
          <svg viewBox="0 0 24 24">
            <path d="M8 5v14l11-7z" />
          </svg>
        </span>
        <b>{PRODUCT_NAME}</b>
      </Link>
      <button
        type="button"
        className="search-trigger"
        onClick={onSearch}
        {...hint("Search or run a command (⌘K)")}
      >
        <Icon name="search" size={13} />
        <span>Search or run…</span>
        <kbd>⌘K</kbd>
      </button>
      <nav className="nav" aria-label="Main">
        {PAGES.map((p) => (
          <Link
            key={p.to}
            to={p.to}
            search={{}}
            // A channel has its own entry below, so its page lights up that one.
            activeOptions={{
              exact: p.to === "/channels",
              includeSearch: false,
            }}
            {...hint(p.label)}
          >
            <Icon name={p.icon} />
            <span>{p.label}</span>
            {p.to === "/inbox" && <InboxCount />}
          </Link>
        ))}
      </nav>
      <div className="nav-label">
        <span>Your channels</span>
        <Link
          to="/channels/new"
          className="btn ghost sm icon-only"
          aria-label="New channel"
          title="New channel"
        >
          <Icon name="plus" size={13} />
        </Link>
      </div>
      <nav className="nav nav-channels" aria-label="Your channels">
        {channels.data?.map((c) => (
          <Link
            key={c.id}
            to="/channels/$channelId"
            params={{ channelId: c.id }}
            {...hint(c.name)}
          >
            <span className="initial" aria-hidden="true">
              {c.name.slice(0, 1)}
            </span>
            <span>{c.name}</span>
            <span className="lang">{c.language}</span>
          </Link>
        ))}
        {channels.data?.length === 0 && (
          <p className="muted">Create one to start making videos.</p>
        )}
      </nav>
      <div className="sidebar-foot">
        <SetupWidget />
        <WorkerState />
        <GlobalAuto />
        <div className="foot-links">
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setTheme(other)}
            {...hint(`Use the ${other} theme`)}
          >
            <Icon name={theme === "dark" ? "sun" : "moon"} size={13} />
            <span>{theme === "dark" ? "Light theme" : "Dark theme"}</span>
          </button>
          <Link to="/help" className="btn ghost sm" {...hint("Help")}>
            <Icon name="help" size={13} />
            <span>Help</span>
          </Link>
        </div>
      </div>
    </div>
  );
}

/** The channel of the video on the page: it leads to that channel's videos. */
function VideoChannel({ videoId }: { videoId: string }) {
  const api = useApi();
  // The page asks for the video itself; this only reads its answer.
  const video = useQuery({
    queryKey: ["video", videoId],
    queryFn: () => api.video(videoId),
    enabled: false,
  }).data;
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const channel = channels.data?.find((c) => c.id === video?.channelId);
  return channel ? (
    <li>
      <Link to="/videos" search={{ channel: channel.id }}>
        {channel.name}
      </Link>
    </li>
  ) : null;
}

/** Where the page is, from the start page down; each part above it is a link. */
function Breadcrumbs({ title }: { title: string }) {
  const { pathname } = useLocation();
  const { videoId }: { videoId?: string } = useParams({ strict: false });
  const section = PAGES.find((p) => pathname.startsWith(`${p.to}/`));
  useEffect(() => {
    // An avatar has its channel's name: the section tells their tabs apart.
    document.title = [title, section?.label, PRODUCT_NAME]
      .filter(Boolean)
      .join(" · ");
  }, [title, section]);
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <ol>
        <li>
          <Link to="/inbox" aria-label="Home" title="Home">
            <Icon name="home" size={13} />
          </Link>
        </li>
        {section && (
          <li>
            <Link
              to={section.to}
              search={{}}
              activeOptions={{ exact: true, includeSearch: false }}
            >
              {section.label}
            </Link>
          </li>
        )}
        {videoId && <VideoChannel videoId={videoId} />}
        {pathname.startsWith("/voices/blind-test/") && (
          <li>
            <Link to="/voices/blind-test" activeOptions={{ exact: true }}>
              Blind test
            </Link>
          </li>
        )}
        <li>
          <span aria-current="page">{title}</span>
        </li>
      </ol>
    </nav>
  );
}

function TopBar({ onNewVideo }: { onNewVideo: () => void }) {
  const { sidebar, toggleSidebar } = useShell();
  const title = usePageTitle();
  return (
    <div className="topbar">
      <button
        type="button"
        className="btn ghost sm icon-only"
        aria-label="Menu"
        aria-pressed={sidebar}
        title={`${sidebar ? "Collapse" : "Expand"} the menu ([)`}
        onClick={toggleSidebar}
      >
        <Icon name="panelLeft" />
      </button>
      <Breadcrumbs title={title} />
      <div className="actions">
        <NotificationBell />
        <button type="button" className="btn sm" onClick={onNewVideo}>
          <Icon name="plus" size={13} />
          New video
        </button>
      </div>
    </div>
  );
}

export function Layout() {
  useUpdateNotice();
  const [palette, setPalette] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
  /** The channel the New video dialog starts with; null while it is closed. */
  const [video, setVideo] = useState<{ channelId?: string } | null>(null);
  const [welcome, setWelcome] = useState(isFirstVisit);
  const [tour, setTour] = useState(false);
  const [sidebar, toggleSidebar] = useRemembered("sidebar", true);
  /** The tour shows the menu, so it is wide while the tour lasts. */
  const [touring, setTouring] = useState(false);
  const collapsed = !sidebar && !touring;
  const { pathname } = useLocation();
  const here: { channelId?: string } = useParams({ strict: false });
  const { channel }: { channel?: string } = useSearch({ strict: false });
  const content = useRef<HTMLElement>(null);
  const shell = useMemo(
    () => ({
      newVideo: (channelId?: string) =>
        setVideo(channelId ? { channelId } : {}),
      tour: () => {
        // On the page first: the tour measures where the menu's entries are.
        flushSync(() => setTouring(true));
        setTour(true);
      },
      welcome: () => setWelcome(true),
      sidebar,
      toggleSidebar,
    }),
    [sidebar, toggleSidebar],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      // Never over a dialog that waits for an answer.
      if (!document.querySelector('[aria-modal="true"]')) setPalette(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // The content scrolls, not the window: a new page starts at its top.
  useEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [pathname]);

  const newVideoHere = () => shell.newVideo(channel ?? here.channelId);
  useKeys({
    n: newVideoHere,
    "?": () => setShortcuts(true),
    "[": toggleSidebar,
  });
  return (
    <ShellContext.Provider value={shell}>
      <a className="skip-link" href="#content">
        Skip to the page
      </a>
      <div
        className={`app${collapsed ? " side-collapsed" : ""}${touring ? " touring" : ""}`}
      >
        <Sidebar collapsed={collapsed} onSearch={() => setPalette(true)} />
        <div className="main">
          <TopBar onNewVideo={newVideoHere} />
          <main id="content" ref={content} tabIndex={-1}>
            <div className="page">
              <SampleBanner />
              <Outlet />
            </div>
          </main>
        </div>
      </div>
      {palette && (
        <CommandPalette
          onClose={() => setPalette(false)}
          onNewVideo={newVideoHere}
          onShortcuts={() => setShortcuts(true)}
          onTour={shell.tour}
          sidebar={sidebar}
          onSidebar={toggleSidebar}
        />
      )}
      {shortcuts && <ShortcutsSheet onClose={() => setShortcuts(false)} />}
      {welcome && (
        <Welcome
          onClose={() => {
            notFirstVisit();
            setWelcome(false);
          }}
          onTour={shell.tour}
        />
      )}
      {tour && (
        <Tour
          onClose={() => {
            setTour(false);
            setTouring(false);
          }}
        />
      )}
      {video && (
        <Modal labelledBy="new-video" onClose={() => setVideo(null)}>
          <NewVideo {...video} onClose={() => setVideo(null)} />
        </Modal>
      )}
    </ShellContext.Provider>
  );
}
