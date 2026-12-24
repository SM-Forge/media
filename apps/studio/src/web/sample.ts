import { useQuery } from "@tanstack/react-query";
import { useApi } from "./api.js";

/** What is really set up, and whether the sample workspace is there (FR-UI-7). */
export function useSetup() {
  const api = useApi();
  return useQuery({
    queryKey: ["setup"],
    queryFn: api.setup,
    refetchInterval: 30_000,
  });
}

/** Whether the channel is of the sample workspace: nothing runs, and it has no files. */
export function useIsSample(channelId: string | undefined): boolean {
  const api = useApi();
  const { data } = useQuery({
    queryKey: ["channels", "all"],
    queryFn: () => api.channels({ archived: true }),
  });
  return data?.find((c) => c.id === channelId)?.sample ?? false;
}
