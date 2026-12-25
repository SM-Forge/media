import {
  isDrawing,
  StoryboardOutput,
  type LibraryItemInput,
} from "@media/schema";
import { recordEvent } from "../activity/events.js";
import { libraryItem } from "../db/schema.js";
import type { InputContext } from "./inputs.js";
import type { Tx } from "./steps.js";

/** The drawings of a storyboard as items of the channel's library (FR-SB-6, FR-LIB-2). */
function drawingItems(
  video: { id: string; channelId: string; title: string },
  { version, output }: { version: number; output: unknown },
): LibraryItemInput[] {
  const plan = StoryboardOutput.safeParse(output).data?.plan;
  return (plan?.scenes ?? []).flatMap((s): LibraryItemInput[] => {
    const props = s.props as { brief?: string; drawing?: unknown };
    if (!isDrawing(s.scene) || !props.drawing) return [];
    return [
      {
        scope: "channel",
        channelId: video.channelId,
        kind: "drawing",
        key: `drawing-${video.id.slice(0, 8)}-${s.id}`,
        version,
        meta: {
          video: video.title,
          scene: s.scene,
          props: s.props,
          durationMs: s.durationMs,
          ...(plan!.look && { look: plan!.look, side: s.side }),
        },
        assetId: null,
        licence: "own",
        source: "agent",
      },
    ];
  });
}

/**
 * Once the owner approves the finished video, its drawings join the channel's
 * library. Those that are there already stay as they are.
 */
export async function keepDrawings(
  tx: Tx,
  video: { id: string; channelId: string; title: string },
  approved: InputContext["approved"],
): Promise<void> {
  if (!approved.storyboard) return;
  const items = drawingItems(video, approved.storyboard);
  if (items.length === 0) return;
  const added = await tx
    .insert(libraryItem)
    .values(items)
    .onConflictDoNothing()
    .returning({ key: libraryItem.key, version: libraryItem.version });
  for (const { key, version } of added)
    await recordEvent(tx, {
      type: "library_item_added",
      actor: "system",
      channelId: video.channelId,
      data: { name: `drawing ${key}@${version}` },
    });
}
