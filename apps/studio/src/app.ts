import { createServer, type Server } from "node:http";

// Minimal Prometheus text exposition; swap for prom-client when you need histograms.
let requests = 0;

export function createApp(): Server {
  return createServer((req, res) => {
    requests += 1;
    if (req.url === "/health") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end('{"status":"ok"}');
    } else if (req.url === "/metrics") {
      res
        .writeHead(200, { "content-type": "text/plain; version=0.0.4" })
        .end(
          `# TYPE http_requests_total counter\nhttp_requests_total ${requests}\n`,
        );
    } else if (req.url === "/") {
      res
        .writeHead(200, { "content-type": "application/json" })
        .end('{"service":"media-studio"}');
    } else {
      res.writeHead(404).end();
    }
  });
}
