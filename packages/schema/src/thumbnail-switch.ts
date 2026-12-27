/**
 * V12-99: whether videos get the thumbnail step. The release before this one
 * reads what the step stores and sets it aside, so going back one version works
 * (ADR-M19). The enums of `db/schema.ts` follow it. It can go once no version
 * without the step can come back.
 */
export const THUMBNAIL_STEP: boolean = true;
