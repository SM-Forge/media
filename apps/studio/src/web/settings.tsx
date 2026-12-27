import type { SystemInfo, WorkerStatus } from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Agents } from "./agent-choices.js";
import { useApi } from "./api.js";
import { useGlobalAuto } from "./global-auto.js";
import { Icon, type IconName } from "./icons.js";
import { workerName } from "./jobs.js";
import { moment, useStatus } from "./live.js";
import { usePhone } from "./phone.js";
import { useShell } from "./shell.js";
import { QueryState } from "./status.js";
import { setTheme, useTheme, type ThemeChoice } from "./theme.js";
import { PageHead, Segmented } from "./ui.js";

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card" aria-label={title}>
      <div className="card-head">
        <h2>{title}</h2>
      </div>
      {children}
    </section>
  );
}

function Row({
  icon,
  title,
  note,
  children,
}: {
  icon: IconName;
  title: string;
  note: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="setting">
      <Icon name={icon} size={18} />
      <div>
        <b>{title}</b>
        <small>{note}</small>
      </div>
      {children}
    </div>
  );
}

const THEMES: readonly (readonly [ThemeChoice, string])[] = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["system", "As the Mac"],
];

const MENU = [
  ["expanded", "Expanded"],
  ["collapsed", "Collapsed"],
] as const;

/** `1.24 GB`, `310 MB`. */
function size(bytes: number): string {
  if (bytes >= 1e9) return `${Number((bytes / 1e9).toFixed(2))} GB`;
  if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
  return `${Math.ceil(bytes / 1e3)} KB`;
}

function Storage({
  storage,
  days,
}: {
  storage: NonNullable<SystemInfo["storage"]>;
  days: { "14d": number; "60d": number };
}) {
  const { bytes, limitBytes, alertBytes } = storage;
  const total = bytes.keep + bytes["14d"] + bytes["60d"];
  const parts = [
    ["keep", "Kept", "samples, logos and library files"],
    ["14d", "Drafts", `voice takes, deleted after ${days["14d"]} days`],
    ["60d", "Finished", `videos and packs, deleted after ${days["60d"]} days`],
  ] as const;
  return (
    <div className="storage">
      <p>
        <b>{size(total)}</b>{" "}
        <span className="muted">of {size(limitBytes)}</span>
      </p>
      <div
        className="storage-bar"
        role="img"
        aria-label={`${size(total)} of ${size(limitBytes)} used`}
      >
        {parts.map(([k]) => (
          <i
            key={k}
            className={`part-${k}`}
            style={{ width: `${(bytes[k] / limitBytes) * 100}%` }}
          />
        ))}
      </div>
      <ul className="legend">
        {parts.map(([k, name, what]) => (
          <li key={k}>
            <i className={`part-${k}`} />
            <span>
              {name}: {size(bytes[k])} <small className="muted">{what}</small>
            </span>
          </li>
        ))}
      </ul>
      {total >= alertBytes && (
        <p className="warn">
          Almost full. Expired files are deleted by themselves every day; what
          is kept can be deleted in the Library, on a channel or in Voices.
        </p>
      )}
    </div>
  );
}

function backupSummary(last: SystemInfo["lastBackupAt"]): string {
  if (last === "unavailable")
    return "The Studio could not check the last backup.";
  return last
    ? `Last successful backup: ${moment(last)}.`
    : "There is no database backup.";
}

const WORKER_STATES: Record<WorkerStatus["state"], [string, string]> = {
  busy: ["running", "Working"],
  idle: ["done", "Ready"],
  offline: ["failed", "Not connected"],
};

function Worker({ worker: w }: { worker: WorkerStatus }) {
  const [tone, text] = WORKER_STATES[w.state];
  return (
    <Row
      icon="cpu"
      title={workerName(w)}
      note={
        <>
          Last seen {moment(w.lastSeenAt)}
          {w.commit && (
            <>
              , version <span className="mono">{w.commit.slice(0, 7)}</span>
            </>
          )}
          . It fetches jobs from the Studio and holds no key to your files.
        </>
      }
    >
      <span className={`status status-${tone}`}>{text}</span>
    </Row>
  );
}

/** What applies to the whole studio, and what it is connected to. */
export function SettingsPage() {
  const api = useApi();
  const { choice, theme } = useTheme();
  const { sidebar, toggleSidebar } = useShell();
  const phone = usePhone();
  const { settings, pending, set } = useGlobalAuto();
  const system = useQuery({ queryKey: ["system"], queryFn: api.system });
  const status = useStatus();
  const s = settings.data;
  const info = system.data;
  const workers = status.data?.workers ?? [];
  const connected = workers.filter((w) => w.state !== "offline");
  return (
    <section className="settings">
      <PageHead title="Settings">
        What applies to the whole studio. A channel&apos;s own settings are on
        its page.
      </PageHead>
      <Card title="Appearance">
        <Row
          icon={theme === "dark" ? "moon" : "sun"}
          title="Theme"
          note="Videos and scenes keep their channel's colours in both."
        >
          <Segmented
            label="Theme"
            value={choice}
            options={THEMES.map(([id, label]) => [
              id,
              phone && id === "system" ? "As the phone" : label,
            ])}
            onChange={setTheme}
          />
        </Row>
        {!phone && (
          <Row
            icon="panelLeft"
            title="Menu"
            note="Collapsed, it shows its icons only. The [ key does the same."
          >
            <Segmented
              label="Menu"
              value={sidebar ? "expanded" : "collapsed"}
              options={MENU}
              onChange={(to) => {
                if ((to === "expanded") !== sidebar) toggleSidebar();
              }}
            />
          </Row>
        )}
      </Card>
      <QueryState
        pending={settings.isPending || system.isPending}
        shape="settings"
        error={settings.error ?? system.error ?? status.error}
        retry={() => {
          void settings.refetch();
          void system.refetch();
          void status.refetch();
        }}
      />
      {s && info && (
        <>
          <Card title="Pipeline">
            <Row
              icon="bolt"
              title="Global auto"
              note={
                s.globalAuto
                  ? "On: each step is approved as soon as its job completes, for every channel. A gate that is already open stays open."
                  : "Off: each step follows its own mode, then its channel's default, then manual."
              }
            >
              <button
                type="button"
                role="switch"
                name="globalAuto"
                className="switch"
                aria-label="Global auto"
                aria-checked={s.globalAuto}
                disabled={pending}
                onClick={() => set(!s.globalAuto)}
              />
            </Row>
            <Row
              icon="send"
              title="Telegram"
              note={
                info.telegram
                  ? "You get a message when a gate waits, a video is done, a step fails, a limit is reached, the storage fills up, a backup is overdue or a post of the calendar is due."
                  : "Messages are off: the Studio was started without a Telegram bot. The bell in the top bar shows the same news."
              }
            >
              <span
                className={`status status-${info.telegram ? "done" : "pending"}`}
              >
                {info.telegram ? "Connected" : "Off"}
              </span>
            </Row>
          </Card>
          <Agents choices={s.agents} />
          <Card title="Storage">
            {info.storage ? (
              <Storage storage={info.storage} days={s.ttlDays} />
            ) : (
              <p className="card-note">
                No object storage is connected, so files cannot be kept.
              </p>
            )}
            <Row
              icon="package"
              title="Database backup"
              note={
                <>
                  {backupSummary(info.lastBackupAt)} Final videos, voice samples
                  and other files are outside this backup.
                </>
              }
            />
          </Card>
        </>
      )}
      {status.data && (
        <Card title="Worker">
          {(connected.length > 0 ? connected : workers.slice(0, 1)).map((w) => (
            <Worker key={w.id} worker={w} />
          ))}
          {workers.length === 0 && (
            <p className="card-note">
              No worker has connected yet. Jobs wait until one does.
            </p>
          )}
          <Row
            icon="message"
            title="Agents"
            note={
              <>
                Claude and Codex write and plan, with your own subscriptions on
                the worker. Each <Link to="/channels">channel</Link> says which
                one goes first; the other takes over at a usage limit. Their
                models are above.
              </>
            }
          />
        </Card>
      )}
    </section>
  );
}
