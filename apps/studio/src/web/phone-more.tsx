import { Link, Navigate } from "@tanstack/react-router";
import { Icon, type IconName } from "./icons.js";
import { SetupWidget } from "./onboarding.js";
import { MORE_PAGES } from "./pages.js";
import { usePhone } from "./phone.js";
import { useShell } from "./shell.js";
import { PostingRow } from "./posting.js";
import { GlobalAuto, WorkerState } from "./studio-state.js";
import { setTheme, useTheme, type ThemeChoice } from "./theme.js";
import { PageHead, Segmented } from "./ui.js";

const THEMES: readonly (readonly [ThemeChoice, string])[] = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["system", "As the phone"],
];

function Entry({
  icon,
  title,
  note,
}: {
  icon: IconName;
  title: string;
  note: string;
}) {
  return (
    <>
      <Icon name={icon} size={20} />
      <span className="row-text">
        <b>{title}</b>
        <small>{note}</small>
      </span>
      <Icon name="chevron" size={16} />
    </>
  );
}

/** What the bottom bar has no room for (PRD FR-UI-12). A computer has the menu instead. */
export function MorePage() {
  const phone = usePhone();
  const { choice } = useTheme();
  const { search } = useShell();
  if (!phone) return <Navigate to="/inbox" replace />;
  return (
    <section className="more">
      <PageHead title="More" />
      <ul className="rows boxed">
        <li>
          <button type="button" className="row more-search" onClick={search}>
            <Entry
              icon="search"
              title="Search"
              note="Videos, scripts, topics and actions"
            />
          </button>
        </li>
        {MORE_PAGES.map((p) => (
          <li key={p.to}>
            <Link to={p.to} className="row">
              <Entry icon={p.icon} title={p.label} note={p.note} />
            </Link>
          </li>
        ))}
      </ul>
      <PostingRow />
      <GlobalAuto />
      <div className="more-theme">
        <b>Theme</b>
        <Segmented
          label="Theme"
          value={choice}
          options={THEMES}
          onChange={setTheme}
        />
      </div>
      <ul className="rows boxed">
        <li>
          <Link to="/help" className="row">
            <Entry
              icon="help"
              title="Help"
              note="How a video is made, and what the words mean"
            />
          </Link>
        </li>
      </ul>
      {/* Below: it comes a moment later, and would push the rows down. */}
      <SetupWidget />
      <WorkerState />
    </section>
  );
}
