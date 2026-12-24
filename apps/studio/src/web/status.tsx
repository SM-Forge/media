import { ApiError } from "./api.js";
import { Icon } from "./icons.js";
import { Skeleton, type Shape } from "./skeleton.js";

/** The loading and error states every page shares. */
export function QueryState({
  pending,
  error,
  retry,
  shape,
}: {
  pending: boolean;
  error: Error | null;
  retry?: () => unknown;
  /** What the content looks like, to show while it loads. */
  shape?: Shape;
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
  if (pending) return <Skeleton {...(shape ? { shape } : {})} />;
  return null;
}
