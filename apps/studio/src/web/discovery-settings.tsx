import type { ChannelDiscovery, DiscoveryPreferences } from "@media/schema";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { useUi } from "./ui.js";

const NUMBERS = [
  ["resultLimit", "Topics per search", 10],
  ["eligibleDays", "Days a topic can be chosen", 365],
  ["retentionDays", "Days unused and dismissed topics are kept", 365],
] as const;

const CHOICES = [
  ["dailyScan", "Search every day"],
  ["waitForSearch", "Wait for the day’s search before choosing a topic"],
  ["olderFallback", "Without a fresh topic, take an older eligible one"],
  ["lockConfirmed", "Keep a confirmed topic as it is"],
] as const;

function DiscoveryForm({ saved }: { saved: ChannelDiscovery }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const { toast } = useUi();
  const [draft, setDraft] = useState(saved.preferences);
  const set = (change: Partial<DiscoveryPreferences>) =>
    setDraft((d) => ({ ...d, ...change }));
  const save = useMutation({
    mutationFn: () => api.saveDiscovery(saved.channelId, draft),
    onSuccess: (next) => {
      queryClient.setQueryData(["discovery", saved.channelId], next);
      toast({ text: "Discovery settings saved" });
    },
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="card-note">
        {saved.configured
          ? "Saved for this channel."
          : saved.legacyCron === null
            ? "Not set yet: the Studio’s daily search is off."
            : `Not set yet: the channel follows the Studio’s schedule (${saved.legacyCron}, UTC).`}{" "}
        These are stored for a coming update; searches do not follow them yet.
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
      <label className="field">
        <span>Search time ({saved.timeZone}, the posting zone)</span>
        <input
          type="time"
          name="scanTime"
          required
          value={draft.scanTime}
          onChange={(e) => set({ scanTime: e.target.value })}
        />
      </label>
      {NUMBERS.map(([key, label, max]) => (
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
      ))}
      <p className="muted">Topics you made a video from are kept forever.</p>
      <Problems error={save.error} />
      <button type="submit" className="btn primary" disabled={save.isPending}>
        Save discovery settings
      </button>
    </form>
  );
}

/** A channel's discovery and retention preferences (V15-01), closed until asked for. */
export function DiscoverySettings({ channelId }: { channelId: string }) {
  const api = useApi();
  const [open, setOpen] = useState(false);
  const saved = useQuery({
    queryKey: ["discovery", channelId],
    queryFn: () => api.discovery(channelId),
    enabled: open,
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
      {open && <Problems error={saved.error} />}
      {open && saved.data && (
        <DiscoveryForm key={channelId} saved={saved.data} />
      )}
    </section>
  );
}
