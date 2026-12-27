import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { ApiError, useApi } from "./api.js";
import { EmptyState, PageHead } from "./ui.js";

// A channel can be deleted (V12-93) while an address, a saved view or an open
// tab still names it.

export const isGone = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 404;

/** The page of a channel that is not there. */
export function ChannelGone({ title }: { title: string }) {
  return (
    <section>
      <PageHead title={title} />
      <EmptyState
        icon="broadcast"
        title="There is no such channel."
        action={
          <Link className="btn primary" to="/channels">
            All channels
          </Link>
        }
      >
        It was deleted, or the address is wrong.
      </EmptyState>
    </section>
  );
}

/** Takes a channel that is gone out of the address, so that the page shows all of them. */
export function useGoneChannel(channelId: string | undefined): void {
  const api = useApi();
  const navigate = useNavigate();
  const channels = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  const missing =
    channelId !== undefined &&
    channels.isSuccess &&
    !channels.data.some((c) => c.id === channelId);
  // The list may be older than the channel: only the Studio knows.
  const { error } = useQuery({
    queryKey: ["channel", channelId],
    queryFn: () => api.channel(channelId!),
    enabled: missing,
    retry: false,
  });
  const gone = missing && isGone(error);
  useEffect(() => {
    if (gone)
      void navigate({
        to: ".",
        search: (was: Record<string, unknown>) => ({
          ...was,
          channel: undefined,
        }),
        replace: true,
      });
  }, [gone, navigate]);
}
