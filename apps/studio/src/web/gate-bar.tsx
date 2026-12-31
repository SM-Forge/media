import { useState, type ReactNode } from "react";
import { Problems } from "./channel-form.js";
import type { Act } from "./gate.js";
import { Icon, type IconName } from "./icons.js";
import { Modal } from "./ui.js";

// The bar under a step on a computer, and the question before a rejection:
// for every step (review.tsx) and for the thumbnail (thumbnail.tsx).

export function Bar({
  icon,
  note,
  error = null,
  children,
}: {
  icon: IconName;
  note: string;
  error?: Error | null;
  children?: ReactNode;
}) {
  return (
    <div className="gatebar">
      <div className="gate-note">
        {error ? (
          <Problems error={error} />
        ) : (
          <p>
            <Icon name={icon} size={14} />
            {note}
          </p>
        )}
      </div>
      <div className="gate-acts">{children}</div>
    </div>
  );
}

export function Reject({
  act,
  failed,
  hint,
  onClose,
}: {
  act: Act;
  /** Its step did not work: the owner gives up on it, rather than refuses it. */
  failed: boolean;
  /** Something milder that may be what they want. */
  hint?: string;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  return (
    <Modal labelledBy="reject" className="reject" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          act.mutate({ action: "reject", reason: reason.trim() || null });
        }}
      >
        <div className="modal-body">
          <h2 id="reject">
            {failed ? "Discard this video?" : "Reject this video?"}
          </h2>
          <p>
            It stops here for good
            {failed && " and is listed as rejected"}. Its steps stay readable,
            and you can start a new video on the same topic.
          </p>
          {hint && <p>{hint}</p>}
          <label className="field prose">
            <span>Reason (optional)</span>
            <input
              name="reason"
              data-autofocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <Problems error={act.error} />
        </div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn danger-solid"
            disabled={act.isPending}
          >
            {failed ? "Yes, discard it" : "Yes, reject it"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
