import { ApiError } from "./api.js";
import { Icon } from "./icons.js";

/** The loading and error states every page shares. */
export function QueryState({
  pending,
  error,
  retry,
}: {
  pending: boolean;
  error: Error | null;
  retry?: () => unknown;
}) {
  if (error)
    return (
      <div className="state">
        <span className="badge danger">
          <Icon name="alert" size={20} />
        </span>
        <p role="alert">
          Could not load:{" "}
          {error instanceof ApiError
            ? error.message
            : "the Studio did not answer"}
        </p>
        {retry && (
          <div className="actions">
            <button type="button" className="btn" onClick={() => void retry()}>
              Try again
            </button>
          </div>
        )}
      </div>
    );
  if (pending)
    return (
      <div className="skeleton" aria-busy="true">
        <span className="sr-only">Loading…</span>
        <i />
        <i />
        <i />
      </div>
    );
  return null;
}
