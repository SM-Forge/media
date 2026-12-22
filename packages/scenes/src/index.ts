// The Remotion scene library lands here in V1-13 (TRD §4.4).
export type SceneRef = `${string}@${number}`;

/** Builds the pinned `key@version` reference a storyboard stores (PRD FR-LIB-4). */
export function sceneRef(key: string, version: number): SceneRef {
  if (!/^[a-z][a-z0-9-]*$/.test(key))
    throw new Error(`invalid scene key: ${key}`);
  if (!Number.isInteger(version) || version < 1)
    throw new Error(`invalid scene version: ${version}`);
  return `${key}@${version}`;
}

export function parseSceneRef(ref: string): { key: string; version: number } {
  const match = /^([a-z][a-z0-9-]*)@([1-9]\d*)$/.exec(ref);
  if (!match) throw new Error(`invalid scene reference: ${ref}`);
  return { key: match[1]!, version: Number(match[2]) };
}
