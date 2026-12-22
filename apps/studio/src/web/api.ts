import {
  ChannelList,
  VideoList,
  type ChannelSummary,
  type Video,
} from "@media/schema";
import { createContext, useContext } from "react";

/** An API call that did not answer 2xx; `message` is the Studio's `error` text when it sent one. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** What the pages read from the Studio API. Every answer is validated with the shared Zod schemas. */
export interface StudioApi {
  channels(options?: { archived?: boolean }): Promise<ChannelSummary[]>;
  videos(channelId?: string): Promise<Video[]>;
}

interface Schema<T> {
  parse(value: unknown): T;
}

/** `baseUrl` is empty in the browser (same origin); tests point it at a real Studio. */
export function createApi(
  baseUrl = "",
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): StudioApi {
  async function get<T>(path: string, schema: Schema<T>): Promise<T> {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => undefined);
      const error =
        body && typeof body === "object" && "error" in body
          ? String(body.error)
          : `HTTP ${response.status}`;
      throw new ApiError(response.status, error);
    }
    return schema.parse(await response.json());
  }
  return {
    channels: (options) =>
      get(
        options?.archived ? "/api/channels?archived=true" : "/api/channels",
        ChannelList,
      ),
    videos: (channelId) =>
      get(
        channelId
          ? `/api/videos?channelId=${encodeURIComponent(channelId)}`
          : "/api/videos",
        VideoList,
      ),
  };
}

export const ApiContext = createContext<StudioApi | undefined>(undefined);

export function useApi(): StudioApi {
  const api = useContext(ApiContext);
  if (!api) throw new Error("useApi needs an <ApiContext.Provider>");
  return api;
}
