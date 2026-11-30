// Zero-dependency probe server: serves index.html and records events
// posted by the TV browser into results.jsonl (one JSON event per line).
// Usage: node tools/tv-probe/server.js [port]
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = Number(process.argv[2] || process.env.PORT || 8099);
const HTML = path.join(__dirname, 'index.html');
const RESULTS = path.join(__dirname, 'results.jsonl');
const MAX_BODY = 256 * 1024;

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && (req.url === '/' || req.url === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    fs.createReadStream(HTML).pipe(res);
    return;
  }
  if (req.method === 'POST' && req.url === '/log') {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > MAX_BODY) req.destroy();
    });
    req.on('end', () => {
      let events;
      try {
        events = JSON.parse(body);
        if (!Array.isArray(events)) throw new Error('expected array');
      } catch (err) {
        res.writeHead(400);
        res.end();
        return;
      }
      const ip = req.socket.remoteAddress;
      const lines = events.map((e) => JSON.stringify(Object.assign({ ip }, e))).join('\n') + '\n';
      fs.appendFileSync(RESULTS, lines);
      for (const e of events) {
        if (e.type === 'capabilities') console.log(`[${ip}] capabilities: ${e.userAgent}`);
        else console.log(`[${ip}] ${e.type} ${e.key !== undefined ? `key=${e.key} keyCode=${e.keyCode}` : ''}`);
      }
      res.writeHead(204);
      res.end();
    });
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(PORT, '0.0.0.0', () => {
  const addrs = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => `http://${a.address}:${PORT}/`);
  console.log('TV probe listening on:');
  for (const a of addrs) console.log('  ' + a);
  console.log(`Results -> ${RESULTS}`);
});
