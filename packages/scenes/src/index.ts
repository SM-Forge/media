// The Remotion scene library (TRD §4.4): global scope, code, versioned.
export {
  ACCENT_SERIF,
  ACCENT_SERIF_CSS,
  UPRIGHT_SERIF,
  BrandProvider,
  DEFAULT_BRAND_KIT,
  fade,
  toBrand,
  useBrand,
  type Brand,
} from "./brand.js";
export {
  catalogueForAgent,
  completeProps,
  currentScenes,
  refOf,
  resolveScene,
  sceneByRef,
  SCENES,
  type CatalogueEntry,
} from "./catalogue.js";
export {
  Avatar,
  AvatarProvider,
  eyeOpenness,
  SceneStart,
  useAvatar,
  type AvatarState,
} from "./avatar/avatar.js";
export { cuesFromWords, mouthAt } from "./avatar/mouth.js";
export { parseSceneRef, sceneRef, type SceneRef } from "./ref.js";
export { SHARED_PROPS } from "./signature.js";
export { defineScene, type SceneDefinition } from "./scene.js";
export { ICON_PATHS } from "./scenes/icon-callout.js";
export { LOGO_SLUGS, LOGOS, type LogoSlug } from "./logos.js";
export { contrast } from "./colour.js";
export { logoColour } from "./scenes/logo-callout.js";
export { alreadyShown, captionGroups } from "./look-captions.js";
export { brandTone, toneFor, type Tone } from "./looks.js";
export { cueTime } from "./time.js";
export { OVERLAP_MS, transitions } from "./transitions.js";
export { drawingRests } from "./drawing-player.js";
export { EXAMPLE_DRAWING } from "./example-drawing.js";
export { countTo } from "./scenes/big-number-2.js";
export { sourceLine, type SceneVisual } from "./visuals.js";
export { terminalTimeline } from "./scenes/terminal.js";
export {
  FULL_LAYOUT,
  layoutFor,
  LayoutProvider,
  PRESENTER_CAPTION_BOTTOM,
  PRESENTER_HEIGHT,
  PRESENTER_LAYOUT,
} from "./layout.js";
export {
  CAPTION_MAX_PX,
  CAPTION_MIN_PX,
  Captions,
  captionAt,
  captionFontSize,
  HEADLINE_BAND,
  headlineAt,
  headlineFontSize,
  headlinePhrases,
  sectionLabel,
} from "./captions.js";
export {
  StoryboardVideo,
  frameAt,
  storyboardFrames,
  type StoryboardVideoProps,
} from "./storyboard-video.js";
export { ReportedVideo, type ReportedVideoProps } from "./reported-video.js";
export {
  readTextsLine,
  shownTexts,
  TEXTS_EVERY,
  textsLine,
  type ShownText,
  type TextSample,
} from "./texts.js";
export {
  STORYBOARD_COMPOSITION_ID,
  storyboardMetadata,
} from "./composition.js";
export * from "./thumbnail/index.js";
export { guessedWords } from "./guessed-words.js";
export { GLYPH_NAMES } from "./glyphs.js";
