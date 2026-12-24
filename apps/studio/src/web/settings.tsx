import { useGlobalAuto } from "./global-auto.js";
import { QueryState } from "./status.js";
import { PageHead } from "./ui.js";

/**
 * PRD FR-PL-5: global auto. On, every step is approved as soon as its job
 * completes, through the publish pack, whatever the channel or step modes
 * (FR-PL-4); the owner still gets the done video and its pack.
 */
export function SettingsPage() {
  const { settings, pending, set } = useGlobalAuto();
  const s = settings.data;
  return (
    <section>
      <PageHead title="Settings">
        What applies to the whole studio. A channel&apos;s own settings are on
        its page.
      </PageHead>
      <QueryState
        pending={settings.isPending}
        error={settings.error}
        retry={settings.refetch}
      />
      {s && (
        <fieldset>
          <legend>Pipeline</legend>
          <label className="inline">
            <input
              type="checkbox"
              name="globalAuto"
              checked={s.globalAuto}
              disabled={pending}
              onChange={(e) => set(e.target.checked)}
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
        </fieldset>
      )}
    </section>
  );
}
