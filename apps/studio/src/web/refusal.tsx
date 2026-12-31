import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ApiError, type Issue } from "./api.js";

// A refusal is seen, heard and stands at its field (docs/DESIGN.md, L8). A form
// only says why, with `Problems` or `Refusal`; the rest is here.

/** What was sent last; nothing once the owner types again: then no reason takes the focus from them. */
let sent: Element | null = null;

/** A box, a form, or a page whose buttons stand outside its form. */
const SENT = "form, [data-sends]";
const sentWith = (e: Element) => e.closest(".modal") ?? e.closest(SENT);

function showFirst(form: Element) {
  const reason = form.querySelector<HTMLElement>(".refusal");
  reason?.focus({ preventScroll: true });
  reason?.scrollIntoView?.({ block: "center" });
}

/** For a form that is sent without its button, such as with ⌘S. */
export function sending(form: Element | null) {
  sent = form;
  // The same reason again draws nothing anew. One of the Studio is gone by
  // then, until it answers.
  setTimeout(() => {
    if (form && sent === form) showFirst(form);
  }, 50);
}

/** Once, around all pages: sees what is sent. */
export function useSending() {
  useEffect(() => {
    const onSubmit = (e: Event) => sending(sentWith(e.target as Element));
    const onClick = (e: Event) => {
      const pressed = (e.target as Element).closest("button");
      // A choice is no answer to wait for.
      if (pressed && !pressed.matches("[aria-pressed], [role=switch]"))
        sent = sentWith(pressed);
    };
    const onInput = () => {
      sent = null;
    };
    document.addEventListener("submit", onSubmit, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("input", onInput, true);
    return () => {
      document.removeEventListener("submit", onSubmit, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("input", onInput, true);
    };
  }, []);
}

/**
 * Why a form was refused. The first one of what was sent comes into sight and
 * gets the focus; inside a `.field` it also marks what one types in there.
 */
export function Refusal({
  as: Tag = "p",
  children,
}: {
  as?: "p" | "small" | "span" | "div";
  children: ReactNode;
}) {
  const [reason, setReason] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!reason) return;
    if (sent?.querySelector(".refusal") === reason) showFirst(sent);
    const field = reason.closest(".field");
    const control = field?.querySelector("input, select, textarea");
    if (!control || field?.querySelector("[role=group]")) return;
    control.setAttribute("aria-invalid", "true");
    return () => control.removeAttribute("aria-invalid");
  }, [reason]);
  return (
    <Tag ref={setReason} role="alert" className="error refusal" tabIndex={-1}>
      {children}
    </Tag>
  );
}

/** The field that a path of the Studio's answer means: `["topic", "repo"]` is in "topic", `["name"]` may be in "voiceName". */
function fieldOf(form: Element, path: Issue["path"]): Element | null {
  const controls = [...form.querySelectorAll("[name]")];
  for (const part of path.map(String).reverse()) {
    const word = part.replace(/Id$/, "").toLowerCase();
    const named = (is: (name: string) => boolean) =>
      controls.find((c) => is(c.getAttribute("name")!.toLowerCase()));
    const its = named((n) => n === word) ?? named((n) => n.endsWith(word));
    if (its) return its.closest(".field");
  }
  return null;
}

/** Shows what the Studio rejected: at its field where there is one, else in a list. */
export function Problems({ error }: { error: Error | null }) {
  const box = useRef<HTMLSpanElement>(null);
  const [fields, setFields] = useState<(Element | null)[]>([]);
  const issues = error instanceof ApiError ? error.issues : [];
  // After each drawing: a field can leave with its tab, and come back.
  useLayoutEffect(() => {
    const at = box.current;
    const form = at?.closest(SENT) ?? at?.closest(".modal");
    const now = issues.map((i) => (form ? fieldOf(form, i.path) : null));
    if (now.length !== fields.length || now.some((f, n) => f !== fields[n]))
      setFields(now);
  });
  if (!error) return null;
  const others = issues.filter((_, n) => !fields[n]);
  return (
    <Refusal as="div">
      <span ref={box}>{error.message}</span>
      {others.length > 0 && (
        <ul>
          {others.map((i, n) => (
            <li key={n}>
              {i.path.join(".") || "channel"}: {i.message}
            </li>
          ))}
        </ul>
      )}
      {issues.map(
        (i, n) =>
          fields[n] &&
          createPortal(<Refusal as="small">{i.message}</Refusal>, fields[n], n),
      )}
    </Refusal>
  );
}
