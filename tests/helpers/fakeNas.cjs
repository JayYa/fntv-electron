const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { listen } = require('./localNas.cjs');

const TLS_DIR = path.join(__dirname, '..', 'fixtures', 'tls');

function readBody(req) {
    return new Promise((resolve) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
}

function respond(res, reply) {
    if (reply.status) {
        res.writeHead(reply.status, reply.headers ?? {});
        res.end(reply.body ?? '');
        return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(reply));
}

async function startFakeNas(t, reply, { scheme = 'https', host = '127.0.0.1' } = {}) {
    const requests = [];
    let tlsConnections = 0;
    let secureConnections = 0;
    const listener = async (req, res) => {
        const request = {
            method: req.method,
            url: `${scheme}://${req.headers.host}${req.url}`,
            path: new URL(req.url, 'http://fake').pathname,
            headers: req.headers,
            body: await readBody(req),
        };
        requests.push(request);
        respond(res, await reply(request));
    };
    const server = scheme === 'https'
        ? https.createServer({
            cert: fs.readFileSync(path.join(TLS_DIR, 'nas.pem')),
            key: fs.readFileSync(path.join(TLS_DIR, 'nas-key.pem')),
        }, listener)
        : http.createServer(listener);
    server.on('connection', () => { tlsConnections += 1; });
    server.on('secureConnection', () => { secureConnections += 1; });
    const port = await listen(t, server, host);
    const hostname = host.includes(':') ? `[${host}]` : host;

    return {
        origin: `${scheme}://${hostname}:${port}`,
        host: `${hostname}:${port}`,
        requests,
        rejectedHandshakes: () => (scheme === 'https' ? tlsConnections - secureConnections : 0),
    };
}

function trustNasCertificates(userDataDir, nasList) {
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.writeFileSync(path.join(userDataDir, 'trusted-hosts.json'), JSON.stringify(nasList.map((nas) => nas.host)));
}

module.exports = { startFakeNas, trustNasCertificates };
