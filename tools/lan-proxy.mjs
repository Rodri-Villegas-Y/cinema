#!/usr/bin/env node
/**
 * LAN proxy for Windows + Docker Desktop.
 *
 * Docker Desktop publishes ports on the host but only answers on localhost on
 * some setups (and its own firewall rules block inbound LAN traffic to the
 * backend), so a Smart TV cannot open http://<host-ip>:<app-port> directly.
 * This tiny proxy listens on the LAN and forwards every request — including
 * long-lived video streams with Range headers and WebSocket upgrades — to the
 * Docker-published localhost port.
 *
 *   node tools/lan-proxy.mjs                 # 0.0.0.0:8083 -> 127.0.0.1:8082
 *   node tools/lan-proxy.mjs 8083 8082       # explicit ports
 *
 * Zero dependencies; keep it running next to `docker compose up`.
 */
import http from 'node:http';
import net from 'node:net';

const LISTEN_PORT = Number(process.argv[2] ?? process.env.LAN_PROXY_PORT ?? 8083);
const TARGET_PORT = Number(process.argv[3] ?? process.env.LAN_PROXY_TARGET ?? 8082);
const TARGET_HOST = process.env.LAN_PROXY_HOST ?? '127.0.0.1';

const server = http.createServer((req, res) => {
  const upstream = http.request(
    {
      host: TARGET_HOST,
      port: TARGET_PORT,
      method: req.method,
      path: req.url,
      // Headers are passed as received: Range, cookies and Accept matter, and
      // Host is rewritten so the backend sees its own address.
      headers: { ...req.headers, host: `${TARGET_HOST}:${TARGET_PORT}` },
    },
    (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      // Stream: a video response can be gigabytes long.
      answer.pipe(res);
    },
  );

  upstream.on('error', (error) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
    res.end(`lan-proxy: ${error.message}`);
  });

  // The TV seeks a lot: stop the upstream request when the client goes away.
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});

// WebSocket (the app's progress channel) needs a raw tunnel.
server.on('upgrade', (req, socket, head) => {
  const upstream = net.connect(TARGET_PORT, TARGET_HOST, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      const name = req.rawHeaders[i];
      const value =
        name.toLowerCase() === 'host'
          ? `${TARGET_HOST}:${TARGET_PORT}`
          : req.rawHeaders[i + 1];
      lines.push(`${name}: ${value}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  upstream.on('error', () => socket.destroy());
  socket.on('error', () => upstream.destroy());
});

server.listen(LISTEN_PORT, '0.0.0.0', () => {
  console.log(
    `lan-proxy: http://0.0.0.0:${LISTEN_PORT} -> http://${TARGET_HOST}:${TARGET_PORT}`,
  );
});
