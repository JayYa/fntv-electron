const test = require('node:test');
const assert = require('node:assert/strict');
const playbackState = require('../dest/modules/playback/playbackState.js');
const { EventType, StartupPhase } = require('../dest/modules/players/types.js');
const { playInfo, listItem, fakeFnMedia, setup } = require('./helpers/playWorld.cjs');

const settle = () => new Promise(setImmediate);

function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
}

const status = (itemGuid, ts, duration = 1500) => ({ itemGuid, ts, duration, percentage: Math.floor((ts / duration) * 100) });

test('an episode plays the whole season from the requested episode, through one Proxy playback session', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2' });

    const [player] = world.players;
    assert.deepEqual(player.items.map((item) => item.itemGuid), ['ep-1', 'ep-2', 'ep-3']);
    assert.equal(player.pos, 1);
    assert.deepEqual(world.proxyItems, [['ep-1', 'ep-2', 'ep-3']]);
    assert.equal(player.items[1].playLink, 'http://127.0.0.1:1234/ep-2');
    assert.equal(playbackState.isPlaying(), true);
});

test('another video plays its folder, and anything else plays only itself', async (t) => {
    const folder = setup(t, {
        fnMedia: fakeFnMedia({ info: playInfo({ type: 'Video', guid: 'v-2' }), items: [listItem('v-1'), listItem('v-2')] }),
    });
    await folder.play({ id: 'v-2' });
    assert.deepEqual(folder.players[0].items.map((item) => item.itemGuid), ['v-1', 'v-2']);
    await playbackState.stopPlaybackAndWait();

    const single = setup(t, { fnMedia: fakeFnMedia({ info: playInfo({ type: 'Movie', guid: 'movie', parent_guid: '' }) }) });
    await single.play({ id: 'movie' });
    assert.deepEqual(single.players[0].items.map((item) => item.itemGuid), ['movie']);
});

test('the chosen media source applies only to the requested play item', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2', sourceIndex: 2 });

    assert.deepEqual(world.players[0].items.map((item) => item.playLink), [
        'http://127.0.0.1:1234/ep-1',
        'http://127.0.0.1:1234/ep-2?sourceIndex=2',
        'http://127.0.0.1:1234/ep-3',
    ]);
});

test('the player resumes from the play record unless it is near end', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2' });

    const { options, items } = world.players[0];
    assert.equal(options.resumePosition(items[1]), 600);
    assert.equal(options.resumePosition({ ...items[1], ts: 1480 }), 0);
});

test('restart clears the play record before playing and does not resume', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2', restart: true });

    assert.deepEqual(world.fnMedia.writes, [['savePlayRecord', 'ep-2', 0]]);
    const { options, items } = world.players[0];
    assert.equal(options.resumePosition(items[1]), 0);
});

test('restart still plays when clearing the play record fails', async (t) => {
    const fnMedia = fakeFnMedia();
    fnMedia.saveResult = async () => ({ ok: false, failure: { kind: 'failed', message: 'network down' } });
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2', restart: true });

    assert.equal(world.players.length, 1);
    assert.equal(world.players[0].items[1].ts, 0);
});

test('progress is reported as a play record for the play item it belongs to', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2' });

    await world.players[0].emit(EventType.PROGRESS, status('ep-2', 700));

    assert.deepEqual(world.fnMedia.lastRecord, {
        item_guid: 'ep-2',
        media_guid: 'media-ep-2',
        video_guid: 'video-ep-2',
        audio_guid: 'audio-ep-2',
        subtitle_guid: '',
        play_link: 'nas.example',
        ts: 700,
        duration: 1500,
    });
});

test('progress is reported as emitted even if the player then switches to the next item', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2' });

    const data = status('ep-2', 700);
    const report = world.players[0].emit(EventType.PROGRESS, data);
    Object.assign(data, status('ep-3', 0));
    await report;

    assert.deepEqual([world.fnMedia.lastRecord.item_guid, world.fnMedia.lastRecord.media_guid, world.fnMedia.lastRecord.ts],
        ['ep-2', 'media-ep-2', 700]);
});

test('leaving a play item near end reports its progress, then marks it watched', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2' });

    await world.players[0].emit(EventType.ITEM_END, status('ep-1', 1480));
    await world.players[0].emit(EventType.ITEM_END, status('ep-2', 900));

    assert.deepEqual(world.fnMedia.writes, [
        ['savePlayRecord', 'ep-1', 1480],
        ['setWatched', 'ep-1'],
        ['savePlayRecord', 'ep-2', 900],
    ]);
});

test('a play item is marked watched near end even when reporting its progress fails', async (t) => {
    const fnMedia = fakeFnMedia();
    fnMedia.saveResult = async () => ({ ok: false, failure: { kind: 'failed', message: 'busy' } });
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2' });

    await world.players[0].emit(EventType.ITEM_END, status('ep-2', 1490));

    assert.deepEqual(fnMedia.writes.at(-1), ['setWatched', 'ep-2']);
});

test('the playback run ends only after the exit progress report has finished', async (t) => {
    const fnMedia = fakeFnMedia();
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2' });
    const ended = [];
    t.after(playbackState.onPlaybackEnded(() => ended.push('ended')));

    const saved = deferred();
    fnMedia.saveResult = () => saved.promise.then(() => ({ ok: true }));
    world.players[0].exitStatus = status('ep-2', 1200);
    const stopped = playbackState.stopPlaybackAndWait();

    assert.equal(playbackState.isPlaying(), false);
    await settle();
    assert.deepEqual(ended, []);

    saved.resolve();
    await stopped;
    assert.deepEqual(ended, ['ended']);
    assert.deepEqual(fnMedia.writes, [['savePlayRecord', 'ep-2', 1200]]);
});

function holdFirstSave(fnMedia) {
    const first = deferred();
    let calls = 0;
    fnMedia.saveResult = () => {
        calls += 1;
        return calls === 1 ? first.promise.then(() => ({ ok: true })) : Promise.resolve({ ok: true });
    };
    return first;
}

test('a slow earlier progress report cannot roll back the play record written when leaving the item', async (t) => {
    const fnMedia = fakeFnMedia();
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2' });
    const first = holdFirstSave(fnMedia);

    const progress = world.players[0].emit(EventType.PROGRESS, status('ep-2', 700));
    const itemEnd = world.players[0].emit(EventType.ITEM_END, status('ep-2', 1400));
    await settle();
    assert.deepEqual(fnMedia.writes, [['savePlayRecord', 'ep-2', 700]]);

    first.resolve();
    await Promise.all([progress, itemEnd]);
    assert.deepEqual(fnMedia.writes, [['savePlayRecord', 'ep-2', 700], ['savePlayRecord', 'ep-2', 1400]]);
    assert.equal(fnMedia.stored['ep-2'], 1400);
});

test('progress reports piling up behind a slow one are written once, with the latest progress', async (t) => {
    const fnMedia = fakeFnMedia();
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2' });
    const first = holdFirstSave(fnMedia);

    const reports = [700, 715, 730, 745].map((ts) => world.players[0].emit(EventType.PROGRESS, status('ep-2', ts)));
    first.resolve();
    await Promise.all(reports);

    assert.deepEqual(fnMedia.writes, [['savePlayRecord', 'ep-2', 700], ['savePlayRecord', 'ep-2', 745]]);
});

test('a progress report waiting behind a slow one is dropped when its play item ends', async (t) => {
    const fnMedia = fakeFnMedia();
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2' });
    const first = holdFirstSave(fnMedia);

    const events = [
        world.players[0].emit(EventType.PROGRESS, status('ep-1', 100)),
        world.players[0].emit(EventType.PROGRESS, status('ep-2', 1200)),
        world.players[0].emit(EventType.ITEM_END, status('ep-2', 1490)),
    ];
    first.resolve();
    await Promise.all(events);

    assert.deepEqual(fnMedia.writes, [
        ['savePlayRecord', 'ep-1', 100],
        ['savePlayRecord', 'ep-2', 1490],
        ['setWatched', 'ep-2'],
    ]);
});

test('the playback run ends only after the writes queued before the exit have finished', async (t) => {
    const fnMedia = fakeFnMedia();
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2' });
    const ended = [];
    t.after(playbackState.onPlaybackEnded(() => ended.push('ended')));
    const first = holdFirstSave(fnMedia);

    void world.players[0].emit(EventType.ITEM_END, status('ep-1', 1490));
    world.players[0].exitStatus = status('ep-2', 300);
    const stopped = playbackState.stopPlaybackAndWait();
    await settle();
    assert.deepEqual(ended, []);

    first.resolve();
    await stopped;
    assert.deepEqual(ended, ['ended']);
    assert.deepEqual(fnMedia.writes, [
        ['savePlayRecord', 'ep-1', 1490],
        ['setWatched', 'ep-1'],
        ['savePlayRecord', 'ep-2', 300],
    ]);
});

test('progress still queued when MPV exits abnormally is written before the playback run ends', async (t) => {
    const fnMedia = fakeFnMedia();
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2' });
    const ended = [];
    t.after(playbackState.onPlaybackEnded(() => ended.push('ended')));
    const first = holdFirstSave(fnMedia);

    const progress = [
        world.players[0].emit(EventType.PROGRESS, status('ep-2', 1100)),
        world.players[0].emit(EventType.PROGRESS, status('ep-2', 1200)),
    ];
    const exit = world.players[0].emit(EventType.EXIT, { code: 1, status: status('ep-2', 1210) });
    await settle();
    assert.deepEqual(ended, []);

    first.resolve();
    await Promise.all([...progress, exit]);
    await settle();
    assert.deepEqual(fnMedia.writes, [['savePlayRecord', 'ep-2', 1100], ['savePlayRecord', 'ep-2', 1200]]);
    assert.equal(fnMedia.stored['ep-2'], 1200);
    assert.deepEqual(ended, ['ended']);
});

test('an abnormal MPV exit ends the playback run without reporting progress', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2' });
    const ended = [];
    t.after(playbackState.onPlaybackEnded(() => ended.push('ended')));

    await world.players[0].emit(EventType.EXIT, { code: 1, status: status('ep-2', 300) });
    await settle();

    assert.deepEqual(ended, ['ended']);
    assert.deepEqual(world.fnMedia.writes, []);
    assert.equal(playbackState.isPlaying(), false);
});

test('a player that never reports its exit after a stop does not block the next play request', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(require('../dest/modules/logger/index.js'), 'warn', () => {});
    const world = setup(t);
    await world.play({ id: 'ep-2' });
    world.players[0].stop = () => {};

    const stopped = playbackState.stopPlaybackAndWait();
    t.mock.timers.tick(5000);
    await stopped;
    t.mock.timers.reset();

    assert.equal(await world.play({ id: 'ep-2' }), true);
    assert.equal(world.players.length, 2);
    assert.equal(playbackState.isPlaying(), true);
});

test('the playback run ends right away when MPV is not found or play info is unavailable', async (t) => {
    const noMpv = setup(t, { mpvFound: false });
    await noMpv.play({ id: 'ep-2' });
    assert.equal(playbackState.isPlaying(), false);

    const fnMedia = fakeFnMedia();
    fnMedia.api.getPlayInfo = async () => ({ ok: false, failure: { kind: 'failed', message: 'gone' } });
    const noInfo = setup(t, { fnMedia });
    await noInfo.play({ id: 'ep-2' });
    assert.equal(playbackState.isPlaying(), false);
    assert.deepEqual(noInfo.players, []);
});

const { MPV_READY, ITEM_LOADING, FIRST_FRAME, PLAYING } = StartupPhase;

function startupTimingLines(t) {
    const lines = [];
    t.mock.method(require('../dest/modules/logger/index.js'), 'info', (...args) => lines.push(args.join(' ')));
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    return () => lines.filter((line) => line.startsWith('开播耗时'));
}

function reachPhases(t, player, phases) {
    for (const [ms, phase] of phases) {
        t.mock.timers.setTime(ms);
        player.emit(EventType.STARTUP, { phase });
    }
}

test('a play that starts playing logs one startup timing line, with each phase since the play request and the play item, and no address or session', async (t) => {
    const timingLines = startupTimingLines(t);
    const world = setup(t);
    await world.play({ id: 'ep-2' });

    reachPhases(t, world.players[0], [[120, MPV_READY], [300, ITEM_LOADING], [900, FIRST_FRAME], [2000, PLAYING]]);
    await world.players[0].emit(EventType.ITEM_END, status('ep-2', 1490));
    await playbackState.stopPlaybackAndWait();

    assert.deepEqual(timingLines(), ['开播耗时（播放项 ep-2）：MPV 就绪 120ms，开始加载 300ms，首帧 900ms，开始出声 2000ms']);
    assert.doesNotMatch(timingLines()[0], /127\.0\.0\.1|nas\.example|session|token/);
});

test('a play that ends before it starts playing logs one startup timing line with only the phases it reached', async (t) => {
    const cases = [
        ['MPV exits', {}, [[120, MPV_READY], [300, ITEM_LOADING]], (player) => player.emit(EventType.EXIT, { code: 4, status: status('', 0) }),
            '开播耗时（播放项 ep-2，没开始播放）：MPV 就绪 120ms，开始加载 300ms'],
        ['playback is stopped', {}, [[120, MPV_READY]], () => playbackState.stopPlaybackAndWait(),
            '开播耗时（播放项 ep-2，没开始播放）：MPV 就绪 120ms'],
        ['MPV fails to start', { playFails: true }, [], () => undefined,
            '开播耗时（播放项 ep-2，没开始播放）：没有到达任何阶段'],
    ];
    for (const [name, options, phases, end, expected] of cases) {
        await t.test(name, async (t) => {
            const timingLines = startupTimingLines(t);
            const world = setup(t, options);
            await world.play({ id: 'ep-2' });

            reachPhases(t, world.players[0], phases);
            await end(world.players[0]);
            await playbackState.stopPlaybackAndWait();

            assert.deepEqual(timingLines(), [expected]);
        });
    }
});

test('without a valid current login the play request fails and the playback run ends', async (t) => {
    const world = setup(t, { connect: async () => { throw new Error('无法找到有效的服务器登录配置'); } });

    await assert.rejects(world.play({ id: 'ep-2' }), /登录配置/);
    assert.equal(playbackState.isPlaying(), false);
});
