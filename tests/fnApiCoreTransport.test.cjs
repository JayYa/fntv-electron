const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { withoutElectron } = require('./helpers/fakeElectron.cjs');
const { CORE_DIR, listen, nasContext } = require('./helpers/localNas.cjs');

test('a compressed JSON answer is unpacked although the request asks for no compression', async (t) => {
    withoutElectron(t);
    const { request, HttpMethod } = require(path.join(CORE_DIR, 'request.js'));
    const asked = [];
    const encoders = { gzip: zlib.gzipSync, deflate: zlib.deflateSync, br: zlib.brotliCompressSync };
    const server = http.createServer((req, res) => {
        asked.push(req.headers['accept-encoding']);
        const encoding = req.url.split('/').pop();
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Content-Encoding', encoding);
        res.end(encoders[encoding](Buffer.from(JSON.stringify({ code: 0, msg: '', data: { encoding } }))));
    });
    const baseUrl = `http://127.0.0.1:${await listen(t, server)}`;

    for (const encoding of Object.keys(encoders)) {
        const result = await request(nasContext(), { baseUrl, path: `/v/api/v1/user/info/${encoding}`, method: HttpMethod.GET, token: 'token-1', retries: 0 });
        assert.deepEqual(result, { ok: true, data: { encoding } });
    }
    assert.deepEqual(asked, [undefined, undefined, undefined]);
});

test('a NAS that goes quiet longer than the timeout is reported as a failure, while a slow answer that keeps sending is not', async (t) => {
    withoutElectron(t);
    const { request, HttpMethod } = require(path.join(CORE_DIR, 'request.js'));
    const server = http.createServer((req, res) => {
        if (req.url.endsWith('/quiet')) return;
        res.setHeader('Content-Type', 'text/plain');
        const parts = ['1\n', '00:00:01,000 --> 00:00:02,000\n', '你好\n'];
        const next = () => {
            const part = parts.shift();
            if (part === undefined) return res.end();
            res.write(part);
            setTimeout(next, 150);
        };
        next();
    });
    const baseUrl = `http://127.0.0.1:${await listen(t, server)}`;
    const call = (path, expect) => request(nasContext(), { baseUrl, path, method: HttpMethod.GET, token: 'token-1', timeout: 300, retries: 0, expect });

    const quiet = await call('/v/api/v1/user/info/quiet');
    assert.equal(quiet.ok, false);
    assert.equal(quiet.failure.kind, 'failed');
    assert.match(quiet.failure.message, /timeout/);

    assert.deepEqual(await call('/v/api/v1/subtitle/dl/slow', 'raw'), { ok: true, data: '1\n00:00:01,000 --> 00:00:02,000\n你好\n' });
});

test('a 4xx or 5xx answer is reported as a failure with its status after the retries are used up', async (t) => {
    withoutElectron(t);
    const { request, HttpMethod } = require(path.join(CORE_DIR, 'request.js'));
    let requests = 0;
    const server = http.createServer((req, res) => {
        requests += 1;
        res.statusCode = Number(req.url.split('/').pop());
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ code: 0, msg: '', data: { ok: true } }));
    });
    const baseUrl = `http://127.0.0.1:${await listen(t, server)}`;

    for (const status of [404, 502]) {
        requests = 0;
        const result = await request(nasContext(), { baseUrl, path: `/v/api/v1/user/info/${status}`, method: HttpMethod.GET, token: 'token-1', retries: 2 });
        assert.equal(result.ok, false);
        assert.equal(result.failure.kind, 'failed');
        assert.match(result.failure.message, new RegExp(String(status)));
        assert.equal(requests, 3);
    }
});

test('a 5xx answer that clears up on a retry returns the later success', async (t) => {
    withoutElectron(t);
    const { request, HttpMethod } = require(path.join(CORE_DIR, 'request.js'));
    let requests = 0;
    const server = http.createServer((req, res) => {
        requests += 1;
        if (requests === 1) res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ code: 0, msg: '', data: { ok: true } }));
    });
    const baseUrl = `http://127.0.0.1:${await listen(t, server)}`;

    const result = await request(nasContext(), { baseUrl, path: '/v/api/v1/user/info', method: HttpMethod.GET, token: 'token-1', retries: 1 });

    assert.deepEqual(result, { ok: true, data: { ok: true } });
    assert.equal(requests, 2);
});

test('a request to the NAS does not go through the proxy named in the environment', async (t) => {
    withoutElectron(t);
    let proxied = 0;
    const proxy = `http://127.0.0.1:${await listen(t, http.createServer((req, res) => { proxied += 1; res.statusCode = 502; res.end(); }))}`;
    const saved = {};
    for (const name of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy']) {
        saved[name] = process.env[name];
        if (name.toLowerCase().startsWith('no_')) delete process.env[name];
        else process.env[name] = proxy;
    }
    t.after(() => {
        for (const [name, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    });
    const { request, HttpMethod } = require(path.join(CORE_DIR, 'request.js'));
    const baseUrl = `http://127.0.0.1:${await listen(t, http.createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ code: 0, msg: '', data: { ok: true } }));
    }))}`;

    assert.deepEqual(await request(nasContext(), { baseUrl, path: '/v/api/v1/user/info', method: HttpMethod.GET, token: 'token-1', retries: 0 }), { ok: true, data: { ok: true } });
    assert.equal(proxied, 0);
});
