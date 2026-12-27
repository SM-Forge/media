import type { FastifyInstance } from "fastify";

/** Deletes a channel as the owner does: by its name (V12-93). */
export async function deleteChannel(
  app: FastifyInstance,
  id: string,
  voiceIds: string[] = [],
) {
  const url = `/api/channels/${id}`;
  const { name } = (await app.inject({ method: "GET", url })).json();
  return app.inject({
    method: "POST",
    url: `${url}/deletion`,
    payload: { name, voiceIds },
  });
}
