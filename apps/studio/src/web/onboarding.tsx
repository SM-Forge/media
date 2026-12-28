import { PRODUCT_NAME, type Setup } from "@media/schema";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, type LinkProps } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { Icon, type IconName } from "./icons.js";
import { useSetup } from "./sample.js";
import { isPhone, usePhone } from "./phone.js";
import { Modal, useUi } from "./ui.js";

// PRD FR-UI-7: the first visit, the tour, what is left to set up, and the
// sample workspace.

/* ── What this browser remembers ── */

const VISITED = "onboarded";
const HIDDEN = "setup-hidden";

/** With the storage blocked, the welcome would come back on every visit: never then. */
export function isFirstVisit(): boolean {
  try {
    return window.localStorage.getItem(VISITED) === null;
  } catch {
    return false;
  }
}
export function notFirstVisit(): void {
  try {
    window.localStorage.setItem(VISITED, "1");
  } catch {
    // Blocked storage: see above.
  }
}

const listeners = new Set<() => void>();
const checklistHidden = () => {
  try {
    return window.localStorage.getItem(HIDDEN) !== null;
  } catch {
    return false;
  }
};
export function hideChecklist(hidden: boolean): void {
  try {
    if (hidden) window.localStorage.setItem(HIDDEN, "1");
    else window.localStorage.removeItem(HIDDEN);
  } catch {
    // Blocked storage: it stays as it is.
  }
  for (const listener of listeners) listener();
}
export const useChecklistHidden = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, checklistHidden);

/* ── The sample workspace ── */

/** Adds or removes the sample workspace; every page then reads the Studio again. */
export function useSample() {
  const api = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast, confirm } = useUi();
  const changed = async (setup: Setup) => {
    queryClient.setQueryData(["setup"], setup);
    await queryClient.invalidateQueries();
  };
  const add = useMutation({ mutationFn: api.addSample, onSuccess: changed });
  const remove = useMutation({
    mutationFn: api.removeSample,
    onSuccess: async (setup) => {
      // First away from a page that shows what is gone.
      await navigate({ to: "/inbox" });
      toast({
        text: "The sample workspace is gone",
        detail: "Your own channels and videos are as they were.",
      });
      await changed(setup);
    },
    onError: (error) =>
      toast({
        kind: "error",
        text: "The sample workspace is still there",
        detail: error.message,
      }),
  });
  return {
    add,
    removing: remove.isPending,
    remove: async () => {
      if (
        await confirm({
          title: "Remove the sample workspace?",
          body: "Its two channels and their videos go. Your own channels and videos are not touched, and you can add the sample again from Help.",
          confirm: "Remove it",
        })
      )
        remove.mutate();
    },
  };
}

/** On every page while the sample is there, so it is never taken for real work. */
export function SampleBanner() {
  const { data } = useSetup();
  const { remove, removing } = useSample();
  if (!data?.sample) return null;
  return (
    <aside className="sample-banner" aria-label="Sample workspace">
      <Icon name="info" />
      <p>
        <b>The sample workspace is on.</b> Everything named “Sample” is made up,
        to look around. Nothing runs in it.
      </p>
      <button
        type="button"
        className="btn sm"
        disabled={removing}
        onClick={() => void remove()}
      >
        {removing ? "Removing…" : "Remove it"}
      </button>
    </aside>
  );
}

/* ── The checklist ── */

/** What the Studio says is done, where to do it, and the words. */
const CHECKLIST = [
  [
    "channel",
    "/channels/new",
    "Create a channel",
    "Its look, language and platforms",
  ],
  [
    "worker",
    "/settings",
    "Connect a worker",
    "The program that makes the videos on your Mac",
  ],
  [
    "voice",
    "/voices",
    "Choose its voice",
    "Clone yours, or tune a ready-made one",
  ],
  [
    "avatar",
    "/avatars",
    "Design its avatar",
    "The face that speaks in the videos",
  ],
  [
    "telegram",
    "/settings",
    "Link Telegram",
    "A message when something waits for you",
  ],
  [
    "video",
    "/videos",
    "Finish a first video",
    "From a topic to the finished file",
  ],
  ["posted", "/calendar", "Post it", "Plan it in the calendar, then tick it"],
] as const satisfies readonly (readonly [
  keyof Setup,
  string,
  string,
  string,
])[];

export function Checklist({
  setup,
  onGo,
}: {
  setup: Setup;
  onGo?: () => void;
}) {
  return (
    <ul className="setup-list">
      {CHECKLIST.map(([key, to, title, detail]) => (
        <li key={key} className={setup[key] ? "done" : undefined}>
          <span className="tick">
            {setup[key] && <Icon name="check" size={11} />}
          </span>
          {setup[key] ? (
            <div>
              <b>{title}</b>
              <small>Done</small>
            </div>
          ) : (
            <Link to={to} onClick={onGo}>
              <b>{title}</b>
              <small>{detail}</small>
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

const doneOf = (setup: Setup) => CHECKLIST.filter(([key]) => setup[key]).length;

/** In the menu until everything is done, or the owner hides it. */
export function SetupWidget() {
  const setup = useSetup();
  const hidden = useChecklistHidden();
  const { toast } = useUi();
  const [open, setOpen] = useState(false);
  const { data } = setup;
  if (!data || hidden) return null;
  const done = doneOf(data);
  const total = CHECKLIST.length;
  if (done === total) return null;
  const close = () => setOpen(false);
  return (
    <>
      <button
        type="button"
        className="setup-widget"
        title={`Finish the setup: ${done} of ${total} done`}
        aria-expanded={open}
        onClick={() => {
          void setup.refetch();
          setOpen(true);
        }}
      >
        <svg className="ring" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8" pathLength="1" />
          <circle
            cx="10"
            cy="10"
            r="8"
            pathLength="1"
            strokeDasharray={`${done / total} 1`}
          />
        </svg>
        <span>
          <b>Finish the setup</b>
          <small>
            {done} of {total} done
          </small>
        </span>
        <Icon name="chevron" size={12} />
      </button>
      {open && (
        <Modal
          labelledBy="setup"
          className="setup-pop"
          popover
          light
          onClose={close}
        >
          <div className="card-head">
            <h2 id="setup">Finish the setup</h2>
            <span className="muted">
              {done} of {total}
            </span>
            <div className="actions">
              <button
                type="button"
                className="btn ghost sm icon-only"
                aria-label="Close"
                onClick={close}
              >
                <Icon name="x" size={13} />
              </button>
            </div>
          </div>
          <Checklist setup={data} onGo={close} />
          <div className="modal-foot">
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                close();
                hideChecklist(true);
                toast({
                  text: "The checklist is hidden",
                  detail: "Bring it back from Help.",
                  action: { label: "Undo", run: () => hideChecklist(false) },
                });
              }}
            >
              Hide it
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

/* ── The first visit ── */

const FEATURES: { icon: IconName; title: string; text: string }[] = [
  {
    icon: "hand",
    title: "You approve each step",
    text: "Research, script, storyboard, voice and preview each wait for you, or pass on their own.",
  },
  {
    icon: "smile",
    title: "Your voice, your avatar",
    text: "Your cloned voice or one you tune, and an avatar you design, make each video yours.",
  },
  {
    icon: "calendar",
    title: "Ready to post",
    text: "The file, the cover and the texts to paste. The calendar reminds you when it is time.",
  },
];

type Start = "mine" | "sample" | "create" | "import";
const STARTS: Record<Start, { icon: IconName; title: string; text: string }> = {
  mine: {
    icon: "play",
    title: "Go on with my channels",
    text: "They are here already. Nothing changes.",
  },
  sample: {
    icon: "eye",
    title: "Look around in a sample workspace",
    text: "Two made-up channels with videos at different steps. Nothing runs in it, and it goes with one click.",
  },
  create: {
    icon: "broadcast",
    title: "Create a channel",
    text: "Name, language, look, voice and avatar, one after the other.",
  },
  import: {
    icon: "upload",
    title: "Import a channel",
    text: "A channel you exported before, with its look and its library.",
  },
};

export function Welcome({
  onClose,
  onTour,
}: {
  onClose: () => void;
  onTour: () => void;
}) {
  const navigate = useNavigate();
  const { data: setup } = useSetup();
  const { add } = useSample();
  const phone = usePhone();
  const [step, setStep] = useState(0);
  const [picked, setPicked] = useState<Start>();
  const starts = (Object.keys(STARTS) as Start[]).filter(
    (s) =>
      (s !== "mine" || setup?.channel) && (s !== "sample" || !setup?.sample),
  );
  const start = picked ?? starts[0]!;
  const next = () => {
    // Kept: the choices change once the sample is there.
    setPicked(start);
    if (start === "sample")
      add.mutate(undefined, { onSuccess: () => setStep(2) });
    else setStep(2);
  };
  const finish = () => {
    onClose();
    if (start === "create") void navigate({ to: "/channels/new" });
    if (start === "import") void navigate({ to: "/channels" });
    if (start === "sample") void navigate({ to: "/videos" });
  };
  return (
    <Modal labelledBy="welcome" className="welcome" onClose={onClose}>
      <div className="modal-body" key={step}>
        {step === 0 && (
          <>
            <div className="hero">
              <span className="mark" aria-hidden="true">
                <svg viewBox="0 0 24 24">
                  <path d="M8 5v14l11-7z" />
                </svg>
              </span>
              <h2 id="welcome">Short videos, without a camera</h2>
              <p>
                {PRODUCT_NAME} turns a topic into a finished vertical video, in
                your voice and your look. You stay in charge at every step.
              </p>
            </div>
            <ul className="features">
              {FEATURES.map((f) => (
                <li key={f.title}>
                  <Icon name={f.icon} />
                  <b>{f.title}</b>
                  <p>{f.text}</p>
                </li>
              ))}
            </ul>
          </>
        )}
        {step === 1 && (
          <>
            <h2 id="welcome">Where do you want to start?</h2>
            <fieldset className="starts">
              <legend className="sr-only">Where to start</legend>
              {starts.map((s) => (
                <label key={s}>
                  <Icon name={STARTS[s].icon} />
                  <span>
                    <b>{STARTS[s].title}</b>
                    <small>{STARTS[s].text}</small>
                  </span>
                  <input
                    type="radio"
                    name="start"
                    value={s}
                    checked={s === start}
                    onChange={() => setPicked(s)}
                  />
                </label>
              ))}
            </fieldset>
            <Problems error={add.error} />
          </>
        )}
        {step === 2 && (
          <div className="hero">
            <span className="badge ok">
              <Icon name="check" size={20} />
            </span>
            <h2 id="welcome">You are ready</h2>
            <p>
              “Finish the setup”,{" "}
              {phone ? "under More" : "at the bottom of the menu"}, keeps track
              of what is left. Help explains every step, and shows this again.
            </p>
          </div>
        )}
      </div>
      <div className="modal-foot">
        <span className="dots" aria-label={`Step ${step + 1} of 3`} role="img">
          {[0, 1, 2].map((i) => (
            <i key={i} className={i === step ? "on" : undefined} />
          ))}
        </span>
        {step === 0 && (
          <>
            <button type="button" className="btn ghost" onClick={onClose}>
              Skip
            </button>
            <button
              type="button"
              className="btn primary"
              data-autofocus
              onClick={() => setStep(1)}
            >
              Get started
            </button>
          </>
        )}
        {step === 1 && (
          <>
            <button
              type="button"
              className="btn ghost"
              onClick={() => setStep(0)}
            >
              Back
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={add.isPending}
              onClick={next}
            >
              {add.isPending ? "Adding the sample…" : "Continue"}
            </button>
          </>
        )}
        {step === 2 && (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => {
                onClose();
                onTour();
              }}
            >
              Take the 1-minute tour
            </button>
            <button type="button" className="btn primary" onClick={finish}>
              {start === "create" ? "Create the channel" : "Start"}
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}

/* ── The tour ── */

interface Stop {
  /** The page shown behind, where the stop has one. */
  to?: LinkProps["to"];
  /** What it points at. */
  at: string;
  title: string;
  text: string;
}

const PAGE_STOPS = [
  [
    "/inbox",
    "The Inbox",
    "Start here each day: what waits for you, what is running and what failed.",
  ],
  [
    "/autopilot",
    "The Autopilot",
    "It finds topics, makes videos and posts them, as far as you let it. Here it says what it did and why, and what waits for you.",
  ],
  [
    "/topics",
    "Topics",
    "Each day the Studio reads your sources and suggests topics. One click makes a video of one.",
  ],
  [
    "/videos",
    "Videos",
    "Every video and the step it is at. Open one to read, hear or watch what each step made, then approve it or ask for a change.",
  ],
  [
    "/calendar",
    "The calendar",
    "Drag a finished video onto a day. You post it yourself: the files and texts are there, and a reminder comes in time.",
  ],
  [
    "/voices",
    "Voices",
    "Clone your voice or pick a ready-made one, then change its pace and tone until it sounds right.",
  ],
  [
    "/avatars",
    "Avatars",
    "Design the face of each channel by hand, and see it speak before you approve it.",
  ],
  [
    "/channels",
    "Channels",
    "The look, voice, language, sources and rules of each channel. Everything else follows them.",
  ],
] as const;

const TOUR: readonly Stop[] = [
  ...PAGE_STOPS.map(([to, title, text]) => ({
    to,
    at: `.nav a[href="${to}"]`,
    title,
    text,
  })),
  {
    at: ".search-trigger",
    title: "Search and commands",
    text: "⌘K finds videos, scripts and topics, and runs any action from the keyboard.",
  },
  {
    at: ".auto-row",
    title: "Global auto",
    text: "Off, each step waits or passes as you set it. On, every step passes on its own, up to the finished video.",
  },
  {
    at: ".topbar .bell",
    title: "Notifications",
    text: "What you may have missed: a step that waits, a failure, a post that is due.",
  },
  {
    to: "/help",
    at: '.sidebar-foot a[href="/help"]',
    title: "Help",
    text: "What each step does, every shortcut, and this tour again.",
  },
];

/** A phone has a bar at the bottom, and the rest is on the page More. */
const under = (to: (typeof PAGE_STOPS)[number][0]): Stop => {
  const [, title, text] = PAGE_STOPS.find(([page]) => page === to)!;
  return { to: "/more", at: `.more a[href="${to}"]`, title, text };
};
const inBar = (to: (typeof PAGE_STOPS)[number][0]): Stop => ({
  ...under(to),
  to,
  at: `.phone-bar a[href="${to}"]`,
});
const PHONE_TOUR: readonly Stop[] = [
  inBar("/inbox"),
  inBar("/autopilot"),
  {
    at: ".phone-bar .new",
    title: "New video",
    text: "Give a topic, and say when to make it.",
  },
  {
    ...inBar("/calendar"),
    text: "Plan a finished video on a day. You post it yourself: the files and texts are there, and a reminder comes in time.",
  },
  {
    at: ".phone-top .bell",
    title: "Notifications",
    text: "What you may have missed: a step that waits, a failure, a post that is due.",
  },
  {
    to: "/more",
    at: '.phone-bar a[href="/more"]',
    title: "More",
    text: "The other pages, and what applies to the whole Studio.",
  },
  {
    to: "/more",
    at: ".more-search",
    title: "Search",
    text: "Finds videos, scripts and topics, and runs any action.",
  },
  under("/videos"),
  under("/topics"),
  under("/voices"),
  under("/avatars"),
  under("/channels"),
  {
    to: "/more",
    at: ".more .auto-row",
    title: "Global auto",
    text: "Off, each step waits or passes as you set it. On, every step passes on its own, up to the finished video.",
  },
  {
    to: "/more",
    at: '.more a[href="/help"]',
    title: "Help",
    text: "What each step does, the words, and this tour again.",
  },
];

/** Where the stop is on the screen; nothing on a screen without the menu. */
function placeOf(at: string): CSSProperties | undefined {
  const target = document.querySelector(at);
  if (!target) return undefined;
  // Absent in jsdom, which has no layout.
  target.scrollIntoView?.({ block: "nearest" });
  const r = target.getBoundingClientRect();
  const beside = r.right + 350 < window.innerWidth;
  const px = (n: number) => `${Math.round(n)}px`;
  // On a phone the words go across the screen, on the side with more room.
  const above = isPhone() && r.top > window.innerHeight / 2;
  return {
    "--x": px(r.left - 4),
    "--y": px(r.top - 4),
    "--w": px(r.width + 8),
    "--h": px(r.height + 8),
    "--pop-x": px(beside ? r.right + 16 : Math.max(12, r.right - 320)),
    "--pop-y": above
      ? "auto"
      : px(
          beside
            ? Math.min(
                Math.max(12, r.top - 6),
                Math.max(12, window.innerHeight - 220),
              )
            : r.bottom + 14,
        ),
    "--pop-bottom": above ? px(window.innerHeight - r.top + 14) : "auto",
  } as CSSProperties;
}

export function Tour({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const stops = usePhone() ? PHONE_TOUR : TOUR;
  const [at, setAt] = useState(0);
  const asked = useRef(0);
  const [place, setPlace] = useState(() => placeOf(stops[0]!.at));
  const stop = stops[at]!;
  const last = at === stops.length - 1;
  const go = useCallback(
    (to: number) => {
      const next = stops[to];
      if (!next) return;
      setAt(to);
      setPlace(placeOf(next.at));
      asked.current = to;
      // What it points at can be on the page it opens.
      if (next.to)
        void navigate({ to: next.to }).then(() => {
          if (asked.current === to) setPlace(placeOf(next.at));
        });
    },
    [navigate, stops],
  );
  useEffect(() => void navigate({ to: PAGE_STOPS[0][0] }), [navigate]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") go(at + 1);
      if (e.key === "ArrowLeft") go(at - 1);
    };
    const onResize = () => setPlace(placeOf(stops[at]!.at));
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [at, go, stops]);
  return (
    <div className={place ? "tour" : "tour nowhere"} style={place}>
      {place && <div className="tour-hole" />}
      <Modal labelledBy="tour" className="tour-pop" onClose={onClose}>
        <div aria-live="polite">
          <small className="mono">
            {at + 1} / {stops.length}
          </small>
          <h2 id="tour">{stop.title}</h2>
          <p>{stop.text}</p>
        </div>
        <div className="tour-actions">
          {!last && (
            <button type="button" className="btn ghost sm" onClick={onClose}>
              End the tour
            </button>
          )}
          {at > 0 && (
            <button type="button" className="btn sm" onClick={() => go(at - 1)}>
              Back
            </button>
          )}
          <button
            type="button"
            className="btn sm primary"
            data-autofocus
            onClick={() => (last ? onClose() : go(at + 1))}
          >
            {last ? "Done" : "Next"}
          </button>
        </div>
      </Modal>
    </div>
  );
}
