import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

// Buffer as its guides and its schema describe it (ADR-M33, read 2026-12-30), on
// a local server. Nothing here calls Buffer. Where the documents are silent it
// does the worst they allow: an error quotes the key and the link, and a
// draft that is sent twice while nobody looks would be out twice.

type Status =
  "draft" | "needs_approval" | "scheduled" | "sending" | "sent" | "error";
interface Asset {
  id: string;
  organization: string;
  readyAt: number;
  bad: boolean;
}
export interface BufferPost {
  id: string;
  organization: string;
  channelId: string;
  status: Status;
  createdAt: number;
  text: string;
  isAiGenerated: boolean;
  schedulingType: string;
  assetId: string;
  thumbnailOffset: number | null;
  /** When TikTok has it, once it was told to go out. */
  sentAt: number | null;
  error: string | null;
  externalLink: string | null;
}
interface PostInput {
  id: string;
  channelId: string;
  saveToDraft?: boolean;
  mode?: string;
  schedulingType?: string;
  text?: string;
  metadata?: { tiktok?: { isAiGenerated?: boolean } };
  assets?: {
    video: { id: string; metadata?: { thumbnailOffset?: number } };
  }[];
}
interface Call {
  /** The name of the operation, or `Upload`. */
  name: string;
  query: string;
  variables: Record<string, unknown>;
  headers: IncomingMessage["headers"];
}
interface Reply {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}
/** `lose`: done, and the answer gets lost. `cut`: it never arrives. */
type Fault = "lose" | "cut" | Reply;

const failed = (code: string, message: string): Reply => ({
  body: { data: null, errors: [{ message, extensions: { code } }] },
});
/** One of the types a mutation answers with, in place of the post. */
export const typedError = (
  mutation: string,
  type: string,
  more: object = {},
): Reply => ({
  body: { data: { [mutation]: { __typename: type, message: "no", ...more } } },
});

export class FakeBuffer {
  now = Date.UTC(2027, 0, 6, 12);
  /** Each key, and the organization it belongs to. */
  readonly keys = new Map([
    ["key-one", "org-1"],
    ["key-two", "org-2"],
  ]);
  channels = [
    { id: "chan-1", organization: "org-1" },
    { id: "chan-2", organization: "org-2" },
    { id: "chan-3", organization: "org-1" },
  ];
  assets: Asset[] = [];
  posts: BufferPost[] = [];
  /** All that counts against the 1,000 requests, and the uploads. */
  readonly calls: Call[] = [];
  /** How long it takes to store a film, and TikTok to take a post. */
  storeMs = 0;
  sendMs = 0;
  /** What TikTok answers to the next posts. */
  networkSays: string | null = null;
  /** TikTok's own limit for the day. */
  atLimit = false;
  /** It says yes to `publishPostNow`, and the post stays a draft. */
  ignores = false;
  /** The list of posts does not show the new ones yet. */
  listBehind = false;
  /** What was deleted there, as it was. */
  readonly deleted: BufferPost[] = [];
  /** How often a post was told to go out. */
  sends = 0;
  /** Told of each call: before it is done, and before it is answered. */
  on: ((call: Call, when: "before" | "after") => Promise<void>) | null = null;
  private bad = false;
  private n = 100;
  private readonly faults: { name: string; fault: Fault }[] = [];

  next(name: string, fault: Fault): void {
    this.faults.push({ name, fault });
  }
  badFilm(): void {
    this.bad = true;
  }
  wait(ms: number): void {
    this.now += ms;
  }
  /** What counts against the allowance: uploads do not. */
  get requests(): Call[] {
    return this.calls.filter((c) => c.name !== "Upload");
  }
  /** What the public sees. */
  get online(): BufferPost[] {
    this.settle();
    return this.posts.filter((p) => p.status === "sent");
  }

  /** What happened there since the last time. */
  private settle(): void {
    for (const p of this.posts)
      if (p.status === "sending" && this.now >= p.sentAt!) {
        p.status = p.error ? "error" : "sent";
        if (!p.error)
          p.externalLink = `https://www.tiktok.com/@films1/video/7${p.id.slice(-3)}?utm_source=buffer&utm_medium=api`;
      }
  }

  handle(call: Call): Reply | "lose" {
    this.calls.push(call);
    const at = this.faults.findIndex((f) => f.name === call.name);
    const [told] = at < 0 ? [] : this.faults.splice(at, 1);
    if (told?.fault === "cut") return "lose";
    if (told && told.fault !== "lose") return told.fault;
    const reply = this.route(call);
    return told ? "lose" : reply;
  }

  private route(c: Call): Reply {
    this.settle();
    const key = c.headers.authorization?.replace("Bearer ", "") ?? "";
    const organization = this.keys.get(key);
    const quote = `${key} ${JSON.stringify(c.variables)}`;
    if (c.name === "Upload") {
      if (!organization) return { status: 401, body: { error: quote } };
      const { url, metadata } = c.variables as {
        url: string;
        metadata: { filename: string; organizationId: string };
      };
      if (!/^https:/.test(url) || !/\.mp4$/.test(metadata.filename))
        return { status: 400, body: { error: quote } };
      if (metadata.organizationId !== organization)
        return { status: 403, body: { error: quote } };
      const asset = {
        id: `asset-${this.n++}`,
        organization,
        readyAt: this.now + this.storeMs,
        bad: this.bad,
      };
      this.bad = false;
      this.assets.push(asset);
      const ready = !asset.bad && asset.readyAt <= this.now;
      return {
        status: ready ? 200 : 202,
        body: { id: asset.id, status: ready ? "ready" : "processing" },
      };
    }
    if (!organization) return failed("UNAUTHORIZED", quote);
    const input = c.variables.input as PostInput;
    const mine = (id: unknown) =>
      this.posts.find((p) => p.id === id && p.organization === organization);
    // GraphQL refuses a type that the answer cannot be.
    if (
      ["Publish", "Delete"].includes(c.name) &&
      c.query.includes("LimitReachedError")
    )
      return failed("GRAPHQL_VALIDATION_FAILED", quote);
    switch (c.name) {
      case "Channels":
        return this.data({
          channels: this.channels
            .filter((x) => x.organization === organization)
            .map(({ id }) => ({
              id,
              name: `films-${id}`,
              service: "tiktok",
              avatar: "https://buffer.example/avatar",
              isDisconnected: false,
              isLocked: false,
            })),
        });
      case "Film": {
        const { ids } = c.variables.assets as { ids: string[] };
        const { filter } = c.variables.posts as {
          filter: { channelIds: string[]; status: Status[] };
        };
        return this.data({
          assets: {
            edges: this.assets
              .filter(
                (a) => a.organization === organization && ids.includes(a.id),
              )
              .map((a) => ({ node: { id: a.id, status: this.statusOf(a) } })),
          },
          posts: {
            edges: this.posts
              .filter(
                (p) =>
                  !this.listBehind &&
                  p.organization === organization &&
                  filter.channelIds.includes(p.channelId) &&
                  filter.status.includes(p.status),
              )
              .toReversed()
              .slice(0, 20)
              .map((p) => ({ node: this.shown(p) })),
          },
        });
      }
      case "Numbers": {
        const { filter } = c.variables.input as {
          filter: { channelIds: string[] };
        };
        return this.data({
          posts: {
            edges: this.online
              .filter(
                (p) =>
                  p.organization === organization &&
                  filter.channelIds.includes(p.channelId),
              )
              .map((p) => ({
                node: {
                  id: p.id,
                  createdAt: new Date(p.createdAt).toISOString(),
                  externalLink: p.externalLink,
                  metricsUpdatedAt: new Date(this.now).toISOString(),
                  metrics: [{ type: "views", value: 12 }],
                },
              })),
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        });
      }
      case "Post":
      case "Ready": {
        const post = mine(c.variables.id);
        if (!post) return failed("NOT_FOUND", quote);
        return this.data({
          post: this.shown(post),
          ...(c.name === "Ready" && {
            dailyPostingLimits: [{ isAtLimit: this.atLimit }],
          }),
        });
      }
      case "Draft": {
        const video = input.assets?.[0]?.video;
        const asset = this.assets.find(
          (a) => a.id === video?.id && a.organization === organization,
        );
        const its = this.channels.some(
          (x) => x.id === input.channelId && x.organization === organization,
        );
        if (!its) return typedError("createPost", "UnauthorizedError");
        if (!asset || this.statusOf(asset) !== "ready")
          return typedError("createPost", "InvalidInputError");
        const post: BufferPost = {
          id: `p${this.n++}`,
          organization,
          channelId: input.channelId,
          // Any other way it would go out by itself.
          status: input.saveToDraft ? "draft" : "sent",
          createdAt: this.now,
          text: input.text ?? "",
          isAiGenerated: false,
          schedulingType: input.schedulingType!,
          assetId: asset.id,
          thumbnailOffset: video?.metadata?.thumbnailOffset ?? null,
          sentAt: null,
          error: null,
          externalLink: null,
        };
        this.posts.push(post);
        return this.done("createPost", post);
      }
      case "Edit": {
        const post = mine(input.id);
        if (!post) return typedError("editPost", "NotFoundError");
        if (post.status === "sending" || post.status === "sent")
          return typedError("editPost", "UnauthorizedError");
        if ((input.text ?? "").length > 2200)
          return typedError("editPost", "InvalidInputError");
        if (input.saveToDraft) post.status = "draft";
        post.text = input.text ?? post.text;
        post.isAiGenerated =
          input.metadata?.tiktok?.isAiGenerated ?? post.isAiGenerated;
        post.schedulingType = input.schedulingType ?? post.schedulingType;
        const video = input.assets?.[0]?.video;
        if (video) {
          post.assetId = video.id;
          post.thumbnailOffset = video.metadata?.thumbnailOffset ?? null;
        }
        return this.done("editPost", post);
      }
      case "Publish": {
        const post = mine(input.id);
        if (!post) return typedError("publishPostNow", "NotFoundError");
        if (post.status === "sending" || post.status === "sent")
          return typedError("publishPostNow", "UnauthorizedError");
        this.sends += 1;
        if (this.ignores) return this.done("publishPostNow", post);
        post.status = "sending";
        post.sentAt = this.now + this.sendMs;
        post.error = this.networkSays;
        return this.done("publishPostNow", post);
      }
      case "Delete": {
        const post = mine(input.id);
        if (!post) return failed("NOT_FOUND", quote);
        this.deleted.push(post);
        this.posts = this.posts.filter((p) => p !== post);
        return this.data({
          deletePost: { __typename: "DeletePostSuccess", id: post.id },
        });
      }
      default:
        throw new Error(`the fake Buffer does not know ${c.name}`);
    }
  }

  private statusOf(a: Asset) {
    if (a.readyAt > this.now) return "processing";
    return a.bad ? "failed" : "ready";
  }
  private shown(p: BufferPost) {
    return {
      ...p,
      error: p.error && p.status === "error" ? { message: p.error } : null,
      channel: {
        timezone: "Europe/Paris",
        externalLink: "https://www.tiktok.com/@films1",
      },
      assets: [{ id: p.assetId }],
    };
  }
  private data(data: object): Reply {
    return { body: { data } };
  }
  private done(mutation: string, post: BufferPost): Reply {
    return this.data({
      [mutation]: { __typename: "PostActionSuccess", post: this.shown(post) },
    });
  }
}

/** A Buffer on a port of its own. `fetch` leads its two real addresses there. */
export class FakeBufferServer {
  world = new FakeBuffer();
  private server: Server | undefined;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void (async () => {
        let body = "";
        for await (const chunk of req) body += String(chunk);
        const json = JSON.parse(body) as {
          query?: string;
          variables?: Record<string, unknown>;
        };
        const { world } = this;
        const call: Call = {
          name: json.query
            ? /(?:query|mutation) (\w+)/.exec(json.query)![1]!
            : "Upload",
          query: json.query ?? "",
          variables: json.variables ?? (json as Record<string, unknown>),
          headers: req.headers,
        };
        await world.on?.(call, "before");
        const reply = world.handle(call);
        await world.on?.(call, "after");
        if (reply === "lose") return void req.socket.destroy();
        const { status = 200, headers = {}, body: answer } = reply;
        res.writeHead(status, {
          "content-type": "application/json",
          ...headers,
        });
        res.end(JSON.stringify(answer));
      })();
    });
    await new Promise<void>((done) => {
      this.server!.listen(0, "127.0.0.1", done);
    });
  }
  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise((done) => this.server?.close(done));
  }

  readonly fetch: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (
      url !== "https://api.buffer.com" &&
      url !== "https://uploads.buffer.com/uploads/url"
    )
      return Promise.reject(new Error("a call to somewhere else"));
    const { port } = this.server!.address() as AddressInfo;
    return fetch(`http://127.0.0.1:${port}/`, init);
  };
}

export const BUFFER_ACCOUNT = {
  externalId: "chan-1",
  secret: JSON.stringify({ key: "key-one", organizationId: "org-1" }),
};
export const OTHER_BUFFER_ACCOUNT = {
  externalId: "chan-2",
  secret: JSON.stringify({ key: "key-two", organizationId: "org-2" }),
};
