import { useId, type ReactNode } from "react";
import { Icon } from "./icons.js";
import { Modal } from "./ui.js";

/**
 * A panel for one task: on a phone it comes up from the bottom, on a computer
 * it is an ordinary dialog. The title and the buttons stay, the content
 * scrolls. `Modal` keeps the focus inside, gives it back, and closes on Escape.
 */
export function Sheet({
  title,
  actions,
  className = "",
  light = true,
  onClose,
  children,
}: {
  title: ReactNode;
  /** The row of buttons at the bottom; the main one last. */
  actions?: ReactNode;
  className?: string;
  /** A tap outside closes it: off where that would lose typed text. */
  light?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Modal
      labelledBy={id}
      className={`sheet ${className}`}
      light={light}
      onClose={onClose}
    >
      <div className="card-head">
        <h2 id={id}>{title}</h2>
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
      <div className="modal-body">{children}</div>
      {actions && <div className="modal-foot">{actions}</div>}
    </Modal>
  );
}
