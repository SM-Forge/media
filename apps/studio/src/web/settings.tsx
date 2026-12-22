import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { QueryState } from "./status.js";

/**
 * PRD FR-PL-5: global auto. On, every step is approved as soon as its job
 * completes, through the publish pack, whatever the channel or step modes
 * (FR-PL-4); the owner still gets the done video and its pack.
 */
export function SettingsPage() {
  const api = useApi();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const save = useMutation({
    mutationFn: (globalAuto: boolean) => api.updateSettings({ globalAuto }),
    onSuccess: (saved) => queryClient.setQueryData(["settings"], saved),
  });
  const s = settings.data;
  return (
    <section>
      <h1>Settings</h1>
      <QueryState pending={settings.isPending} error={settings.error} />
      {s && (
        <fieldset>
          <legend>Pipeline</legend>
          <label className="inline">
            <input
              type="checkbox"
              name="globalAuto"
              checked={s.globalAuto}
              disabled={save.isPending}
              onChange={(e) => save.mutate(e.target.checked)}
            />
            <span>
              Global auto: run every step through the publish pack with no gate
            </span>
          </label>
          <p className="muted">
            {s.globalAuto
              ? "On: each step is approved as soon as its job completes, for every channel. A gate that is already open stays open."
              : "Off: each step follows its own mode, then its channel's default, then manual."}
          </p>
          <Problems error={save.error} />
        </fieldset>
      )}
    </section>
  );
}
