const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { startFakeFnMedia, serveBytes } = require('./helpers/fakeFnMedia.cjs');
const { MEDIA, startProxy, get, sessionInput } = require('./helpers/proxyService.cjs');
const { MIB, FILE, quarkSetup } = require('./helpers/quark.cjs');

const TLS_DIR = path.join(__dirname, 'fixtures', 'tls');

test('quark fetches consecutive chunks over one drive connection', async (t) => {
    const { drive, play } = await quarkSetup(t);

    const first = await play({ Range: 'bytes=0-' });
    const second = await play({ Range: `bytes=${10 * MIB}-` });

    assert.ok(first.body.equals(FILE.subarray(0, 10 * MIB)));
    assert.ok(second.body.equals(FILE.subarray(10 * MIB, 20 * MIB)));
    assert.equal(drive.requests.length, 3);
    assert.deepEqual(new Set(drive.requests.map((request) => request.connection)), new Set([1]));
});

test('after MPV leaves in the middle of a chunk the next chunk comes whole over a new drive connection', async (t) => {
    let stalled = true;
    let driveClosed;
    const closed = new Promise((resolve) => { driveClosed = resolve; });
    const { drive, service, nas } = await quarkSetup(t, {
        handler: (req, res) => {
            if (req.headers.range === 'bytes=0-0' || !stalled) return serveBytes(req, res, FILE);
            stalled = false;
            res.on('close', driveClosed);
            res.writeHead(206, { 'Content-Length': 10 * MIB });
            res.write(FILE.subarray(0, 1024));
        },
    });
    const session = service.createPlaybackSession(sessionInput(nas));
    const request = http.get({ host: '127.0.0.1', port: service.port, path: `/api/v1/playvideo/item-1?session=${session}` });
    request.on('error', () => {});
    const left = await new Promise((resolve) => request.on('response', resolve));
    await new Promise((resolve) => left.once('data', resolve));
    request.destroy();
    await closed;

    const next = await get(service, `/api/v1/playvideo/item-1?session=${session}`, { Range: `bytes=${MIB}-${2 * MIB - 1}` });

    assert.equal(next.status, 206);
    assert.ok(next.body.equals(FILE.subarray(MIB, 2 * MIB)));
    const abandoned = drive.requests.find((request) => request.headers.range === `bytes=0-${10 * MIB - 1}`);
    const retried = drive.requests.find((request) => request.headers.range === `bytes=${MIB}-${2 * MIB - 1}`);
    assert.notEqual(retried.connection, abandoned.connection);
});

test('consecutive Range requests to an HTTPS NAS that skips verification share one TLS handshake', async (t) => {
    const nas = await startFakeFnMedia(t, {
        media: { 'media-1': MEDIA },
        streams: { 'item-1': ['media-1'] },
        tls: { key: fs.readFileSync(path.join(TLS_DIR, 'nas-key.pem')), cert: fs.readFileSync(path.join(TLS_DIR, 'nas.pem')) },
    });
    const { service } = await startProxy(t);
    const session = service.createPlaybackSession(sessionInput(nas, { skipVerify: true }));
    const play = (range) => get(service, `/api/v1/playvideo/item-1?session=${session}`, { Range: range });

    const first = await play('bytes=0-99');
    const second = await play('bytes=2000-2999');

    assert.deepEqual(first.body, MEDIA.subarray(0, 100));
    assert.deepEqual(second.body, MEDIA.subarray(2000, 3000));
    assert.equal(new Set(nas.mediaRequests().map((request) => request.connection)).size, 1);
});
