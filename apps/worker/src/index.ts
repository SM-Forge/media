import { DEFAULT_AGENT_ORDER, type AgentId } from "@media/agents";

export {
  WORKER_RUNTIMES,
  loadConfig,
  resolveRuntime,
  type WorkerConfig,
  type WorkerRuntime,
} from "./config.js";
export {
  JobFailure,
  noopHandlers,
  type HandlerRegistry,
  type JobContext,
  type JobHandler,
} from "./handlers.js";
export {
  measured,
  runAgent,
  withLastFailure,
  type RunReport,
  type Runners,
} from "./agent.js";
export {
  Awake,
  AWAKE_AFTER_JOB_MS,
  caffeinate,
  MAX_AWAKE_MS,
  type Hold,
} from "./awake.js";
export { inJob, jsonLog, silentLog, type Log } from "./log.js";
export { researchPrompt } from "./prompts/research.js";
export { createHandlers } from "./registry.js";
export { trendPrompt } from "./prompts/trends.js";
export {
  MAX_CANDIDATES,
  TREND_SCAN_TIMEOUT_MS,
  interleave,
  trendScanHandler,
  type TrendDeps,
} from "./trends/scan.js";
export {
  GITHUB_WINDOW_DAYS,
  PER_SOURCE,
  RECENT_DAYS,
  SourceSkipped,
  fetchSource,
  type SourceDeps,
} from "./trends/sources.js";
export { decode, parseFeed, type FeedItem } from "./trends/feed.js";
export {
  MAX_SOURCE_BYTES,
  SOURCE_TIMEOUT_MS,
  SourceError,
  USER_AGENT,
  getJson,
  getText,
  type Fetch,
} from "./trends/http.js";
export { RESEARCH_TIMEOUT_MS, researchHandler } from "./research.js";
export { scriptPrompt, scriptReview } from "./prompts/script.js";
export { SCRIPT_TIMEOUT_MS, scriptHandler } from "./script.js";
export {
  storyboardCorrection,
  storyboardPrompt,
  type BoardSheet,
  type VisualPicture,
} from "./prompts/storyboard.js";
export {
  changesPrompt,
  correctionPrompt,
  drawingPrompt,
} from "./prompts/drawing.js";
export {
  DRAWING_BAR,
  DRAWING_SHEET,
  DRAWING_TIMEOUT_MS,
  drawingHandler,
  withDrawings,
  type DrawingCount,
  type DrawingReport,
  type DrawingTools,
  type DrawingCorrection,
  type DrawingRun,
  correctDrawing,
  DRAWING_CORRECTIONS,
} from "./drawing.js";
export {
  STORYBOARD_RUNS,
  STORYBOARD_TIMEOUT_MS,
  storyboardHandler,
} from "./storyboard.js";
export { boardSheets, visualPictures } from "./storyboard-pictures.js";
export { NoLanesError, StudioClient, StudioError } from "./studio-client.js";
export { sentenceLines, type VoiceTools } from "./speak.js";
export { voiceHandler, voiceTestHandler } from "./voice.js";
export {
  beatAddMs,
  BEAT_MS,
  beatFilter,
  beatPoints,
  fitSpeed,
  insertBeats,
  MAX_SPEED,
  MIN_SPEED,
  shiftWords,
  wordsPerMinute,
  type BeatPoint,
  type SpokenTake,
} from "./audio/pace.js";
export { gpuCheck, type GpuReport } from "./audio/gpu.js";
export {
  LIP_LEAD_MS,
  REST_MIN_MS,
  REST_OPEN_LEAD_MS,
  leadCues,
  lipSync,
  parseRhubarb,
  restInPauses,
} from "./audio/rhubarb.js";
export { finalHandler, type FinalReport, type FinalTools } from "./final.js";
export { previewHandler, type PreviewTools } from "./preview.js";
export {
  SOUNDS_PROJECT,
  soundLibrary,
  type Candidate,
  type SoundLibrary,
  type SoundTools,
} from "./sounds/library.js";
export {
  APART_MS,
  movements,
  pickMovements,
  type Movement,
} from "./sounds/movement.js";
export {
  ChoiceAnswer,
  MomentsAnswer,
  mostMoments,
  readMoments,
  secondSearch,
  type Moment,
} from "./sounds/moments.js";
export { chosenFor } from "./sounds/place.js";
export { choicePrompt, momentsPrompt } from "./prompts/sounds.js";
export { mixed, mixTrack } from "./audio/mix.js";
export {
  chromeModeFor,
  FRAME_TIMEOUT_MS,
  browsersFor,
  filmParts,
  remotionRender,
  remotionStill,
  remotionStills,
  remotionThumbnails,
  type Render,
  type RenderRequest,
  type Still,
  type StillRequest,
  type Stills,
  type ThumbnailRequest,
  type Thumbnails,
  type StillsRequest,
} from "./render.js";
export { PartWatch, stopwatch, type RenderTimes } from "./render-times.js";
export {
  COVER,
  coverProps,
  pngSize,
  PUBLISH_TIMEOUT_MS,
  publishPackHandler,
} from "./publish.js";
export { publishPrompt } from "./prompts/publish.js";
export { zip, type ZipEntry } from "./zip.js";
export {
  analyseReference,
  CHANGE_THRESHOLD,
  CUT_THRESHOLD,
  parseSceneChanges,
  SHEET,
  SHEET_SECONDS,
  shotStats,
  speechStats,
  type ReferenceAnalysis,
} from "./style/analyse.js";
export {
  parseStyleArgs,
  runStyleCommand,
  STYLE_USAGE,
  type StyleArgs,
} from "./style/command.js";
export {
  generateStyle,
  STYLE_TIMEOUT_MS,
  type StyleResult,
} from "./style/generate.js";
export { styleHandler } from "./style/job.js";
export { PIPELINE_SPECS, stylePrompt } from "./style/prompt.js";
export { checkMp4, moovFirst, mp4Issues, type Probe } from "./audio/mp4.js";
export {
  checkVoice,
  kokoro,
  kokoroLanguage,
  VOICE_PROJECT,
  type Speaker,
} from "./audio/kokoro.js";
export {
  atempo,
  CLONE_PROJECT,
  cloneConvert,
  cloneReference,
  cloneSpeak,
  FRENCH_RESPELLINGS,
  cloneDelivery,
  sayWords,
  respell,
  toWav,
} from "./audio/chatterbox.js";
export { GAP_DB, measureTake, parseMeasure } from "./audio/measure.js";
export {
  GAP_CUT_S,
  LOUDNORM,
  POLISH_FILTERS,
  polishFilters,
  raise,
  parseLoudnorm,
  polish,
  secondPassFilter,
} from "./audio/polish.js";
export { runTool, toolEnv } from "./audio/tools.js";
export {
  alignToScript,
  outOfSilences,
  transcribe,
  transcript,
  whisperWords,
} from "./audio/words.js";
export {
  DEFAULT_USAGE_LIMIT_PAUSE_MS,
  Worker,
  type RunOutcome,
} from "./worker.js";

export function defaultAgentOrder(): readonly AgentId[] {
  return DEFAULT_AGENT_ORDER;
}
export { guessedWords } from "@media/scenes";
export {
  THUMBNAIL_RUNS,
  THUMBNAIL_TIMEOUT_MS,
  ThumbnailAnswer,
  thumbnailHandler,
  type ThumbnailReport,
  type ThumbnailTools,
} from "./thumbnail.js";
export { unreadable } from "./checks/thumbnail.js";
export { thumbnailCorrection, thumbnailPrompt } from "./prompts/thumbnail.js";
