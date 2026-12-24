import { createServer } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { publicAddresses, type Resolve } from "./web.js";

/** All a page may load, its pictures and scripts included. */
export const PAGE_BYTES = 80 * 1024 * 1024;

export interface GuardedProxy {
  /** Where the browser finds it, on this machine only. */
  address: string;
  close: () => Promise<void>;
}

/**
 * The only way out of the browser (TRD §10.2): a proxy on this machine that
 * opens tunnels to public addresses on port 443, and nothing else. Whatever a
 * page tries, by a script, a frame or a redirect, passes here, so it can never
 * reach this Mac or the home network.
 */
export async function guardedProxy({
  resolve,
  maxBytes = PAGE_BYTES,
  open = connect,
}: {
  resolve?: Resolve;
  maxBytes?: number;
  /** Tests only: where a tunnel really goes. */
  open?: (options: { host: string; port: number }) => Socket;
} = {}): Promise<GuardedProxy> {
  const sockets = new Set<Socket>();
  let left = maxBytes;
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const server = createServer((_request, response) => {
    // Plain http, or a page that found the proxy itself.
    response.writeHead(403).end();
  });
  server.on("connection", track);
  server.on("connect", async (request, client: Socket, head: Buffer) => {
    const refuse = () => client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const [, host, port] = /^([^:]+):(\d+)$/.exec(request.url ?? "") ?? [];
    if (!host || port !== "443" || left <= 0) return refuse();
    let to;
    try {
      [to] = await publicAddresses(host, resolve);
    } catch {
      return refuse();
    }
    if (client.destroyed) return;
    // The checked address, not the name: nothing resolves it again.
    const site = open({ host: to!.address, port: 443 });
    track(site);
    site.on("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      site.write(head);
      client.pipe(site);
      site.pipe(client);
    });
    site.on("data", (chunk: Buffer) => {
      left -= chunk.length;
      if (left <= 0) site.destroy();
    });
    site.on("close", () => client.end());
    client.on("close", () => site.destroy());
  });
  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", ready);
  });
  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        for (const socket of sockets) socket.destroy();
      }),
  };
}
