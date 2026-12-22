import { ApiError } from "./api.js";

/** The loading and error states every page shares. */
export function QueryState({
  pending,
  error,
}: {
  pending: boolean;
  error: Error | null;
}) {
  if (error)
    return (
      <p role="alert" className="error">
        Could not load:{" "}
        {error instanceof ApiError
          ? error.message
          : "the Studio did not answer"}
      </p>
    );
  if (pending) return <p aria-busy="true">Loading…</p>;
  return null;
}
