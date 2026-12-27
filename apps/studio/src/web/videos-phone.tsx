import type { ChannelSummary } from "@media/schema";
import { useState, type ReactNode } from "react";
import { Icon } from "./icons.js";
import { Sheet } from "./sheet.js";
import {
  SHOWS,
  SORTS,
  type Show,
  type Sort,
  type VideoFilter,
} from "./video-filter.js";

/** One tap away; the others are in the sheet. */
const CHIPS: readonly Show[] = ["all", "needs_you", "done"];

type Change = { [K in keyof VideoFilter]?: VideoFilter[K] | undefined };

/**
 * The filters of the Videos page on a phone (PRD FR-UI-12): the search, the
 * three common ones, and all of them in a sheet. Each tap is in the address
 * at once, as on a computer.
 */
export function PhoneFilters({
  filter,
  count,
  channels,
  search,
  views,
  onChange,
}: {
  filter: VideoFilter;
  /** How many videos a filter would show. */
  count: (show: Show) => number;
  channels: readonly ChannelSummary[];
  search: ReactNode;
  /** The owner's saved views. */
  views: ReactNode;
  onChange: (change: Change) => void;
}) {
  const [open, setOpen] = useState(false);
  const { show = "all", sort = "newest", channel } = filter;
  // What the row of three does not show.
  const more = Number(channel !== undefined) + Number(sort !== "newest");
  const chip = (k: Show) => (
    <button
      key={k}
      type="button"
      className="view"
      aria-pressed={k === show}
      onClick={() => onChange({ show: k === "all" ? undefined : k })}
    >
      {SHOWS[k][0]} <small>{count(k)}</small>
    </button>
  );
  return (
    <>
      <div className="search-row">
        {search}
        <button
          type="button"
          className="btn icon-only"
          aria-label={more ? `Filters, ${more} set` : "Filters"}
          onClick={() => setOpen(true)}
        >
          <Icon name="sliders" size={18} />
          {more > 0 && <span className="count">{more}</span>}
        </button>
      </div>
      <div className="views" role="group" aria-label="Show">
        {[...CHIPS, ...(CHIPS.includes(show) ? [] : [show])].map(chip)}
      </div>
      {open && (
        <Sheet
          title="Filters"
          className="video-filters"
          onClose={() => setOpen(false)}
          actions={
            <>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  onChange({
                    show: undefined,
                    channel: undefined,
                    sort: undefined,
                    q: undefined,
                  })
                }
              >
                Clear
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => setOpen(false)}
              >
                Show {count(show)} {count(show) === 1 ? "video" : "videos"}
              </button>
            </>
          }
        >
          <div className="field">
            <span>Show</span>
            <div className="views" role="group" aria-label="Show">
              {(Object.keys(SHOWS) as Show[]).map(chip)}
            </div>
          </div>
          <label className="field">
            <span>Channel</span>
            <select
              name="channel"
              value={channel ?? ""}
              onChange={(e) =>
                onChange({ channel: e.target.value || undefined })
              }
            >
              <option value="">All channels</option>
              {channels.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Order</span>
            <select
              name="sort"
              value={sort}
              onChange={(e) =>
                onChange({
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
          </label>
          <div className="field">
            <span>Your views</span>
            {views}
          </div>
        </Sheet>
      )}
    </>
  );
}
