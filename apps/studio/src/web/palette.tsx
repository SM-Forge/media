import { fold, searchWords } from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useApi } from "./api.js";
import { useStop } from "./autopilot-stop.js";
import { useGlobalAuto } from "./global-auto.js";
import { Icon, type IconName } from "./icons.js";
import { PAGES } from "./pages.js";
import { usePhone } from "./phone.js";
import { useSearch, useSettled } from "./search.js";
import { setTheme, useTheme } from "./theme.js";
import { Modal } from "./ui.js";

interface Command {
  group: string;
  icon: IconName;
  text: string;
  /** Found by the Studio in the content: every word matched already. */
  found?: boolean;
  detail?: string;
  run: () => unknown;
}

/** Videos listed before anything is typed; typing searches them all. */
const RECENT_VIDEOS = 4;

/** Hits of one kind; the Videos page lists them all. */
const HITS = 6;

const matches = (c: Command, words: string[]) => {
  if (c.found) return true;
  const haystack = fold(`${c.text} ${c.detail ?? ""} ${c.group}`);
  return words.every((w) => haystack.includes(w));
};

/** `⌘K` (PRD FR-UI-1, FR-UI-6): the pages, the main actions, the channels, and the content. */
export function CommandPalette({
  onClose,
  onNewVideo,
  onShortcuts,
  onTour,
  sidebar,
  onSidebar,
}: {
  onClose: () => void;
  onNewVideo: () => void;
  onShortcuts: () => void;
  onTour: () => void;
  sidebar: boolean;
  onSidebar: () => void;
}) {
  const api = useApi();
  const navigate = useNavigate();
  const id = useId();
  const { choice, theme } = useTheme();
  const auto = useGlobalAuto();
  const stop = useStop();
  const phone = usePhone();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const channels = useQuery({
    queryKey: ["channels", "live"],
    queryFn: () => api.channels(),
  });
  const videos = useQuery({
    queryKey: ["videos", "all"],
    queryFn: () => api.videos(),
  });

  const content = useSearch(useSettled(query));
  const hits = query.trim() ? content.data : undefined;

  const other = theme === "dark" ? "light" : "dark";
  const words = searchWords(query);
  const names = new Map(channels.data?.map((c) => [c.id, c.name]));
  const commands: Command[] = [
    { group: "Actions", icon: "plus", text: "New video", run: onNewVideo },
    {
      group: "Actions",
      icon: "plus",
      text: "New channel",
      run: () => navigate({ to: "/channels/new" }),
    },
    ...(auto.on === undefined
      ? []
      : [
          {
            group: "Actions",
            icon: "bolt" as const,
            text: auto.on ? "Turn global auto off" : "Turn global auto on",
            run: () => auto.set(!auto.on),
          },
        ]),
    ...(stop.ready
      ? [
          {
            group: "Actions",
            icon: stop.stopped ? ("play" as const) : ("stop" as const),
            text: stop.stopped ? "Go on" : "Stop everything",
            detail: "Autopilot and posting, on every channel",
            run: () => stop.ask(!stop.stopped),
          },
        ]
      : []),
    {
      group: "Actions",
      icon: other === "light" ? "sun" : "moon",
      text: `Use the ${other} theme`,
      run: () => setTheme(other),
    },
    ...(choice === "system"
      ? []
      : [
          {
            group: "Actions",
            icon: "monitor" as const,
            text: phone ? "Use the phone's theme" : "Use the Mac's theme",
            run: () => setTheme("system"),
          },
        ]),
    // A phone has neither the menu nor the keys.
    ...(phone
      ? []
      : [
          {
            group: "Actions",
            icon: "panelLeft" as const,
            text: sidebar ? "Collapse the menu" : "Expand the menu",
            run: onSidebar,
          },
          {
            group: "Actions",
            icon: "keyboard" as const,
            text: "Keyboard shortcuts",
            run: onShortcuts,
          },
        ]),
    { group: "Actions", icon: "star", text: "Take the tour", run: onTour },
    ...PAGES.map((p) => ({
      group: "Go to",
      icon: p.icon,
      text: p.label,
      run: () => navigate({ to: p.to, search: {} }),
    })),
    {
      group: "Go to",
      icon: "sliders",
      text: "Storage",
      run: () => navigate({ to: "/settings/storage" }),
    },
    {
      group: "Go to",
      icon: "help",
      text: "Help",
      run: () => navigate({ to: "/help" }),
    },
    ...(channels.data ?? []).map((c) => ({
      group: "Channels",
      icon: "broadcast" as const,
      text: c.name,
      detail: c.slug,
      run: () =>
        navigate({ to: "/channels/$channelId", params: { channelId: c.id } }),
    })),
    ...(videos.data ?? [])
      .slice(0, words.length > 0 ? undefined : RECENT_VIDEOS)
      .map((v) => ({
        group: "Videos",
        icon: "film" as const,
        text: v.title,
        detail: names.get(v.channelId) ?? "",
        run: () =>
          navigate({ to: "/videos/$videoId", params: { videoId: v.id } }),
      })),
    ...(hits?.lines ?? [])
      // The first line of each video: the script shows the others.
      .filter((l, i, all) => all[i - 1]?.videoId !== l.videoId)
      .slice(0, HITS)
      .map((l) => ({
        group: "In scripts",
        icon: "type" as const,
        text: l.text,
        detail: l.videoTitle,
        found: true,
        run: () =>
          navigate({
            to: "/videos/$videoId",
            params: { videoId: l.videoId },
            search: { step: "script" },
          }),
      })),
    ...(hits?.topics ?? []).slice(0, HITS).map((t) => ({
      group: "In topics",
      icon: "radar" as const,
      text: t.title,
      detail: `${names.get(t.channelId) ?? ""}, score ${t.score}`,
      found: true,
      run: () => navigate({ to: "/topics", search: { channel: t.channelId } }),
    })),
    ...(hits && hits.videos.length + hits.lines.length > 0
      ? [
          {
            group: "Search",
            icon: "search" as const,
            text: `Every video with “${query.trim()}”`,
            found: true,
            run: () => navigate({ to: "/videos", search: { q: query.trim() } }),
          },
        ]
      : []),
  ];
  const found = commands.filter((c) => matches(c, words));
  const at = Math.min(picked, Math.max(0, found.length - 1));

  useEffect(() => {
    // Absent in jsdom, which has no layout.
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [at]);

  const run = (command: Command | undefined) => {
    if (!command) return;
    onClose();
    void command.run();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && found.length > 0) {
      e.preventDefault();
      setPicked((at + step + found.length) % found.length);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      run(found[at]);
    }
  };

  return (
    <Modal label="Search or run" className="command" light onClose={onClose}>
      <div className="command-in">
        <Icon name="search" size={18} />
        <input
          data-autofocus
          type="text"
          role="combobox"
          aria-label="Search or run"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={found[at] && `${id}-${at}`}
          autoComplete="off"
          placeholder="Type a command or search…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPicked(0);
          }}
          onKeyDown={onKeyDown}
        />
        {phone ? (
          <button
            type="button"
            className="btn ghost icon-only"
            aria-label="Close"
            onClick={onClose}
          >
            <Icon name="x" />
          </button>
        ) : (
          <kbd>Esc</kbd>
        )}
      </div>
      <div
        ref={list}
        id={`${id}-list`}
        className="command-list"
        role="listbox"
        aria-label="Results"
      >
        {found.map((c, i) => (
          <div key={`${c.group}-${i}`} role="presentation">
            {c.group !== found[i - 1]?.group && (
              <div className="command-group" role="presentation">
                {c.group}
              </div>
            )}
            <div
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === at}
              className="command-it"
              onMouseMove={() => setPicked(i)}
              onClick={() => run(c)}
            >
              <Icon name={c.icon} />
              <span>{c.text}</span>
              {c.detail && <small>{c.detail}</small>}
            </div>
          </div>
        ))}
      </div>
      {found.length === 0 && (
        <p className="command-none" role="status">
          Nothing found for “{query}”.
        </p>
      )}
      <div className="command-foot">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> choose
        </span>
        <span>
          <kbd>↵</kbd> open
        </span>
      </div>
    </Modal>
  );
}
