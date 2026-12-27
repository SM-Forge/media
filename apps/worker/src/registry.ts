import type { Runners } from "./agent.js";
import { drawingHandler, type DrawingTools } from "./drawing.js";
import type { HandlerRegistry } from "./handlers.js";
import { researchHandler } from "./research.js";
import { scriptHandler } from "./script.js";
import { storyboardHandler } from "./storyboard.js";
import { finalHandler, type FinalTools } from "./final.js";
import { previewHandler, type PreviewTools } from "./preview.js";
import { publishPackHandler } from "./publish.js";
import type { Still } from "./render.js";
import { trendScanHandler, type TrendDeps } from "./trends/scan.js";
import type { VoiceTools } from "./speak.js";
import { styleHandler } from "./style/job.js";
import type { VisualTools } from "./visuals/collect.js";
import { thumbnailHandler, type ThumbnailTools } from "./thumbnail.js";
import { voiceHandler, voiceTestHandler } from "./voice.js";

/** The production handlers; each pipeline task adds its job kind here (V1-14 onwards). */
export function createHandlers(
  runners: Runners,
  voice?: VoiceTools,
  final?: FinalTools,
  still?: Still,
  trends?: TrendDeps,
  visuals?: VisualTools,
  drawing?: DrawingTools,
  sounds?: PreviewTools,
  thumbnail?: ThumbnailTools,
): HandlerRegistry {
  return {
    research: researchHandler(runners, visuals),
    script: scriptHandler(runners),
    storyboard: storyboardHandler(runners, drawing),
    preview: previewHandler(runners, sounds),
    ...(drawing ? { drawing: drawingHandler(runners, drawing) } : {}),
    ...(voice
      ? {
          voice: voiceHandler(voice),
          voice_test: voiceTestHandler(voice),
          style: styleHandler(runners, voice),
        }
      : {}),
    ...(final
      ? { final: finalHandler(final), pictures: finalHandler(final) }
      : {}),
    ...(still ? { publish_pack: publishPackHandler(runners, still) } : {}),
    ...(thumbnail ? { thumbnail: thumbnailHandler(runners, thumbnail) } : {}),
    ...(trends ? { trend_scan: trendScanHandler(runners, trends) } : {}),
  };
}
