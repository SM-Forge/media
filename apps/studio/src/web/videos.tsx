import {
  VIDEO_LIST_LIMIT,
  waitsForItsHour,
  type ChannelSummary,
  type VideoSummary,
} from "@media/schema";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useApi } from "./api.js";
import { DeleteVideo } from "./delete-video.js";
import { Icon } from "./icons.js";
import { moment, REFRESH_MS } from "./live.js";
import { ChangeStart } from "./make-tonight.js";
import { usePhone } from "./phone.js";
import { useRemembered } from "./player.js";
import { TYPING_MS, useSearch } from "./search.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { EmptyState, Modal, PageHead, Segmented, useUi } from "./ui.js";
import {
  keepViews,
  sameFilter,
  savedViews,
  SHOWS,
  SORTS,
  type SavedView,
  type Show,
  type Sort,
  videoFilter,
  type VideoFilter,
} from "./video-filter.js";
import {
  ChannelTag,
  Poster,
  topicLabel,
  Track,
  videoLength,
  videoState,
} from "./video-parts.js";
import { PhoneFilters } from "./videos-phone.js";

const route = getRouteApi("/videos");

/** Fills whole rows of the grid at every width. */
const PAGE_SIZE = 12;

/** The views every studio has, before the owner's own. */
const VIEWS: readonly SavedView[] = [
  { name: "All videos", filter: {} },
  { name: "Needs you", filter: { show: "needs_you" } },
];

type Channels = ReadonlyMap<string, ChannelSummary>;
interface ListProps {
  videos: readonly VideoSummary[];
  canDelete?: boolean;
  channels: Channels;
  /** The script line that matched the search, per video. */
  lines?: ReadonlyMap<string, string>;
}

function VideoLink({ video }: { video: VideoSummary }) {
  return (
    <Link
      className="cover-link two-lines"
      to="/videos/$videoId"
      params={{ videoId: video.id }}
      title={video.title}
    >
      {video.title}
    </Link>
  );
}

function VideoTable({ videos, channels, lines }: ListProps) {
  return (
    <div className="table-room">
      <table className="videos">
        <thead>
          <tr>
            <th scope="col">Video</th>
            <th scope="col" className="v-channel">
              Channel
            </th>
            <th scope="col" className="v-steps">
              Steps
            </th>
            <th scope="col" className="v-status">
              Status
            </th>
            <th scope="col" className="v-length">
              Length
            </th>
            <th scope="col" className="v-created">
              Created
            </th>
            <th scope="col" className="v-bin">
              <span className="sr-only">Delete</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {videos.map((v) => {
            const channel = channels.get(v.channelId);
            const state = videoState(v);
            const line = lines?.get(v.id);
            return (
              <tr key={v.id}>
                <td>
                  <div className="vtitle">
                    <Poster video={v} palette={channel?.palette} />
                    <div>
                      <VideoLink video={v} />
                      <small
                        className="two-lines"
                        title={line ?? topicLabel(v.topic)}
                      >
                        {line ? `“${line}”` : topicLabel(v.topic)}
                      </small>
                      {/* Where its column has no room. */}
                      <ChannelTag channel={channel} />
                    </div>
                  </div>
                </td>
                <td className="v-channel">
                  <ChannelTag channel={channel} />
                </td>
                <td className="v-steps">
                  <Track video={v} />
                </td>
                <td className="v-status">
                  <span className={`status status-${state.tone}`}>
                    {state.text}
                  </span>
                  {waitsForItsHour(v) && <ChangeStart video={v} />}
                </td>
                <td className="v-length mono muted">
                  {v.durationMs !== null && videoLength(v.durationMs)}
                </td>
                <td className="v-created muted">
                  <time dateTime={v.createdAt}>{moment(v.createdAt)}</time>
                </td>
                <td className="v-bin">
                  {!channel?.sample && <DeleteVideo video={v} />}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function VideoGrid({ videos, channels, lines, canDelete }: ListProps) {
  return (
    <ul className="grid-v">
      {videos.map((v) => {
        const channel = channels.get(v.channelId);
        const state = videoState(v);
        const line = lines?.get(v.id);
        return (
          <li key={v.id} className="vcard">
            <Poster video={v} palette={channel?.palette} large />
            <VideoLink video={v} />
            {line && <small>“{line}”</small>}
            <span>
              <span className={`status status-${state.tone}`}>
                {state.text}
              </span>
              {waitsForItsHour(v) && <ChangeStart video={v} />}
            </span>
            <div className="vcard-foot">
              <ChannelTag channel={channel} />
              <Track video={v} />
              {canDelete && !channel?.sample && <DeleteVideo video={v} />}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function SaveView({
  suggestion,
  onSave,
  onClose,
}: {
  suggestion: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(suggestion);
  return (
    <Modal labelledBy={id} className="confirm" light onClose={onClose}>
      <form
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (name.trim()) onSave(name.trim());
        }}
      >
        <div className="modal-body">
          <h2 id={id}>Save this view</h2>
          <p className="muted">
            It keeps the filter, the channel, the order and the search, in this
            browser.
          </p>
          <label className="field">
            <span>Name</span>
            <input
              name="viewName"
              data-autofocus
              maxLength={60}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={name.trim() === ""}
          >
            Save the view
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Views({
  filter,
  suggestion,
  own = false,
  onPick,
}: {
  filter: VideoFilter;
  suggestion: string;
  /** Only the owner's own: the page has the others already. */
  own?: boolean;
  onPick: (filter: VideoFilter) => void;
}) {
  const { toast } = useUi();
  const [mine, setMine] = useState(savedViews);
  const [naming, setNaming] = useState(false);
  const keep = (views: SavedView[]) => {
    keepViews(views);
    setMine(views);
  };
  const known = [...VIEWS, ...mine].some((v) => sameFilter(v.filter, filter));
  return (
    <div className="views" role="group" aria-label="Views">
      {(own ? [] : VIEWS).map((v) => (
        <button
          key={v.name}
          type="button"
          className="view"
          aria-pressed={sameFilter(v.filter, filter)}
          onClick={() => onPick(v.filter)}
        >
          {v.name}
        </button>
      ))}
      {mine.map((v, i) => (
        <span key={`${i}-${v.name}`} className="view-mine">
          <button
            type="button"
            className="view"
            aria-pressed={sameFilter(v.filter, filter)}
            onClick={() => onPick(v.filter)}
          >
            {v.name}
          </button>
          <button
            type="button"
            className="btn ghost sm icon-only"
            aria-label={`Remove the view ${v.name}`}
            title="Remove this view"
            onClick={() => {
              keep(mine.filter((_, at) => at !== i));
              toast({
                text: "The view is removed",
                detail: v.name,
                action: { label: "Undo", run: () => keep(mine) },
              });
            }}
          >
            <Icon name="x" size={11} />
          </button>
        </span>
      ))}
      {!known && (
        <button
          type="button"
          className="view view-add"
          onClick={() => setNaming(true)}
        >
          <Icon name="plus" size={12} />
          Save this view
        </button>
      )}
      {naming && (
        <SaveView
          suggestion={suggestion}
          onClose={() => setNaming(false)}
          onSave={(name) => {
            keep([...mine, { name, filter }]);
            setNaming(false);
          }}
        />
      )}
    </div>
  );
}

function Pager({
  page,
  pages,
  total,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const first = page * PAGE_SIZE + 1;
  return (
    <nav className="pager" aria-label="Pages">
      <span className="muted">
        {first}–{Math.min(total, first + PAGE_SIZE - 1)} of {total}
      </span>
      <button
        type="button"
        className="btn sm icon-only"
        aria-label="Previous page"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        <Icon name="chevronLeft" size={13} />
      </button>
      <span className="mono muted">
        {page + 1} / {pages}
      </span>
      <button
        type="button"
        className="btn sm icon-only"
        aria-label="Next page"
        disabled={page >= pages - 1}
        onClick={() => onPage(page + 1)}
      >
        <Icon name="chevron" size={13} />
      </button>
    </nav>
  );
}

/** The address follows the typing once it stops, and the box follows the address. */
function SearchBox({
  q,
  onSearch,
}: {
  q: string;
  onSearch: (q: string) => void;
}) {
  const [text, setText] = useState(q);
  const [seen, setSeen] = useState(q);
  const [asked, setAsked] = useState(q);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (q !== seen) {
    setSeen(q);
    if (q !== asked) {
      // Changed elsewhere: Back, the menu, or a view.
      setAsked(q);
      setText(q);
    }
  }
  const type = (value: string) => {
    setText(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setAsked(value.trim());
      onSearch(value.trim());
    }, TYPING_MS);
  };
  return (
    <label className="search-box">
      <Icon name="search" size={13} />
      <input
        type="search"
        name="q"
        aria-label="Search titles, topics and scripts"
        placeholder="Titles, topics, scripts"
        value={text}
        onChange={(e) => type(e.target.value)}
      />
    </label>
  );
}

/** Every video, where it is, and the ways to find one (PRD FR-UI-1, FR-UI-6). */
export function VideosPage() {
  const api = useApi();
  const { newVideo } = useShell();
  const filter = route.useSearch();
  const { channel, show = "all", sort = "newest", q = "" } = filter;
  const navigate = useNavigate();
  const phone = usePhone();
  const [grid, toggleGrid] = useRemembered("videos-grid", false);
  // Archived channels too: their videos still need a channel name.
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const videos = useQuery({
    queryKey: ["videos", channel ?? "all"],
    queryFn: () => api.videos(channel),
    refetchInterval: REFRESH_MS,
    // The page stays in place while another channel loads.
    placeholderData: keepPreviousData,
  });
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const search = useSearch(q);

  const set = (
    change: { [K in keyof VideoFilter]?: VideoFilter[K] | undefined },
    replace = false,
  ) =>
    void navigate({
      to: "/videos",
      search: (was) => videoFilter({ ...was, ...change }),
      replace,
    });
  /** The page of the list, back to the first when the list is another one. */
  const list = JSON.stringify(filter);
  const [at, setAt] = useState({ list, page: 0 });

  const byId: Channels = new Map(channels.data?.map((c) => [c.id, c]));
  const lines = new Map<string, string>();
  for (const l of search.data?.lines ?? [])
    if (!lines.has(l.videoId)) lines.set(l.videoId, l.text);
  const titled = new Set(search.data?.videos.map((v) => v.videoId));
  const found = (videos.data ?? []).filter(
    (v) =>
      (!channel || v.channelId === channel) &&
      (!search.on || titled.has(v.id) || lines.has(v.id)),
  );
  const rows = found.filter(SHOWS[show][1]).sort(SORTS[sort][1]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const page = at.list === list ? Math.min(at.page, pages - 1) : 0;
  const shown = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const ready = videos.data && !(search.on && !search.data && search.pending);
  const suggestion = [
    channel && byId.get(channel)?.name,
    SHOWS[show][0],
    sort !== "newest" && SORTS[sort][0],
    q && `“${q}”`,
  ]
    .filter(Boolean)
    .join(" · ");
  const days = settings.data?.ttlDays;
  // A table does not fit a phone.
  const covers = grid || phone;
  const View = covers ? VideoGrid : VideoTable;
  const searchBox = (
    <SearchBox q={q} onSearch={(text) => set({ q: text || undefined }, true)} />
  );
  const viewsOf = (own: boolean) => (
    <Views
      own={own}
      filter={filter}
      suggestion={suggestion}
      onPick={(view) => void navigate({ to: "/videos", search: view })}
    />
  );

  return (
    <section>
      <PageHead title="Videos">
        {!phone && (
          <>
            Each video goes from its topic to a pack you can publish; open one
            to see its step and decide.
            {days &&
              ` Voice takes are deleted after ${days["14d"]} days, finals and packs after ${days["60d"]}.`}
          </>
        )}
      </PageHead>
      <QueryState
        pending={videos.isPending}
        shape="videos"
        error={videos.error ?? channels.error ?? search.error}
        retry={() => {
          void videos.refetch();
          void channels.refetch();
          if (search.on) void search.refetch();
        }}
      />
      {videos.data?.length === 0 && !channel ? (
        <EmptyState
          icon="film"
          title="No videos yet."
          action={
            <button
              type="button"
              className="btn primary"
              onClick={() => newVideo()}
            >
              Make the first one
            </button>
          }
        >
          Give a topic, a page or an app: the studio researches it, writes the
          script and builds the video, and asks you at each step.
        </EmptyState>
      ) : (
        videos.data && (
          <>
            {phone ? (
              <PhoneFilters
                filter={filter}
                count={(k) => found.filter(SHOWS[k][1]).length}
                channels={channels.data ?? []}
                search={searchBox}
                views={viewsOf(true)}
                onChange={set}
              />
            ) : (
              <>
                {viewsOf(false)}
                <div className="toolbar">
                  <Segmented<Show>
                    label="Show"
                    value={show}
                    options={(Object.keys(SHOWS) as Show[]).map((k) => [
                      k,
                      <>
                        {SHOWS[k][0]}{" "}
                        <small>{found.filter(SHOWS[k][1]).length}</small>
                      </>,
                    ])}
                    onChange={(k) => set({ show: k === "all" ? undefined : k })}
                  />
                  {searchBox}
                  <div className="actions">
                    <select
                      className="input"
                      name="channel"
                      aria-label="Channel"
                      value={channel ?? ""}
                      onChange={(e) =>
                        set({ channel: e.target.value || undefined })
                      }
                    >
                      <option value="">All channels</option>
                      {channels.data?.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="input"
                      name="sort"
                      aria-label="Order"
                      value={sort}
                      onChange={(e) =>
                        set({
                          sort:
                            e.target.value === "newest"
                              ? undefined
                              : (e.target.value as Sort),
                        })
                      }
                    >
                      {Object.entries(SORTS).map(([k, [label]]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                    <Segmented
                      label="Layout"
                      value={grid ? "grid" : "list"}
                      options={[
                        [
                          "list",
                          <LayoutIcon key="l" name="list" label="List" />,
                        ],
                        [
                          "grid",
                          <LayoutIcon key="g" name="grid" label="Grid" />,
                        ],
                      ]}
                      onChange={(to) => {
                        if ((to === "grid") !== grid) toggleGrid();
                      }}
                    />
                  </div>
                </div>
              </>
            )}
            {!ready ? (
              <QueryState
                shape={covers ? "videoGrid" : "videoRows"}
                pending
                error={null}
              />
            ) : rows.length === 0 ? (
              <EmptyState
                icon="search"
                title="No videos match."
                action={
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void navigate({ to: "/videos", search: {} })}
                  >
                    Show all videos
                  </button>
                }
              >
                {q
                  ? `Nothing with “${q}” in a title, a topic or a script here.`
                  : "Try another filter or channel."}
              </EmptyState>
            ) : (
              <>
                <View canDelete videos={shown} channels={byId} lines={lines} />
                <Pager
                  page={page}
                  pages={pages}
                  total={rows.length}
                  onPage={(p) => setAt({ list, page: p })}
                />
              </>
            )}
            {videos.data.length === VIDEO_LIST_LIMIT && (
              <p className="muted">
                These are the newest {VIDEO_LIST_LIMIT} videos. Pick a channel
                to see its older ones.
              </p>
            )}
          </>
        )
      )}
    </section>
  );
}

function LayoutIcon({ name, label }: { name: "list" | "grid"; label: string }) {
  return (
    <>
      <Icon name={name} size={13} />
      <span className="sr-only">{label}</span>
    </>
  );
}
