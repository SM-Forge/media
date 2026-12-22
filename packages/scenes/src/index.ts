// The Remotion scene library (TRD §4.4): global scope, code, versioned.
export {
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
export { parseSceneRef, sceneRef, type SceneRef } from "./ref.js";
export { defineScene, type SceneDefinition } from "./scene.js";
export { ICON_PATHS } from "./scenes/icon-callout.js";
