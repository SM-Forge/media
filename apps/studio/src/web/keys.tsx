import { isStepOn } from "@media/schema";
import { useEffect, useRef } from "react";
import { Icon } from "./icons.js";
import { Modal } from "./ui.js";

/** What shortcuts leave alone: a key there types, or moves the control. */
const TYPING =
  'textarea, select, [contenteditable="true"], input:not([type="radio"], [type="checkbox"], [type="range"])';
const OWN_KEYS: Record<string, string> = {
  space: "button, summary, input",
  arrowleft: "input",
  arrowright: "input",
};

/** `k`, `shift+c`, `mod+enter`, `space`: the names `useKeys` takes. */
function nameOf(e: KeyboardEvent): string {
  const key = e.key === " " ? "space" : e.key.toLowerCase();
  // A symbol already is what the layout makes of its keys (⇧ or ⌥ on some).
  const symbol = key.length === 1 && !/[a-z]/.test(key);
  return `${e.metaKey || e.ctrlKey ? "mod+" : ""}${e.shiftKey && !symbol ? "shift+" : ""}${e.altKey && !symbol ? "alt+" : ""}${key}`;
}

/**
 * Shortcuts while the component is on the page. They stay quiet under a
 * dialog and while the owner types; ⌘↵, ⌘S and Escape work there too,
 * because they end the typing.
 */
export function useKeys(keys: Record<string, (() => void) | undefined>) {
  const latest = useRef(keys);
  useEffect(() => {
    latest.current = keys;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('[aria-modal="true"]'))
        return;
      const name = nameOf(e);
      const run = latest.current[name];
      if (!run) return;
      // A key held down would approve the step the page goes to next, unseen.
      if (e.repeat && name === "mod+enter") return;
      const at = e.target instanceof Element ? e.target : null;
      const ends = ["mod+enter", "mod+s", "escape"].includes(name);
      if (!ends && at?.closest(TYPING)) return;
      const own = OWN_KEYS[name];
      if (own && at?.closest(own)) return;
      e.preventDefault();
      run();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}

const SHORTCUTS: [string, [string, string][]][] = [
  [
    "Everywhere",
    [
      ["⌘K", "Search, or run a command"],
      ["N", "New video"],
      ["[", "Collapse or expand the menu"],
      ["?", "This list"],
      ["Esc", "Close or cancel"],
    ],
  ],
  [
    "A video",
    [
      ["J K", "Next and previous step"],
      ["⌘↵", "Approve; save or send what you typed"],
      ["R", "Regenerate with a comment"],
      ["E", "Edit the step"],
      ...(isStepOn("thumbnail")
        ? [["1 2 3", "Choose a thumbnail"] as [string, string]]
        : []),
      ["\\", "Show or hide the steps"],
      ["]", "Show or hide the details"],
    ],
  ],
  [
    "Voices",
    [
      ["⌘↵", "Make a take"],
      ["⌘S", "Save the voice"],
    ],
  ],
  ["A channel", [["⌘S", "Save the changes"]]],
  [
    "The player",
    [
      ["Space", "Play and pause"],
      ["← →", "One second back, forward (⇧: five)"],
      [", .", "One frame back, forward"],
      ["L", "Loop: start here, end here, stop"],
      ["M", "Sound off and on"],
      ["C", "Comment on this moment of the preview or the final"],
      ["⇧C", "Captions off and on"],
      ["⇧F", "Full screen"],
    ],
  ],
];

/** Every shortcut, by where it works. */
export function ShortcutList() {
  return (
    <div className="shortcut-groups">
      {SHORTCUTS.map(([group, rows]) => (
        <section key={group}>
          <h3>{group}</h3>
          <dl>
            {rows.map(([keys, what]) => (
              <div key={keys}>
                <dt>{what}</dt>
                <dd>
                  {keys.split(" ").map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  return (
    <Modal labelledBy="shortcuts" className="shortcuts" light onClose={onClose}>
      <div className="card-head">
        <h2 id="shortcuts">Keyboard shortcuts</h2>
        <div className="actions">
          <button
            type="button"
            className="btn ghost sm icon-only"
            aria-label="Close"
            onClick={onClose}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      </div>
      <ShortcutList />
    </Modal>
  );
}
