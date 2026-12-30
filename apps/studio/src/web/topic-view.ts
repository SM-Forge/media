import {
  TopicTab,
  type TopicGroupBy,
  type TopicLibraryQuery,
} from "@media/schema";

// What the Topics page asks the library for, and what it remembers of each tab
// for as long as the browser's tab lives.

export const TAB_LABELS: Record<TopicTab, string> = {
  new: "New",
  previous: "Previous",
  selected: "Selected",
  used: "Used",
  dismissed: "Dismissed",
};

export const GROUP_LABELS: Record<TopicGroupBy, string> = {
  day: "Day",
  week: "Week",
  month: "Month",
  channel: "Channel",
  source: "Source",
  status: "Status",
  selector: "Selector",
  none: "No grouping",
};

/** Every sort of the library, as `sort.order`. */
export const SORT_LABELS = {
  "day.desc": "Newest first",
  "day.asc": "Earliest first",
  "score.desc": "Highest score",
  "score.asc": "Lowest score",
  "title.asc": "Title A to Z",
  "title.desc": "Title Z to A",
  "found.desc": "Found last",
  "found.asc": "Found first",
  "updated.desc": "Changed last",
  "updated.asc": "Unchanged longest",
} as const;
export type Sort = keyof typeof SORT_LABELS;

export interface TabView {
  group: TopicGroupBy;
  sort: Sort;
  /** Keys of the collapsed groups. */
  closed: string[];
  scroll: number;
}

const DEFAULT_SORT: Record<TopicTab, Sort> = {
  new: "score.desc",
  previous: "day.desc",
  // Upcoming first.
  selected: "day.asc",
  used: "day.desc",
  dismissed: "day.desc",
};

export const DATE_LABELS = {
  "": "Any date",
  today: "Today",
  yesterday: "Yesterday",
  week: "Last 7 days",
  month: "Last 30 days",
  next: "Next 7 days",
  custom: "Custom range",
} as const;
export type DatePreset = keyof typeof DATE_LABELS;

/** As the fields hold them: an empty string is "any". They apply to all tabs. */
export const NO_FILTERS = {
  q: "",
  source: "",
  selector: "",
  eligibility: "",
  selectionStatus: "",
  videoStatus: "",
  minScore: "",
  maxScore: "",
  date: "" as DatePreset,
  from: "",
  to: "",
};
export type Filters = typeof NO_FILTERS;

export interface View {
  tab: TopicTab;
  channel: string | undefined;
  filters: Filters;
  tabs: Record<TopicTab, TabView>;
}

const KEY = "topics-view";

export function readView(): View {
  let kept: Partial<View> = {};
  try {
    kept = JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Partial<View>;
  } catch {
    // Unreadable: start afresh.
  }
  return {
    tab: TopicTab.safeParse(kept.tab).data ?? "new",
    channel: kept.channel,
    filters: { ...NO_FILTERS, ...kept.filters },
    tabs: Object.fromEntries(
      TopicTab.options.map((t) => [
        t,
        {
          group: "day",
          sort: DEFAULT_SORT[t],
          closed: [],
          scroll: 0,
          ...kept.tabs?.[t],
        },
      ]),
    ) as unknown as View["tabs"],
  };
}

export const keepView = (view: View) =>
  sessionStorage.setItem(KEY, JSON.stringify(view));

/** `2026-12-30`, `days` from `now`, on the browser's clock. */
function isoDay(now: Date, days: number): string {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

function dates(f: Filters, now: Date): { from?: string; to?: string } {
  const range = (a: number, b: number) => ({
    from: isoDay(now, a),
    to: isoDay(now, b),
  });
  switch (f.date) {
    case "":
      return {};
    case "today":
      return range(0, 0);
    case "yesterday":
      return range(-1, -1);
    case "week":
      return range(-6, 0);
    case "month":
      return range(-29, 0);
    case "next":
      return range(0, 6);
    case "custom":
      return {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
      };
  }
}

const score = (text: string) =>
  text === ""
    ? undefined
    : Math.min(100, Math.max(0, Math.round(Number(text))));

/** The filters as the library takes them; `problem` says why a range is left out. */
export function filterQuery(
  f: Filters,
  now = new Date(),
): { query: Partial<TopicLibraryQuery>; problem: string | null } {
  let minScore = score(f.minScore);
  let maxScore = score(f.maxScore);
  let { from, to } = dates(f, now);
  const problems: string[] = [];
  if (minScore !== undefined && maxScore !== undefined && minScore > maxScore) {
    problems.push("The lowest score is above the highest.");
    minScore = maxScore = undefined;
  }
  if (from && to && from > to) {
    problems.push("The first date is after the last.");
    from = to = undefined;
  }
  const query = Object.fromEntries(
    Object.entries({
      q: f.q.trim(),
      source: f.source,
      selector: f.selector,
      eligibility: f.eligibility,
      selectionStatus: f.selectionStatus,
      videoStatus: f.videoStatus,
      minScore,
      maxScore,
      from,
      to,
    }).filter(([, v]) => v !== undefined && v !== ""),
  ) as Partial<TopicLibraryQuery>;
  return { query, problem: problems.join(" ") || null };
}
