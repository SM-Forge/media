/**
 * V12-99: whether videos get the thumbnail step. Two releases, because Postgres
 * and the strict schemas refuse a value they do not know: this one reads what
 * the step stores and sets it aside; the next one turns this on, and `npm run
 * db:generate` then writes the migration (the enums of `db/schema.ts` follow it).
 * Not before the worker can make the images (#360) and the page show them (#361).
 */
export const THUMBNAIL_STEP: boolean = false;
