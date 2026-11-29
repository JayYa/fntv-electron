const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { useFakeModule } = require('./helpers/fakeElectron.cjs');

const NODE_MPV_DIR = path.dirname(require.resolve('node-mpv-2/package.json'));
const PLAYERS_DIR = path.join(__dirname, '..', 'dest', 'modules', 'players');

async function waitUntil(condition) {
    for (let i = 0; i < 100 && !condition(); i++) await delay(10);
}

function forgetNodeMpv() {
    Object.keys(require.cache)
        .filter((id) => id.startsWith(NODE_MPV_DIR) || id.startsWith(PLAYERS_DIR))
        .forEach((id) => delete require.cache[id]);
}

function serveMpvIpc(t, child, answer = () => 'success') {
    const { socketPath } = child;
    const connections = [];
    const server = net.createServer((conn) => {
        connections.push(conn);
        let pending = '';
        conn.on('error', () => {});
        conn.on('data', (data) => {
            const lines = (pending + data.toString('utf8')).split('\n');
            pending = lines.pop();
            for (const line of lines.filter(Boolean)) {
                const { request_id, command } = JSON.parse(line);
                const answered = answer(command);
                if (answered === undefined) continue;
                const { error, data = null } = typeof answered === 'string' ? { error: answered } : answered;
                conn.write(`${JSON.stringify({ request_id, error, data })}\n`);
                if (command[0] === 'quit' && error === 'success') setImmediate(() => exit(child, 0, null));
            }
        });
    });
    child.sendEvent = (event) => connections.forEach((conn) => conn.write(`${JSON.stringify(event)}\n`));
    t.after(async () => {
        for (const conn of connections) conn.destroy();
        await new Promise((resolve) => server.close(resolve));
        if (!socketPath.startsWith('\\\\')) fs.rmSync(socketPath, { force: true });
    });
    server.listen(socketPath);
    return once(server, 'listening');
}

function listenOnIpc(t, child, answer) {
    void serveMpvIpc(t, child, answer).then(() => child.stdout.emit('data', Buffer.from('Listening to IPC socket')));
}

function hasExited(child) {
    return child.exitCode !== null || child.signalCode !== null;
}

function isSocketFileLeft(child) {
    return !child.socketPath.startsWith('\\') && fs.existsSync(child.socketPath);
}

function exit(child, code, signal) {
    if (hasExited(child)) return;
    child.exitCode = code;
    child.signalCode = signal;
    child.emit('exit', code, signal);
    child.emit('close', code, signal);
}

function useFakeChildProcess(t, startUp = listenOnIpc) {
    const spawned = [];
    spawned.executed = [];
    const childProcess = {
        exec(command, _options, callback) {
            spawned.executed.push(command);
            setImmediate(() => callback(null, 'mpv 0.40.0', ''));
        },
        spawn(_binary, args) {
            const child = new EventEmitter();
            child.args = args;
            child.stdout = new EventEmitter();
            child.stderr = new EventEmitter();
            child.socketPath = args.find((arg) => /^--input-[a-z-]+=/.test(arg)).split('=')[1];
            child.exitCode = null;
            child.signalCode = null;
            child.killed = false;
            child.kill = () => {
                child.killed = true;
                setImmediate(() => exit(child, null, 'SIGTERM'));
                return true;
            };
            setImmediate(() => startUp(t, child));
            spawned.push(child);
            return child;
        },
    };
    forgetNodeMpv();
    useFakeModule(t, 'child_process', childProcess);
    t.after(forgetNodeMpv);
    return spawned;
}

function newMpvProcess(t, spawned) {
    const { mpvProcessFactory } = require('../dest/modules/players/index.js');
    const reported = [];
    const mpv = mpvProcessFactory({ binary: '', args: [], debug: false })({
        onProperty: (property, value) => reported.push(['property', property, value]),
        onTimePosition: (seconds) => reported.push(['timeposition', seconds]),
        onSeek: (seconds) => reported.push(['seek', seconds]),
        onExit: (code) => reported.push(['exit', code, { socketFileLeft: isSocketFileLeft(spawned[0]) }]),
    });
    t.after(() => mpv.stop());
    return { mpv, reported };
}

function startWithin(mpv, ms = 3000) {
    return Promise.race([
        mpv.start().then(() => 'started', () => 'rejected'),
        delay(ms).then(() => 'still starting'),
    ]);
}

test('starting MPV spawns one process, runs no mpv --version, and names its IPC socket with --input-ipc-server', async (t) => {
    const spawned = useFakeChildProcess(t);
    const { mpv } = newMpvProcess(t, spawned);

    assert.equal(await startWithin(mpv), 'started');

    assert.deepEqual(spawned.executed, []);
    assert.equal(spawned.length, 1);
    assert.deepEqual(spawned[0].args.filter((arg) => arg.startsWith('--input-')), [`--input-ipc-server=${spawned[0].socketPath}`]);
});

const exited = (code) => ['exit', code, { socketFileLeft: false }];

test('MPV exiting on its own reports its exit code once, with its IPC socket file already removed', async (t) => {
    for (const [code, signal, expected] of [[0, null, 0], [2, null, 2], [4, null, 4], [null, 'SIGKILL', 1]]) {
        const spawned = useFakeChildProcess(t);
        const { mpv, reported } = newMpvProcess(t, spawned);

        assert.equal(await startWithin(mpv), 'started');
        exit(spawned[0], code, signal);
        spawned[0].emit('exit', code, signal);
        await waitUntil(() => reported.length > 0);
        await delay(20);

        assert.deepEqual(reported, [exited(expected)]);
    }
});

test('MPV that crashes is not started again', async (t) => {
    const spawned = useFakeChildProcess(t);
    const { mpv } = newMpvProcess(t, spawned);

    assert.equal(await startWithin(mpv), 'started');
    exit(spawned[0], 4, null);
    await delay(50);

    assert.equal(spawned.length, 1);
});

test('stopping MPV quits it and reports a normal exit once, with its IPC socket file already removed', async (t) => {
    const spawned = useFakeChildProcess(t);
    const { mpv, reported } = newMpvProcess(t, spawned);

    assert.equal(await startWithin(mpv), 'started');
    mpv.stop();
    mpv.stop();
    await waitUntil(() => reported.length > 0);
    await delay(20);

    assert.equal(spawned[0].killed, false);
    assert.deepEqual(reported, [exited(0)]);
});

test('MPV that refuses to quit when stopped is killed and still reports a normal exit', async (t) => {
    const spawned = useFakeChildProcess(t, (t, child) => listenOnIpc(t, child, (command) => (command[0] === 'quit' ? 'error' : 'success')));
    const { mpv, reported } = newMpvProcess(t, spawned);

    assert.equal(await startWithin(mpv), 'started');
    mpv.stop();
    await waitUntil(() => reported.length > 0);

    assert.equal(spawned[0].killed, true);
    assert.deepEqual(reported, [exited(0)]);
});

test('nothing but the exit is reported once MPV is asked to stop', async (t) => {
    const spawned = useFakeChildProcess(t, (t, child) => listenOnIpc(t, child, (command) => (command[0] === 'quit' ? undefined : 'success')));
    const { mpv, reported } = newMpvProcess(t, spawned);

    assert.equal(await startWithin(mpv), 'started');
    spawned[0].sendEvent({ event: 'property-change', name: 'volume', data: 40 });
    await waitUntil(() => reported.length > 0);
    mpv.stop();
    spawned[0].sendEvent({ event: 'property-change', name: 'volume', data: 50 });
    await delay(50);
    await assert.rejects(mpv.setProperty('volume', 60));
    exit(spawned[0], 0, null);
    await waitUntil(() => reported.length > 1);

    assert.deepEqual(reported, [['property', 'volume', 40], exited(0)]);
});

const startupFailures = [
    ['MPV that cannot bind its IPC socket and keeps running', (_t, child) => {
        child.stdout.emit('data', Buffer.from('Could not bind IPC socket'));
    }],
    ['MPV exiting before it listens on its IPC socket', (_t, child) => {
        exit(child, 1, null);
    }],
    ['MPV exiting after it listens on its IPC socket but before anything connects to it', (_t, child) => {
        child.stdout.emit('data', Buffer.from('Listening to IPC socket'));
        setImmediate(() => exit(child, 1, null));
    }],
    ['MPV exiting while node-mpv waits for it to go idle', (t, child) => {
        listenOnIpc(t, child, (command) => {
            if (command[0] !== 'get_property') return 'success';
            setTimeout(() => exit(child, 1, null), 20);
            return undefined;
        });
    }],
    ['MPV exiting while node-mpv sets up the properties it observes', (t, child) => {
        listenOnIpc(t, child, (command) => {
            if (command[0] !== 'observe_property') return 'success';
            setTimeout(() => exit(child, 1, null), 20);
            return undefined;
        });
    }],
    ['MPV whose process fails while starting', (_t, child) => {
        child.emit('error', new Error('spawn EACCES'));
    }],
];

for (const [name, startUp] of startupFailures) {
    test(`${name} fails to start, leaves no MPV process or IPC socket file and reports no exit`, async (t) => {
        const spawned = useFakeChildProcess(t, startUp);
        const { mpv, reported } = newMpvProcess(t, spawned);

        assert.equal(await startWithin(mpv), 'rejected');
        const [child] = spawned;
        await waitUntil(() => hasExited(child) && !isSocketFileLeft(child));
        await delay(20);

        assert.equal(hasExited(child), true);
        assert.equal(isSocketFileLeft(child), false);
        assert.deepEqual(reported, []);
    });
}

test('stopping MPV before it finishes starting fails the start, leaves no MPV process and reports no exit', async (t) => {
    for (const stopAfterSpawn of [false, true]) {
        const spawned = useFakeChildProcess(t, stopAfterSpawn ? () => {} : listenOnIpc);
        const { mpv, reported } = newMpvProcess(t, spawned);

        const starting = startWithin(mpv);
        if (stopAfterSpawn) await waitUntil(() => spawned.length > 0);
        mpv.stop();

        assert.equal(await starting, 'rejected');
        const [child] = spawned;
        await waitUntil(() => hasExited(child) && !isSocketFileLeft(child));
        await delay(20);
        assert.equal(hasExited(child), true);
        assert.equal(isSocketFileLeft(child), false);
        assert.deepEqual(reported, []);
    }
});

test('MPV whose process fails while playing keeps playing and nothing escapes as an uncaught exception', async (t) => {
    const spawned = useFakeChildProcess(t);
    const { mpv, reported } = newMpvProcess(t, spawned);

    assert.equal(await startWithin(mpv), 'started');
    const [child] = spawned;
    assert.doesNotThrow(() => child.emit('error', new Error('kill EPERM')));
    await delay(20);

    assert.equal(hasExited(child), false);
    assert.deepEqual(reported, []);
});

const playlistLinks = ['http://127.0.0.1/1', 'http://127.0.0.1/2'];

function writePlaylist(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpv-playlist-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const playlist = path.join(dir, 'playlist.m3u8');
    fs.writeFileSync(playlist, `#EXTM3U\n${playlistLinks.join('\n')}\n`);
    return playlist;
}

function mpvLoadingPlaylist(t, { loads, commands = [], answer = () => 'success' }) {
    const spawned = useFakeChildProcess(t, (t, child) => listenOnIpc(t, child, (command) => {
        if (['set_property', 'loadlist'].includes(command[0])) commands.push(command);
        if (command[0] === 'loadlist') {
            setImmediate(() => {
                child.sendEvent({ event: 'start-file', playlist_entry_id: 2 });
                const loaded = loads ? 'file-loaded' : 'end-file';
                commands.push(['event', loaded]);
                child.sendEvent({ event: loaded });
            });
        }
        if (command[0] === 'set_property') return answer(command);
        const entry = command[0] === 'get_property' && /^playlist\/(\d+)\/filename$/.exec(command[1]);
        if (entry) return { error: 'success', data: playlistLinks[Number(entry[1])] };
        return 'success';
    }));
    return newMpvProcess(t, spawned).mpv;
}

test('loading a playlist from a given item has MPV start it there, then restores playlist-start', async (t) => {
    const commands = [];
    const mpv = mpvLoadingPlaylist(t, { loads: true, commands });
    const playlist = writePlaylist(t);

    assert.equal(await startWithin(mpv), 'started');
    await mpv.loadPlaylist(playlist, 1, 0);

    assert.deepEqual(commands, [
        ['set_property', 'playlist-start', 1],
        ['loadlist', playlist, 'replace'],
        ['event', 'file-loaded'],
        ['set_property', 'playlist-start', 'auto'],
    ]);
});

test('loading a playlist from a position has MPV open the start item there, then restores start once that item has loaded', async (t) => {
    const commands = [];
    const mpv = mpvLoadingPlaylist(t, { loads: true, commands });
    const playlist = writePlaylist(t);

    assert.equal(await startWithin(mpv), 'started');
    await mpv.loadPlaylist(playlist, 1, 1234);

    assert.deepEqual(commands, [
        ['set_property', 'start', '1234'],
        ['set_property', 'playlist-start', 1],
        ['loadlist', playlist, 'replace'],
        ['event', 'file-loaded'],
        ['set_property', 'playlist-start', 'auto'],
        ['set_property', 'start', 'none'],
    ]);
});

test('MPV older than 0.28, which rejects start=none, has start restored to 0', async (t) => {
    const commands = [];
    const rejectsNone = (command) => (command[1] === 'start' && command[2] === 'none' ? 'invalid parameter' : 'success');
    const mpv = mpvLoadingPlaylist(t, { loads: true, commands, answer: rejectsNone });
    const playlist = writePlaylist(t);

    assert.equal(await startWithin(mpv), 'started');
    await mpv.loadPlaylist(playlist, 0, 1234);

    assert.deepEqual(commands.filter((command) => command[1] === 'start').slice(-2), [
        ['set_property', 'start', 'none'],
        ['set_property', 'start', '0'],
    ]);
});

test('a start item MPV cannot load still has start restored', async (t) => {
    const commands = [];
    const mpv = mpvLoadingPlaylist(t, { loads: false, commands });
    const playlist = writePlaylist(t);

    assert.equal(await startWithin(mpv), 'started');
    await assert.rejects(mpv.loadPlaylist(playlist, 1, 1234));

    assert.deepEqual(commands.at(-1), ['set_property', 'start', 'none']);
});

test('a playlist whose start item MPV cannot load fails naming that item', async (t) => {
    const mpv = mpvLoadingPlaylist(t, { loads: false });
    const playlist = writePlaylist(t);

    assert.equal(await startWithin(mpv), 'started');
    const error = await mpv.loadPlaylist(playlist, 1, 0).then(() => null, (reason) => reason);

    assert.equal(error?.verbose, 'Unable to load file or stream');
    assert.deepEqual(error?.arguments, ['http://127.0.0.1/2']);
});

test('MPV that has started is already observing its video output and whether its playback core is idle', async (t) => {
    const observed = [];
    const spawned = useFakeChildProcess(t, (t, child) => listenOnIpc(t, child, (command) => {
        if (command[0] === 'observe_property') observed.push(command[2]);
        return 'success';
    }));
    const { mpv, reported } = newMpvProcess(t, spawned);

    assert.equal(await startWithin(mpv), 'started');
    spawned[0].sendEvent({ event: 'property-change', name: 'core-idle', data: false });
    await waitUntil(() => reported.length > 0);

    assert.ok(observed.includes('video-out-params'));
    assert.ok(observed.includes('core-idle'));
    assert.deepEqual(reported, [['property', 'core-idle', false]]);
});
