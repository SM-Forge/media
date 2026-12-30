import { z } from "zod";
import { PlatformError, type SignInChoice, type Who } from "../platform.js";
import { isOk, read, request, retryAt, type Fetch } from "./http.js";

const access = z.object({
  key: z.string().min(1),
  organizationId: z.string().min(1),
});
export function bufferAccess(secret: string) {
  try {
    return access.parse(JSON.parse(secret));
  } catch {
    throw new PlatformError("tiktok", "sign_in");
  }
}

const channel = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  service: z.string(),
  avatar: z.string().nullish(),
  isDisconnected: z.boolean(),
  isLocked: z.boolean(),
});
const envelope = z.object({
  errors: z
    .array(
      z.object({
        extensions: z
          .object({
            code: z.string(),
            retryAfterSeconds: z.number().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
  data: z.record(z.string(), z.unknown()).nullish(),
});

const typed = z.object({
  __typename: z.string(),
  usageLimit: z.object({ resetsAt: z.coerce.date().nullish() }).nullish(),
});

// Buffer sends a separate field for each window. Fetch joins them with commas.
export function monthlyAllowance(headers: Headers, now: number) {
  const window = headers
    .get("ratelimit")
    ?.split(",")
    .find((s) => s.trim().startsWith('"30d"'));
  const left = window?.match(/;\s*r=(\d+)/)?.[1];
  const seconds = window?.match(/;\s*t=(\d+)/)?.[1];
  return left && seconds
    ? { left: Number(left), reset: new Date(now + Number(seconds) * 1000) }
    : null;
}

function problem(code: string | undefined, retry: Date | null) {
  switch (code) {
    case "UNAUTHORIZED":
    case "UNAUTHENTICATED":
      return new PlatformError("tiktok", "sign_in");
    case "FORBIDDEN":
    case "INSUFFICIENT_SCOPE":
      return new PlatformError("tiktok", "refused");
    case "NOT_FOUND":
      return new PlatformError("tiktok", "account_refused");
    case "RATE_LIMIT_EXCEEDED":
    case "LimitReachedError":
      return new PlatformError("tiktok", "limit", retry);
    case "InvalidInputError":
      return new PlatformError("tiktok", "refused");
    default:
      return new PlatformError("tiktok", "no_answer");
  }
}

/** What Buffer said, as its code or the type of its answer. Never its words. */
export class BufferRefusal extends PlatformError {
  constructor(
    readonly code: string | undefined,
    retry: Date | null,
  ) {
    const its = problem(code, retry);
    super("tiktok", its.problem, its.retryAt);
  }
}

export class BufferClient {
  constructor(
    private readonly fetchImpl: Fetch,
    private readonly now: () => number,
  ) {}

  async query<T extends z.ZodType>(
    key: string,
    query: string,
    variables: Record<string, unknown>,
    schema: T,
    signal?: AbortSignal,
  ) {
    const answer = await request(this.fetchImpl, "tiktok", {
      url: "https://api.buffer.com",
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query, variables }),
      signal,
    });
    const now = this.now();
    const allowance = monthlyAllowance(answer.headers, now);
    const retry = allowance?.left === 0 ? allowance.reset : null;
    if (answer.status === 429)
      throw new PlatformError(
        "tiktok",
        "limit",
        retryAt(answer, now, retry ? retry.getTime() - now : 900000),
      );
    if (answer.status === 401) throw problem("UNAUTHORIZED", null);
    if (answer.status === 403) throw new BufferRefusal("FORBIDDEN", null);
    if (!isOk(answer)) throw problem(undefined, null);
    const { errors, data } = read("tiktok", envelope, answer.body);
    if (errors?.length) {
      const ext = errors[0]!.extensions;
      throw new BufferRefusal(
        ext?.code,
        ext?.retryAfterSeconds
          ? new Date(now + ext.retryAfterSeconds * 1000)
          : retry,
      );
    }
    for (const result of Object.values(data ?? {})) {
      const type = typed.safeParse(result);
      if (type.success && type.data.__typename.endsWith("Error"))
        throw new BufferRefusal(
          type.data.__typename,
          type.data.usageLimit?.resetsAt ?? retry,
        );
    }
    return { data: read("tiktok", schema, data), allowance };
  }

  private async channels(
    key: string,
    organizationId: string,
    signal?: AbortSignal,
  ) {
    const { data } = await this.query(
      key,
      `query Channels($organizationId: OrganizationId!) {
      channels(input:{organizationId:$organizationId}) { id service name avatar isDisconnected isLocked }
    }`,
      { organizationId },
      z.object({ channels: z.array(channel) }),
      signal,
    );
    if (
      data.channels.some((c) =>
        [c.name, c.id, c.avatar].some((value) => value?.includes(key)),
      )
    )
      throw problem(undefined, null);
    return data.channels.filter(
      (c) => c.service === "tiktok" && !c.isDisconnected && !c.isLocked,
    );
  }

  async account({ secret, externalId, signal }: Who) {
    const { key, organizationId } = bufferAccess(secret);
    const channels = await this.channels(key, organizationId, signal).catch(
      (error: unknown) => {
        if (error instanceof PlatformError && error.problem === "refused")
          throw new PlatformError("tiktok", "sign_in");
        throw error;
      },
    );
    const match = channels.find((c) => c.id === externalId);
    if (!match) throw new PlatformError("tiktok", "account_refused");
    return {
      name: match.name,
      followers: null,
      pictureUrl: match.avatar ?? null,
      endsAt: null,
    };
  }

  async choices(key: string, signal: AbortSignal) {
    const { data } = await this.query(
      key,
      "query Organizations { account { organizations { id } } }",
      {},
      z.object({
        account: z.object({
          organizations: z.array(z.object({ id: z.string().min(1) })),
        }),
      }),
      signal,
    );
    const choices: SignInChoice[] = [];
    for (const { id: organizationId } of data.account.organizations) {
      const channels = await this.channels(key, organizationId, signal);
      if (!channels.length) continue;
      await this.checkReads(
        key,
        organizationId,
        channels.map((c) => c.id),
        signal,
      );
      for (const { name, id, avatar } of channels) {
        choices.push({
          pictureUrl: avatar ?? null,
          name,
          accounts: {
            tiktok: {
              externalId: id,
              name,
              secret: JSON.stringify({ key, organizationId }),
              endsAt: null,
            },
          },
          missing: {},
        });
      }
    }
    return choices;
  }

  private async checkReads(
    key: string,
    organizationId: string,
    channelIds: string[],
    signal: AbortSignal,
  ) {
    const end = this.now();
    const metrics = z.array(z.object({ type: z.string() }));
    const node = z.object({
      metrics: metrics.nullable(),
      assets: z.array(z.object({ id: z.string().nullable() })),
    });
    const { data } = await this.query(
      key,
      `query Metrics($input: PostsInput!, $window: AggregatedPostMetricsInput!) {
      aggregatedPostMetrics(input:$window) { metrics { type } }
      posts(input:$input,first:1) { edges { node { metrics { type } assets { id } } } }
    }`,
      {
        window: {
          organizationId,
          channelIds,
          startDateTime: new Date(end - 3 * 86400000).toISOString(),
          endDateTime: new Date(end).toISOString(),
        },
        input: { organizationId, filter: { channelIds, status: ["sent"] } },
      },
      z.object({
        aggregatedPostMetrics: z.object({ metrics }),
        posts: z.object({ edges: z.array(z.object({ node })) }),
      }),
      signal,
    );
    // The assets query needs an actual id. A new account may have none.
    const id = data.posts.edges[0]?.node.assets.find((a) => a.id)?.id;
    if (id)
      await this.query(
        key,
        `query Assets($input: AssetsInput!) {
      assets(input:$input) { edges { node { id } } }
    }`,
        { input: { organizationId, ids: [id] } },
        z.object({ assets: z.object({ edges: z.array(z.unknown()) }) }),
        signal,
      );
  }
}
