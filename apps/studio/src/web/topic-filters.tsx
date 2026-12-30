import { useEffect, useState } from "react";
import { SOURCE_LABELS } from "./labels.js";
import { DATE_LABELS, NO_FILTERS, type Filters } from "./topic-view.js";

/** The search box: it asks once the typing pauses. */
export function TopicSearch({
  value,
  onChange,
}: {
  value: string;
  onChange: (q: string) => void;
}) {
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  useEffect(() => {
    if (typed === value) return;
    const timer = setTimeout(() => onChange(typed), 250);
    return () => clearTimeout(timer);
  }, [typed, value, onChange]);
  return (
    <input
      type="search"
      className="input"
      name="topicSearch"
      aria-label="Search topics"
      placeholder="Search titles, angles and sources"
      maxLength={100}
      value={typed}
      onChange={(e) => setTyped(e.target.value)}
    />
  );
}

export function TopicFilters({
  filters,
  problem,
  zoneNote,
  onChange,
}: {
  filters: Filters;
  problem: string | null;
  /** Whose today a date preset counts from. */
  zoneNote: string | null;
  onChange: (change: Partial<Filters>) => void;
}) {
  const select = (
    name: keyof Filters,
    label: string,
    options: readonly (readonly [string, string])[],
  ) => (
    <label>
      <span>{label}</span>
      <select
        className="input"
        name={name}
        value={filters[name]}
        onChange={(e) => onChange({ [name]: e.target.value })}
      >
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  const input = (
    name: "minScore" | "maxScore" | "from" | "to",
    label: string,
    type: "number" | "date",
  ) => (
    <label>
      <span>{label}</span>
      <input
        className="input"
        name={name}
        type={type}
        {...(type === "number" ? { min: 0, max: 100 } : {})}
        value={filters[name]}
        onChange={(e) => onChange({ [name]: e.target.value })}
      />
    </label>
  );
  return (
    <div
      className="topic-filters"
      id="topic-filters"
      role="group"
      aria-label="Filters"
    >
      {select("date", "Date", Object.entries(DATE_LABELS))}
      {filters.date === "custom" && (
        <>
          {input("from", "From", "date")}
          {input("to", "To", "date")}
        </>
      )}
      {input("minScore", "Lowest score", "number")}
      {input("maxScore", "Highest score", "number")}
      {select("source", "Source", [
        ["", "All sources"],
        ...Object.entries(SOURCE_LABELS),
      ])}
      {select("selector", "Selected by", [
        ["", "Anyone"],
        ["owner", "Me"],
        ["autopilot", "Autopilot"],
      ])}
      {select("eligibility", "Eligibility", [
        ["", "Any"],
        ["eligible", "Eligible"],
        ["ineligible", "Not eligible"],
      ])}
      {select("selectionStatus", "Selection", [
        ["", "Any"],
        ["provisional", "Provisional"],
        ["confirmed", "Confirmed"],
        ["locked", "Locked"],
        ["awaiting_approval", "Awaiting approval"],
      ])}
      {select("videoStatus", "Video", [
        ["", "Any"],
        ["in_progress", "In progress"],
        ["done", "Done"],
        ["rejected", "Rejected"],
      ])}
      <button
        type="button"
        className="btn ghost sm"
        onClick={() => onChange(NO_FILTERS)}
      >
        Clear filters
      </button>
      {zoneNote && <p className="muted topic-zone">{zoneNote}</p>}
      {problem && (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
    </div>
  );
}
