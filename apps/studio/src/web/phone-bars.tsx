import { PRODUCT_NAME } from "@media/schema";
import {
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { AutopilotEntry } from "./autopilot-topics.js";
import { StopIcon } from "./autopilot-stop.js";
import { Icon } from "./icons.js";
import { NotificationBell } from "./notifications.js";
import { BAR_PAGES, useDocumentTitle } from "./pages.js";
import { InboxCount } from "./studio-state.js";
import { usePageTitle } from "./ui.js";

// PRD FR-UI-12: the frame on a phone. A bar at the top, a bar at the bottom,
// and the page between them.

/** The pages the bottom bar opens: they have no way back, the others do. */
const TABS: readonly string[] = [...BAR_PAGES.map((p) => p.to), "/more"];

/** Pages of one kind share it: every video, every tab of every channel. */
const kindOf = (pathname: string) =>
  pathname.replace(/^(\/.+\/)[^/]+$/, "$1:id");
const above = (pathname: string) => pathname.replace(/\/[^/]+$/, "") || "/more";

/**
 * Back to where one came from: the last page of another kind, so not through
 * each step of a video. It goes back in the browser's history, which keeps the
 * filters and leaves nothing to walk through twice. A page opened by a link
 * (Telegram) has none: then the page above it.
 */
function useBack(): () => void {
  const { pathname, state } = useLocation();
  const { history } = useRouter();
  const navigate = useNavigate();
  const now = state.__TSR_index;
  const trail = useRef<(string | undefined)[]>([]);
  useEffect(() => {
    trail.current[now] = kindOf(pathname);
  }, [now, pathname]);
  return () => {
    const here = kindOf(pathname);
    const from = trail.current.findLastIndex(
      (kind, i) => i < now && kind !== undefined && kind !== here,
    );
    if (from >= 0) history.go(from - now);
    else void navigate({ to: above(pathname), replace: true });
  };
}

export function PhoneTop() {
  const { pathname } = useLocation();
  const title = usePageTitle();
  const back = useBack();
  useDocumentTitle(title);
  return (
    <header className="phone-top">
      {TABS.includes(pathname) ? (
        <>
          <span className="mark" aria-hidden="true">
            <svg viewBox="0 0 24 24">
              <path d="M8 5v14l11-7z" />
            </svg>
          </span>
          <b>{PRODUCT_NAME}</b>
        </>
      ) : (
        <>
          <button
            type="button"
            className="btn ghost icon-only"
            aria-label="Back"
            onClick={back}
          >
            <Icon name="chevronLeft" size={22} />
          </button>
          <b className="two-lines" title={title}>
            {title}
          </b>
        </>
      )}
      <StopIcon />
      <NotificationBell />
    </header>
  );
}

export function PhoneBar({ onNewVideo }: { onNewVideo: () => void }) {
  const { pathname } = useLocation();
  const more = !BAR_PAGES.some((p) => pathname.startsWith(p.to));
  const [inbox, autopilot, calendar] = BAR_PAGES.map((p) => (
    <Link
      key={p.to}
      to={p.to}
      search={{}}
      activeOptions={{ includeSearch: false }}
    >
      <span className="tab-icon">
        <Icon name={p.icon} size={22} />
        {p.to === "/inbox" && <InboxCount />}
        {p.to === "/autopilot" && <AutopilotEntry />}
      </span>
      {p.label}
    </Link>
  ));
  return (
    <nav className="phone-bar" aria-label="Main">
      {inbox}
      {autopilot}
      <button type="button" className="new" onClick={onNewVideo}>
        <span className="tab-icon">
          <Icon name="plus" size={22} />
        </span>
        New
      </button>
      {calendar}
      <Link to="/more" aria-current={more ? "true" : undefined}>
        <span className="tab-icon">
          <Icon name="menu" size={22} />
        </span>
        More
      </Link>
    </nav>
  );
}
