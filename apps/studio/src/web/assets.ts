import { useQuery } from "@tanstack/react-query";
import { useApi } from "./api.js";

const MINUTE = 60_000;

/**
 * Where a stored file plays from. Presigned URLs live 15 min (TRD §9). A new
 * one makes a player load its file again, so it is asked for only when the old
 * one is about to expire, or by `renew` when the player could not read it.
 */
export function useAssetUrl(id: string | undefined) {
  const api = useApi();
  const url = useQuery({
    queryKey: ["asset-url", id],
    queryFn: () => api.assetUrl(id!),
    enabled: id !== undefined,
    staleTime: 10 * MINUTE,
    refetchOnWindowFocus: false,
  });
  const { data, error, dataUpdatedAt, refetch } = url;
  return {
    data,
    error,
    /** Once a minute at most: a file that is gone stays gone. */
    renew: () => {
      if (Date.now() - dataUpdatedAt > MINUTE) void refetch();
    },
  };
}
