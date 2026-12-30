import {
  TopicGroupBy,
  TopicTab,
  type TopicLibraryItem,
  type TopicLibraryPage,
  type TopicLibraryQuery,
} from "@media/schema";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { SOURCE_LABELS } from "./labels.js";
import { MakeVideo, startedText } from "./make-tonight.js";
import { QueryState } from "./status.js";
import { shortDay, TopicCard } from "./topic-card.js";
import { TopicFilters, TopicSearch } from "./topic-filters.js";
import {
  filterQuery,
  fromToday,
  GROUP_LABELS,
  HERE,
  keepView,
  NO_FILTERS,
  readView,
  SORT_LABELS,
  TAB_LABELS,
  type Filters,
  type Sort,
  type TabView,
} from "./topic-view.js";
import { EmptyState, Segmented, useUi } from "./ui.js";

const PAGE = 50;

function groupLabel(
  by: TopicGroupBy,
  group: TopicLibraryPage["groups"][number],
): string {
  const { key } = group;
  switch (by) {
    case "day":
      return shortDay(key);
    case "week":
      return `Week ${Number(key.slice(6))}, ${key.slice(0, 4)}`;
    case "month":
      return new Date(`${key}-15T12:00`).toLocaleDateString("en-GB", {
        month: "long",
        year: "numeric",
      });
    case "source":
      return SOURCE_LABELS[key as keyof typeof SOURCE_LABELS] ?? key;
    case "status":
      return TAB_LABELS[key as TopicTab] ?? key;
    case "selector":
      return key === "owner"
        ? "Me"
        : key === "autopilot"
          ? "Autopilot"
          : "Not selected";
    default:
      return group.label;
  }
}

/** The content scrolls, not the window (shell.tsx). */
const scroller = () => document.getElementById("content");

/** The five tabs of the topic library (FR-TP-2), of one channel or of all. */
export function TopicLibraryList({
  channel,
  tab: asked,
  compact,
  emptyNew,
}: {
  /** Undefined: all channels. */
  channel: string | undefined;
  tab: TopicTab | undefined;
  compact: boolean;
  /** What to say when the latest search left nothing under `New`. */
  emptyNew: ReactNode;
}) {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const [view, setView] = useState(readView);
  // Kept in a ref too: scrolling changes it without drawing again.
  const kept = useRef(view);
  const tab = asked ?? kept.current.tab;
  const here: TabView = view.tabs[tab];
  const [showFilters, setShowFilters] = useState(false);
  const keep = (change: (v: typeof view) => typeof view) => {
    kept.current = change(kept.current);
    keepView(kept.current);
    setView(kept.current);
  };
  const change = (part: Partial<TabView>) =>
    keep((v) => ({
      ...v,
      tabs: { ...v.tabs, [tab]: { ...v.tabs[tab], ...part } },
    }));
  useEffect(() => {
    kept.current = {
      ...kept.current,
      tab,
      channel: channel ?? "all",
    };
    keepView(kept.current);
  }, [tab, channel]);

  const [sort, order] = here.sort.split(".") as [
    TopicLibraryQuery["sort"],
    TopicLibraryQuery["order"],
  ];
  // A preset counts from today on the clock the topics' days are on: the
  // channel's posting one. Over all channels there is none, so this device's.
  const preset = fromToday(view.filters.date);
  const posting = useQuery({
    queryKey: ["posting"],
    queryFn: () => api.posting(),
    enabled: preset && channel !== undefined,
  });
  const zone = channel
    ? posting.data?.channels.find((c) => c.channelId === channel)?.timeZone
    : HERE;
  // Never ask with the wrong day while the channel's zone is on its way.
  const waiting = preset && !zone;
  const { query: filtered, problem } = filterQuery(view.filters, zone);
  const query: Partial<TopicLibraryQuery> = {
    ...filtered,
    ...(channel ? { channelId: channel } : {}),
    tab,
    group: here.group,
    sort,
    order,
    limit: PAGE,
  };
  const library = useInfiniteQuery({
    queryKey: ["topics", "library", query],
    queryFn: ({ pageParam }) =>
      api.topicLibrary({
        ...query,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    initialPageParam: "",
    getNextPageParam: (last) => last.next ?? undefined,
    enabled: !waiting,
  });
  const pages = library.data?.pages;
  const first = pages?.[0];
  // The counts stay in sight while another tab loads: they do not depend on it.
  const counts = useRef<TopicLibraryPage["counts"]>(undefined);
  if (first) counts.current = first.counts;

  const loaded = first !== undefined;
  const restored = useRef<TopicTab>(undefined);
  useEffect(() => {
    restored.current = undefined;
    const box = scroller();
    const onScroll = () => {
      if (restored.current !== tab) return;
      const v = kept.current;
      kept.current = {
        ...v,
        tabs: { ...v.tabs, [tab]: { ...v.tabs[tab], scroll: box!.scrollTop } },
      };
      keepView(kept.current);
    };
    box?.addEventListener("scroll", onScroll);
    return () => box?.removeEventListener("scroll", onScroll);
  }, [tab]);
  useEffect(() => {
    if (!loaded || restored.current === tab) return;
    // After the shell has put a new page at its top.
    const timer = setTimeout(() => {
      const box = scroller();
      if (box) box.scrollTop = kept.current.tabs[tab].scroll;
      restored.current = tab;
    });
    return () => clearTimeout(timer);
  }, [tab, loaded]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["topics"] });
  const restore = useMutation({
    mutationFn: (topicId: string) => api.restoreTopic(topicId),
    onSuccess: refresh,
  });
  const dismiss = useMutation({
    mutationFn: (topicId: string) => api.dismissTopic(topicId),
    onSuccess: (topic) => {
      toast({
        text: "Topic dismissed",
        detail: topic.title,
        action: { label: "Undo", run: () => restore.mutate(topic.id) },
      });
      return refresh();
    },
  });
  const [chosen, setChosen] = useState<TopicLibraryItem | null>(null);
  const make = async (topicId: string, startAt: string | undefined) => {
    const created = await api.videoFromTopic(topicId, startAt);
    const open = () =>
      navigate({ to: "/videos/$videoId", params: { videoId: created.id } });
    void queryClient.invalidateQueries({ queryKey: ["videos"] });
    if (!startAt) return open();
    // The owner may choose more of them for the night.
    toast({
      text: startedText(created),
      detail: created.title,
      action: { label: "Open it", run: () => void open() },
    });
    void refresh();
  };

  const items = pages?.flatMap((p) => p.items) ?? [];
  const list = (of: TopicLibraryItem[]) => (
    <ol className="topics">
      {of.map((t) => (
        <TopicCard
          key={t.id}
          topic={t}
          busy={dismiss.isPending || restore.isPending}
          compact={compact}
          showChannel={!channel}
          onVideo={() => setChosen(t)}
          onDismiss={() => dismiss.mutate(t.id)}
          onRestore={() => restore.mutate(t.id)}
        />
      ))}
    </ol>
  );
  const setFilters = (part: Partial<Filters>) =>
    keep((v) => ({ ...v, filters: { ...v.filters, ...part } }));
  const active = Object.keys(filtered).length;

  return (
    <div className="topic-library">
      <div className="topic-tabs">
        <Segmented
          label="Topics by state"
          value={tab}
          options={TopicTab.options.map((t) => [
            t,
            <span key={t}>
              {TAB_LABELS[t]} <small>{counts.current?.[t] ?? "…"}</small>
            </span>,
          ])}
          onChange={(to) =>
            void navigate({
              to: "/topics",
              search: { channel: channel ?? "all", tab: to },
            })
          }
        />
      </div>
      <div className="toolbar">
        <TopicSearch
          value={view.filters.q}
          onChange={(q) => setFilters({ q })}
        />
        <select
          className="input"
          name="group"
          aria-label="Group by"
          value={here.group}
          onChange={(e) =>
            change({ group: e.target.value as TopicGroupBy, closed: [] })
          }
        >
          {TopicGroupBy.options.map((g) => (
            <option key={g} value={g}>
              {g === "none" ? GROUP_LABELS[g] : `By ${GROUP_LABELS[g]}`}
            </option>
          ))}
        </select>
        <select
          className="input"
          name="sort"
          aria-label="Sort by"
          value={here.sort}
          onChange={(e) => change({ sort: e.target.value as Sort })}
        >
          {Object.entries(SORT_LABELS).map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn"
          aria-expanded={showFilters}
          aria-controls="topic-filters"
          onClick={() => setShowFilters(!showFilters)}
        >
          {active ? `Filters (${active})` : "Filters"}
        </button>
        {active > 0 && !showFilters && (
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => setFilters(NO_FILTERS)}
          >
            Clear filters
          </button>
        )}
      </div>
      {showFilters && (
        <TopicFilters
          filters={view.filters}
          problem={problem}
          zoneNote={
            !preset || !zone
              ? null
              : channel
                ? `Days are counted on the channel’s posting clock (${zone}).`
                : `“Today” is this device’s date (${zone}). Each topic’s day is on its own channel’s posting clock.`
          }
          onChange={setFilters}
        />
      )}
      <QueryState
        pending={library.isPending}
        shape="topics"
        error={(waiting && posting.error) || (first ? null : library.error)}
        retry={() => (waiting ? posting.refetch() : library.refetch())}
      />
      <Problems error={dismiss.error ?? restore.error} />
      {first && first.total === 0 && (
        <>
          {active === 0 && tab === "new" && emptyNew ? (
            emptyNew
          ) : (
            <EmptyState
              icon="radar"
              title={
                active
                  ? `No matches in ${TAB_LABELS[tab]}.`
                  : `Nothing in ${TAB_LABELS[tab]}.`
              }
            >
              {active
                ? "The counts above say where the matches are, or clear the filters."
                : "Topics appear here as they reach this state."}
            </EmptyState>
          )}
        </>
      )}
      {first && first.total > 0 && (
        <section className={compact ? "card topics-compact" : "card"}>
          {here.group === "none"
            ? list(items)
            : first.groups.map((group) => {
                const of = items.filter((t) => t.group === group.key);
                if (of.length === 0) return null;
                const open = !here.closed.includes(group.key);
                return (
                  <section key={group.key} className="topic-group">
                    <h2>
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() =>
                          change({
                            closed: open
                              ? [...here.closed, group.key]
                              : here.closed.filter((k) => k !== group.key),
                          })
                        }
                      >
                        {groupLabel(here.group, group)}{" "}
                        <small>{group.count}</small>
                      </button>
                    </h2>
                    {open && list(of)}
                  </section>
                );
              })}
          <div className="topic-more">
            <span className="muted" role="status">
              {items.length} of {first.total} shown
            </span>
            {library.isFetchNextPageError && (
              <span role="alert" className="error">
                Could not load more.
              </span>
            )}
            {library.hasNextPage && (
              <button
                type="button"
                className="btn"
                disabled={library.isFetchingNextPage}
                onClick={() => void library.fetchNextPage()}
              >
                {library.isFetchingNextPage ? "Loading…" : "Load more"}
              </button>
            )}
          </div>
        </section>
      )}
      {chosen && (
        <MakeVideo
          title={chosen.title}
          onMake={(startAt) => make(chosen.id, startAt)}
          onClose={() => setChosen(null)}
        />
      )}
    </div>
  );
}
