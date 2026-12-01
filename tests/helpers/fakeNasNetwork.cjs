const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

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

function listen(server) {
    server.listen(0, '127.0.0.1');
    return server;
}

function routeConnections(agentClass, server, extra) {
    const original = agentClass.prototype.createConnection;
    agentClass.prototype.createConnection = function createRoutedConnection(options, callback) {
        const connect = () => original.call(this, { ...options, host: '127.0.0.1', port: server.address().port, ...extra });
        if (server.listening) return connect();
        server.once('listening', () => callback(null, connect()));
        return undefined;
    };
    return () => { agentClass.prototype.createConnection = original; };
}

function startFakeNasNetwork(t, reply, { trustedCertificate = true } = {}) {
    const requests = [];
    let tlsConnections = 0;
    let secureConnections = 0;
    const listener = (scheme) => async (req, res) => {
        const body = await readBody(req);
        const request = {
            method: req.method,
            url: `${scheme}://${req.headers.host}${req.url}`,
            path: new URL(req.url, 'http://fake').pathname,
            headers: req.headers,
            body,
        };
        requests.push(request);
        respond(res, await reply(request));
    };
    const httpServer = listen(http.createServer(listener('http')));
    const httpsServer = listen(https.createServer({
        cert: fs.readFileSync(path.join(TLS_DIR, 'nas.pem')),
        key: fs.readFileSync(path.join(TLS_DIR, 'nas-key.pem')),
    }, listener('https')));
    httpsServer.on('connection', () => { tlsConnections += 1; });
    httpsServer.on('secureConnection', () => { secureConnections += 1; });

    const ca = trustedCertificate ? { ca: [fs.readFileSync(path.join(TLS_DIR, 'ca.pem'), 'utf8')] } : {};
    const restores = [
        routeConnections(http.Agent, httpServer, {}),
        routeConnections(https.Agent, httpsServer, ca),
    ];
    t.after(async () => {
        restores.forEach((restore) => restore());
        await Promise.all([httpServer, httpsServer].map((server) => new Promise((resolve) => {
            server.closeAllConnections();
            server.close(resolve);
        })));
    });

    return { requests, rejectedHandshakes: () => tlsConnections - secureConnections };
}

module.exports = { startFakeNasNetwork };
