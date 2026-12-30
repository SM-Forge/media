import { useQuery } from "@tanstack/react-query";
import { useApi } from "./api.js";

export function useChannelAccounts(channelId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: ["accounts", channelId],
    queryFn: () => api.accounts(channelId),
    refetchInterval: 60_000,
    enabled,
  }).data;
}
