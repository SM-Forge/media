import type { ChannelDiscovery, DiscoveryPreferences } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { duration } from "./live.js";
import { useUi } from "./ui.js";

const NUMBERS = [
  ["eligibleDays", "Days a topic can be chosen automatically", 365],
  ["retentionDays", "Days unused and dismissed topics are kept", 365],
] as const;

const CHOICES = [
  ["waitForSearch", "Wait for the day’s search before choosing a topic"],
  ["olderFallback", "Without a fresh topic, take an older eligible one"],
  ["lockConfirmed", "Keep a confirmed topic as it is"],
] as const;

const ownOf = ({ dailyScan, scanTime }: DiscoveryPreferences) => ({
  dailyScan,
  scanTime,
});

/** On the clock of the posting zone, which the search follows, not of this device. */
const there = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));

function nextText({ nextScan, timeZone, legacyCron }: ChannelDiscovery) {
  const { state, at } = nextScan;
  if (state === "off") return "off";
  if (state === "no_sources") return "none, the channel has no topic sources";
  if (state === "stopped") return "none while the Stop holds";
  if (state === "custom")
    return `on the Studio’s schedule (${legacyCron}, UTC)`;
  if (state === "due")
    return "due now; it starts within a minute, or after the one that runs";
  return `${there(at!, timeZone)} (${timeZone})`;
}

function lastText({ lastScan: scan, timeZone }: ChannelDiscovery) {
  if (!scan) return "none yet";
  const began = there(scan.createdAt, timeZone);
  if (!scan.endedAt)
    return scan.status === "paused_usage_limit"
      ? `began ${began}, waits for the AI limit`
      : `began ${began}, not finished yet`;
  const took = `took ${duration(Date.parse(scan.endedAt) - Date.parse(scan.createdAt))} with its waiting`;
  if (scan.status === "failed")
    return `${began}, failed (${scan.failure?.detail ?? "no detail"}), ${took}`;
  const sources = scan.sources ?? [];
  const ok = sources.filter((s) => s.status === "ok").length;
  return `${began}, ${took}; kept ${scan.topics} of ${scan.candidates ?? 0} new items; ${ok} of ${sources.length} sources answered`;
}

function DiscoveryForm({ saved }: { saved: ChannelDiscovery }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const [draft, setDraft] = useState(saved.preferences);
  const set = (change: Partial<DiscoveryPreferences>) =>
    setDraft((d) => ({ ...d, ...change }));
  // The channel's own schedule, unsaved edits too, while the Studio's is shown.
  const [own, setOwn] = useState(saved.own ?? ownOf(saved.preferences));
  const follow = (studioSchedule: boolean) => {
    if (!studioSchedule) return set({ studioSchedule, ...own });
    setOwn(ownOf(draft));
    // The Studio's time is known here only when the saved settings follow it.
    set({
      studioSchedule,
      ...(saved.preferences.studioSchedule && ownOf(saved.preferences)),
    });
  };
  const save = useMutation({
    mutationFn: () => api.saveDiscovery(saved.channelId, draft),
    onSuccess: (next) => {
      setDraft(next.preferences);
      setOwn(next.own ?? ownOf(next.preferences));
      queryClient.setQueryData(["discovery", saved.channelId], next);
      // The windows decide which topics show.
      void queryClient.invalidateQueries({
        queryKey: ["topics", saved.channelId],
      });
      toast({ text: "Discovery settings saved" });
    },
  });
  const studio = draft.studioSchedule === true;
  const number = (
    key: "resultLimit" | (typeof NUMBERS)[number][0],
    label: string,
    max: number,
  ) => (
    <label key={key} className="field">
      <span>{label}</span>
      <input
        type="number"
        name={key}
        required
        min={1}
        max={max}
        value={Number.isNaN(draft[key]) ? "" : draft[key]}
        onChange={(e) => set({ [key]: e.target.valueAsNumber })}
      />
    </label>
  );
  return (
    <form
      className="discovery-form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="muted">
        {saved.configured ? "Saved for this channel." : "Not set yet."}
      </p>
      <h3>Used now</h3>
      <p>
        <label>
          <input
            type="checkbox"
            name="studioSchedule"
            checked={studio}
            onChange={(e) => follow(e.target.checked)}
          />{" "}
          Follow the Studio’s schedule (
          {saved.legacyCron === null ? "off" : `${saved.legacyCron}, UTC`})
        </label>
      </p>
      <p>
        <label>
          <input
            type="checkbox"
            name="dailyScan"
            disabled={studio}
            checked={draft.dailyScan}
            onChange={(e) => set({ dailyScan: e.target.checked })}
          />{" "}
          Search every day
        </label>
      </p>
      <label className="field">
        <span>Search time ({saved.timeZone}, the posting zone)</span>
        <input
          type="time"
          name="scanTime"
          required
          disabled={studio}
          value={draft.scanTime}
          onChange={(e) => set({ scanTime: e.target.value })}
        />
      </label>
      <p className="muted">
        If this time has passed today and there was no search yet, today’s
        starts within a minute. A search you start yourself counts as the day’s.
      </p>
      {number("resultLimit", "Topics per search", 10)}
      <h3>Topic ages</h3>
      <p className="muted">
        Counted from the day a topic was found. An older one is not chosen
        automatically, and you can still make its video while it is shown. After
        the second number it is hidden, not deleted: a larger number shows it
        again. Used and selected topics stay.
      </p>
      {NUMBERS.map(([key, label, max]) => number(key, label, max))}
      <h3>Choosing a topic</h3>
      <p className="muted">
        What the Autopilot does with these topics for a posting hour.
      </p>
      {CHOICES.map(([key, label]) => (
        <p key={key}>
          <label>
            <input
              type="checkbox"
              name={key}
              checked={draft[key]}
              onChange={(e) => set({ [key]: e.target.checked })}
            />{" "}
            {label}
          </label>
        </p>
      ))}
      <Problems error={save.error} />
      <button type="submit" className="btn primary" disabled={save.isPending}>
        Save discovery settings
      </button>
    </form>
  );
}

/** A channel's next and last search (V15-02), and its preferences (V15-01), closed until asked for. */
export function DiscoverySettings({ channelId }: { channelId: string }) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const saved = useQuery({
    queryKey: ["discovery", channelId],
    queryFn: () => api.discovery(channelId),
    // The Studio may begin a search at any minute; one that runs is soon over.
    refetchInterval: (query) => {
      const last = query.state.data?.lastScan;
      return last && !last.endedAt ? 5_000 : 60_000;
    },
  });
  return (
    <section className="card" aria-label="Discovery settings">
      <div className="card-head">
        <h2>Discovery settings</h2>
        <button
          type="button"
          className="btn ghost sm"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "Close" : "Change"}
        </button>
      </div>
      {(saved.data ?? (open && saved.error)) && (
        <div className="card-body">
          {saved.data && (
            <>
              <p>Next search: {nextText(saved.data)}</p>
              <p>Last search: {lastText(saved.data)}</p>
            </>
          )}
          {open && <Problems error={saved.error} />}
          {open && saved.data && (
            <DiscoveryForm key={channelId} saved={saved.data} />
          )}
        </div>
      )}
    </section>
  );
}
