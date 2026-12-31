import { useState, type ReactNode } from "react";
import { Icon } from "./icons.js";
import { useFolds } from "./phone.js";
import { useRemembered } from "./player.js";
import { Sheet } from "./sheet.js";

// The panels at the sides of a page in three parts (PRD FR-UI-13). On a
// computer they stand beside the page and stay as the owner left them. Where
// the window has no room for them they open over the page, one at a time, and
// are closed when a page opens. A phone has neither.

export type Side = "left" | "right";

/**
 * `keys`: under which names a computer remembers them. `page`: what is on
 * screen; a panel that is open over the page closes when that changes.
 */
export function useSidePanels(keys: Record<Side, string>, page: string) {
  const folds = useFolds();
  const [left, toggleLeft] = useRemembered(keys.left, true);
  const [right, toggleRight] = useRemembered(keys.right, true);
  const [opened, setOpened] = useState<{ side: Side; page: string } | null>(
    null,
  );
  if (opened && (!folds || opened.page !== page)) setOpened(null);
  const over = opened?.side ?? null;
  const toggleOver = (side: Side) => () =>
    setOpened(over === side ? null : { side, page });
  return {
    folds,
    /** The one that lies over the page now. */
    over,
    close: () => setOpened(null),
    open: folds
      ? { left: over === "left", right: over === "right" }
      : { left, right },
    toggle: folds
      ? { left: toggleOver("left"), right: toggleOver("right") }
      : { left: toggleLeft, right: toggleRight },
  };
}

export type SidePanels = ReturnType<typeof useSidePanels>;

/** Opens and closes a panel. Where panels fold it says its name: nothing else tells what is in there. */
export function PanelButton({
  panels,
  side,
  name,
  hint,
}: {
  panels: SidePanels;
  side: Side;
  name: string;
  /** What a computer says about it, with its key. */
  hint: string;
}) {
  return (
    <button
      type="button"
      className={panels.folds ? "btn" : "btn ghost sm icon-only"}
      aria-label={name}
      aria-pressed={panels.open[side]}
      title={hint}
      onClick={panels.toggle[side]}
    >
      <Icon name={side === "left" ? "panelLeft" : "panelRight"} />
      {panels.folds && name}
    </button>
  );
}

/**
 * The open panel over the page. It goes last into the `.stage-rest` it lies
 * over: all of the page under its head, so that nobody approves what the panel
 * hides, while the buttons in the head stay in reach.
 */
export function PanelOver({
  panels,
  left,
  right,
}: {
  panels: SidePanels;
  left: { name: string; content: ReactNode };
  right: { name: string; content: ReactNode };
}) {
  if (!panels.over) return null;
  const { name, content } = panels.over === "left" ? left : right;
  return (
    <Sheet
      // The other one is another panel, with a focus of its own.
      key={panels.over}
      title={name}
      className={panels.over}
      panel
      onClose={panels.close}
    >
      {content}
    </Sheet>
  );
}
