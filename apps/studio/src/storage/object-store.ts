import type { Readable } from "node:stream";
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectsCommand,
  GetBucketLifecycleConfigurationCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  paginateListObjectsV2,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

export interface StorageConfig {
  /** S3 API endpoint the Studio calls (R2, or MinIO before CP-1). */
  endpoint: string;
  /** Endpoint written into presigned URLs, when clients reach the store by another name (Compose). */
  publicEndpoint?: string | undefined;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
}

/** TRD §9: presigned URLs are valid for at most 15 min. */
export const PRESIGN_SECONDS = 15 * 60;

/** Days after which each expiring prefix is deleted by the bucket's lifecycle rules (TRD §9). */
export const LIFECYCLE_DAYS = { "ttl-14d/": 14, "ttl-60d/": 60 } as const;

/** One lifecycle rule, as `storage-check` reads it. */
export interface LifecycleRule {
  prefix: string;
  enabled: boolean;
  /** Days before objects under `prefix` are deleted; undefined when the rule deletes nothing. */
  days: number | undefined;
}

const httpStatus = (error: unknown) =>
  (error as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;

/**
 * The S3 API calls the Studio makes. Written against S3 only (path-style,
 * region `auto`), so R2 replaces MinIO with a configuration change (V1-28).
 * Only the Studio holds these credentials; clients get presigned URLs.
 */
export class ObjectStore {
  private readonly client: S3Client;
  private readonly signer: S3Client;
  private readonly streamWriter: S3Client;

  constructor(readonly config: StorageConfig) {
    const base = {
      region: config.region ?? "auto",
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    };
    this.client = new S3Client({ ...base, endpoint: config.endpoint });
    this.streamWriter = new S3Client({
      ...base,
      endpoint: config.endpoint,
      // Use a regular length-delimited PUT for streams, supported by R2.
      requestChecksumCalculation: "WHEN_REQUIRED",
    });
    this.signer = config.publicEndpoint
      ? new S3Client({ ...base, endpoint: config.publicEndpoint })
      : this.client;
  }

  presignPut(key: string, mime: string, bytes: number): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      ContentType: mime,
      ContentLength: bytes,
    });
    return getSignedUrl(this.signer, command, { expiresIn: PRESIGN_SECONDS });
  }

  /** With `download`, the browser saves the object under that name instead of opening it. */
  presignGet(key: string, download?: string): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      ...(download
        ? { ResponseContentDisposition: `attachment; filename="${download}"` }
        : {}),
    });
    return getSignedUrl(this.signer, command, { expiresIn: PRESIGN_SECONDS });
  }

  /** The object's size, or undefined when it does not exist. */
  async size(
    key: string,
    abortSignal?: AbortSignal,
  ): Promise<number | undefined> {
    try {
      const head = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
        { abortSignal },
      );
      return head.ContentLength;
    } catch (error) {
      if (
        (error as { $metadata?: { httpStatusCode?: number } }).$metadata
          ?.httpStatusCode === 404
      )
        return undefined;
      throw error;
    }
  }

  /** Streams an object (channel export). Throws when it does not exist. */
  async read(key: string): Promise<Readable> {
    const object = await this.client.send(
      new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
    );
    return object.Body as Readable;
  }

  /** Writes an object the Studio holds in memory (channel import). */
  async write(key: string, body: Uint8Array, mime: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: mime,
        ContentLength: body.byteLength,
      }),
    );
  }

  async *list(prefix: string, abortSignal: AbortSignal) {
    for await (const page of paginateListObjectsV2(
      { client: this.client, stopOnSameToken: true },
      { Bucket: this.config.bucket, Prefix: prefix },
      { abortSignal },
    )) {
      yield* page.Contents ?? [];
    }
  }

  async writeStream(
    key: string,
    body: Readable,
    bytes: number,
    abortSignal: AbortSignal,
  ): Promise<void> {
    await this.streamWriter.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: body,
        ContentType: "application/octet-stream",
        ContentLength: bytes,
      }),
      { abortSignal },
    );
  }

  /** Copies an object inside the bucket: its bytes never pass through the Studio (TC-6). */
  async copy(
    from: string,
    to: string,
    abortSignal?: AbortSignal,
  ): Promise<void> {
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.config.bucket,
        CopySource: `${this.config.bucket}/${from.split("/").map(encodeURIComponent).join("/")}`,
        Key: to,
      }),
      { abortSignal },
    );
  }

  /** Deletes objects; missing ones are not an error. Owner actions and backup retention (TRD §9). */
  async remove(keys: string[], abortSignal?: AbortSignal): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000);
      const result = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.config.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: true },
        }),
        { abortSignal },
      );
      if (result.Errors?.length)
        throw new Error(
          `could not delete ${result.Errors.length} object(s): ${result.Errors[0]?.Code}`,
        );
    }
  }

  /**
   * Creates the bucket if needed and sets the TTL lifecycle rules. Needs
   * bucket-admin rights: run by `node dist/main.js storage-setup` locally;
   * on R2 the owner may set the same rules in the dashboard (CP-1).
   */
  async setup(): Promise<void> {
    const Bucket = this.config.bucket;
    try {
      await this.client.send(new HeadBucketCommand({ Bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket }));
    }
    await this.client.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket,
        LifecycleConfiguration: {
          Rules: Object.entries(LIFECYCLE_DAYS).map(([prefix, days]) => ({
            ID: `expire-${prefix.replace("/", "")}`,
            Status: "Enabled",
            Filter: { Prefix: prefix },
            Expiration: { Days: days },
          })),
        },
      }),
    );
  }

  /**
   * The bucket's lifecycle rules; `unreadable` when the credentials may not
   * read them (a bucket-scoped R2 object token). No rule at all is an empty list.
   */
  async lifecycle(): Promise<LifecycleRule[] | "unreadable"> {
    try {
      const result = await this.client.send(
        new GetBucketLifecycleConfigurationCommand({
          Bucket: this.config.bucket,
        }),
      );
      return (result.Rules ?? []).map((rule) => ({
        prefix: rule.Filter?.Prefix ?? rule.Prefix ?? "",
        enabled: rule.Status === "Enabled",
        days: rule.Expiration?.Days,
      }));
    } catch (error) {
      if ((error as { name?: string }).name === "NoSuchLifecycleConfiguration")
        return [];
      if (httpStatus(error) === 403) return "unreadable";
      throw error;
    }
  }

  destroy(): void {
    this.client.destroy();
    this.streamWriter.destroy();
    if (this.signer !== this.client) this.signer.destroy();
  }
}
