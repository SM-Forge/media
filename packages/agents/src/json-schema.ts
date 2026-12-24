import { z } from "zod";

/** Keywords the CLIs' strict structured-output modes reject. Zod still checks them on the result. */
const UNSUPPORTED = [
  "$schema",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
  "pattern",
  "format",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "uniqueItems",
];

/**
 * The JSON Schema given to `claude --json-schema` and `codex --output-schema`:
 * strict mode wants every object closed with all its properties required.
 * The full Zod schema validates the output afterwards (finding of T5).
 */
export function cliJsonSchema(schema: z.ZodType): Record<string, unknown> {
  // A copy: what a schema carries as metadata is still used by its owner.
  const json = structuredClone(
    z.toJSONSchema(schema, { io: "output", unrepresentable: "any" }),
  ) as Record<string, unknown>;
  strip(json);
  return json;
}

function strip(node: unknown): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach(strip);
    return;
  }
  const record = node as Record<string, unknown>;
  for (const key of UNSUPPORTED) delete record[key];
  if (record.type === "object") {
    record.additionalProperties = false;
    record.required = Object.keys(
      (record.properties as object | undefined) ?? {},
    );
  }
  for (const value of Object.values(record)) strip(value);
}
