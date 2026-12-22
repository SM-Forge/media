import { randomBytes } from "node:crypto";
import { inject } from "vitest";
import { ObjectStore } from "../../src/storage/object-store.js";
import { S3_TEST_CREDENTIALS } from "../setup/services.js";

/** A store on its own new bucket, so tests never share objects. */
export async function freshStore(): Promise<ObjectStore> {
  const store = new ObjectStore({
    endpoint: inject("s3Endpoint"),
    bucket: `t-${randomBytes(6).toString("hex")}`,
    ...S3_TEST_CREDENTIALS,
  });
  await store.setup();
  return store;
}
