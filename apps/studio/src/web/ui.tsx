import { PRODUCT_NAME } from "@media/schema";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon, type IconName } from "./icons.js";

// What every page shares (PRD FR-UI-2, FR-UI-8): the page head, the empty
// state, dialogs, the confirmation and the messages with their undo.

export interface Message {
  text: string;
  detail?: string;
  kind?: "success" | "error";
  /** One action, such as Undo. It closes the message. */
  action?: { label: string; run: () => void };
}

export interface Confirmation {
  title: string;
  body: string;
  confirm: string;
  /** Red, with Cancel focused: for what cannot be undone. */
  danger?: boolean;
}

interface Ui {
  toast: (message: Message) => void;
  confirm: (question: Confirmation) => Promise<boolean>;
  setPageTitle: (title: string) => void;
}

const UiContext = createContext<Ui | undefined>(undefined);
const PageTitleContext = createContext("");

export function useUi(): Ui {
  const ui = useContext(UiContext);
  if (!ui) throw new Error("useUi needs a <UiProvider>");
  return ui;
}
export const usePageTitle = () => useContext(PageTitleContext);

const MAX_MESSAGES = 4;
const lifetime = (m: Message) =>
  m.kind === "error" ? 9_000 : m.action ? 7_000 : 4_200;

export function UiProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState<(Message & { id: number })[]>([]);
  const [question, setQuestion] = useState<
    (Confirmation & { answer: (yes: boolean) => void }) | null
  >(null);
  const [title, setPageTitle] = useState("");
  const lastId = useRef(0);

  const close = useCallback(
    (id: number) => setMessages((all) => all.filter((m) => m.id !== id)),
    [],
  );
  const ui = useMemo<Ui>(
    () => ({
      toast: (message) => {
        lastId.current += 1;
        const added = { ...message, id: lastId.current };
        setMessages((all) => [...all, added].slice(-MAX_MESSAGES));
      },
      confirm: (asked) =>
        new Promise((resolve) =>
          setQuestion({
            ...asked,
            answer: (yes) => {
              setQuestion(null);
              resolve(yes);
            },
          }),
        ),
      setPageTitle,
    }),
    [],
  );

  return (
    <UiContext.Provider value={ui}>
      <PageTitleContext.Provider value={title}>
        {children}
      </PageTitleContext.Provider>
      <div className="toasts">
        {messages.map((m) => (
          <Toast key={m.id} message={m} onClose={() => close(m.id)} />
        ))}
      </div>
      {question && <ConfirmDialog {...question} />}
    </UiContext.Provider>
  );
}

function Toast({
  message,
  onClose,
}: {
  message: Message;
  onClose: () => void;
}) {
  const [held, setHeld] = useState(false);
  const latestClose = useRef(onClose);
  useEffect(() => {
    latestClose.current = onClose;
  });
  const ttl = lifetime(message);
  // Held while the pointer or the focus is on it, so its action stays reachable.
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => latestClose.current(), ttl);
    return () => clearTimeout(timer);
  }, [held, ttl]);
  const { kind = "success", text, detail, action } = message;
  return (
    <div
      className={`toast toast-${kind}`}
      role={kind === "error" ? "alert" : "status"}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <Icon name={kind === "error" ? "alert" : "check"} />
      <div className="toast-text">
        <b>{text}</b>
        {detail && <small>{detail}</small>}
      </div>
      {action && (
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            onClose();
            action.run();
          }}
        >
          {action.label}
        </button>
      )}
      <button
        type="button"
        className="btn ghost sm icon-only"
        aria-label="Close this message"
        onClick={onClose}
      >
        <Icon name="x" size={13} />
      </button>
    </div>
  );
}

/** The open dialogs, the top one last: only that one answers the keyboard. */
const openDialogs: symbol[] = [];

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]';

/**
 * A dialog over the page. The focus starts on `[data-autofocus]`, stays
 * inside, and goes back where it was; Escape closes. `light` dialogs also
 * close on a click outside: leave it off where that would lose typed text.
 */
export function Modal({
  label,
  labelledBy,
  describedBy,
  role = "dialog",
  className = "",
  light = false,
  popover = false,
  onClose,
  children,
}: {
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  role?: "dialog" | "alertdialog";
  className?: string;
  light?: boolean;
  /** At the top right, under the bar, instead of over the whole page. */
  popover?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [before] = useState(() => document.activeElement);
  const latestClose = useRef(onClose);
  useEffect(() => {
    latestClose.current = onClose;
  });
  useEffect(() => {
    const start = box.current?.querySelector<HTMLElement>("[data-autofocus]");
    (start ?? box.current)?.focus();
    const me = Symbol("dialog");
    openDialogs.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (openDialogs.at(-1) !== me) return;
      if (e.key === "Escape") {
        e.preventDefault();
        latestClose.current();
      }
      if (e.key !== "Tab" || !box.current) return;
      const inside = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = inside[0];
      const last = inside.at(-1);
      const at = document.activeElement;
      const outside = !box.current.contains(at) || at === box.current;
      if (e.shiftKey ? outside || at === first : outside || at === last) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      openDialogs.splice(openDialogs.indexOf(me), 1);
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, [before]);
  return (
    <div
      className={popover ? "overlay popover" : "overlay"}
      onMouseDown={(e) => {
        if (light && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={box}
        className={`modal ${className}`}
        role={role}
        aria-modal="true"
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
      >
        {children}
      </div>
    </div>
  );
}

function ConfirmDialog({
  title,
  body,
  confirm,
  danger = false,
  answer,
}: Confirmation & { answer: (yes: boolean) => void }) {
  const id = useId();
  return (
    <Modal
      role="alertdialog"
      className="confirm"
      labelledBy={`${id}-t`}
      describedBy={`${id}-b`}
      light
      onClose={() => answer(false)}
    >
      <div className="modal-body">
        <span className={danger ? "badge danger" : "badge"}>
          <Icon name={danger ? "warning" : "help"} size={18} />
        </span>
        <div>
          <h2 id={`${id}-t`}>{title}</h2>
          <p id={`${id}-b`}>{body}</p>
        </div>
      </div>
      <div className="modal-foot">
        <button
          type="button"
          className="btn ghost"
          data-autofocus={danger || undefined}
          onClick={() => answer(false)}
        >
          Cancel
        </button>
        <button
          type="button"
          className={danger ? "btn danger-solid" : "btn primary"}
          data-autofocus={!danger || undefined}
          onClick={() => answer(true)}
        >
          {confirm}
        </button>
      </div>
    </Modal>
  );
}

/** The page's title, for the browser and the top bar. */
export function usePageHead(title: string) {
  const { setPageTitle } = useUi();
  useEffect(() => {
    document.title = `${title} · ${PRODUCT_NAME}`;
    setPageTitle(title);
  }, [title, setPageTitle]);
}

/** The title, one or two sentences on what the page is for, and its actions. */
export function PageHead({
  title,
  note,
  mark,
  actions,
  children,
}: {
  title: string;
  /** Before the title: what stands for it. */
  mark?: ReactNode;
  /** Shown after the title, such as "(archived)". */
  note?: string | undefined;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  usePageHead(title);
  return (
    <div className="page-head">
      {mark}
      <div>
        <h1>
          {title}
          {note && <span className="muted"> {note}</span>}
        </h1>
        {children && <p>{children}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

/** Nothing here yet: says why, and what to do next. */
export function EmptyState({
  icon,
  title,
  action,
  children,
}: {
  icon: IconName;
  title: string;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="state">
      <span className="badge">
        <Icon name={icon} size={20} />
      </span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action && <div className="actions">{action}</div>}
    </div>
  );
}

/** A choice between a few values, all in sight. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, ReactNode])[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** A setting on a scale, with its value in words. */
export function Slider({
  name,
  label,
  min,
  max,
  value,
  shown,
  step,
  ends,
  onChange,
}: {
  name: string;
  label: string;
  min: number;
  max: number;
  value: number;
  shown: string;
  step: number;
  ends?: [string, string] | undefined;
  onChange: (value: number) => void;
}) {
  return (
    <label className="field slider">
      <span>
        {label}
        <output className="mono">{shown}</output>
      </span>
      <input
        type="range"
        name={name}
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={shown}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {ends && (
        <small className="ends">
          <span>{ends[0]}</span>
          <span>{ends[1]}</span>
        </small>
      )}
    </label>
  );
}
