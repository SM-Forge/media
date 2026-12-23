// The Remotion scene library (TRD §4.4): global scope, code, versioned.
export {
  ACCENT_SERIF,
  ACCENT_SERIF_CSS,
  BrandProvider,
  DEFAULT_BRAND_KIT,
  fade,
  toBrand,
  useBrand,
  type Brand,
} from "./brand.js";
export {
  catalogueForAgent,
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
export { defineScene, type SceneDefinition } from "./scene.js";
export { ICON_PATHS } from "./scenes/icon-callout.js";
export { LOGO_SLUGS, LOGOS, type LogoSlug } from "./logos.js";
export { contrast, logoColour } from "./scenes/logo-callout.js";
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
  storyboardFrames,
  type StoryboardVideoProps,
} from "./storyboard-video.js";
export { STORYBOARD_COMPOSITION_ID } from "./composition.js";
