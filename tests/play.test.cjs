const test = require('node:test');
const assert = require('node:assert/strict');
const playbackState = require('../dest/modules/playback/playbackState.js');
const { EventType } = require('../dest/modules/players/types.js');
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

test('the player is launched with the play list still pending, and loads it once the play info and the play list arrive', async (t) => {
    const fnMedia = fakeFnMedia();
    const info = deferred();
    const getPlayInfo = fnMedia.api.getPlayInfo;
    fnMedia.api.getPlayInfo = (guid) => info.promise.then(() => getPlayInfo(guid));
    const world = setup(t, { fnMedia });
    const playing = world.play({ id: 'ep-2' });
    await settle();

    assert.equal(world.players.length, 1);
    assert.ok(world.players[0].list instanceof Promise);
    assert.equal(world.players[0].items, undefined);

    info.resolve();
    await playing;
    assert.deepEqual(world.players[0].items.map((item) => item.itemGuid), ['ep-1', 'ep-2', 'ep-3']);
    assert.equal(world.players[0].pos, 1);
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

test('the Proxy prefetches the stream of the requested play item and its chosen media source', async (t) => {
    const chosen = setup(t);
    await chosen.play({ id: 'ep-2', sourceIndex: 2 });
    assert.deepEqual(chosen.prefetches, [{ itemGuid: 'ep-2', sourceIndex: 2 }]);
    await playbackState.stopPlaybackAndWait();

    const invalid = setup(t);
    await invalid.play({ id: 'ep-2', sourceIndex: -1 });
    assert.deepEqual(invalid.prefetches, [{ itemGuid: 'ep-2', sourceIndex: 0 }]);
});

test('the player resumes from the play record unless it is near end', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2' });

    const { options, items } = world.players[0];
    assert.equal(options.resumePosition(items[1]), 600);
    assert.equal(options.resumePosition({ ...items[1], ts: 1480 }), 0);
});

test('restart launches the player before clearing the play record completes, and the clear is written before the first progress', async (t) => {
    const fnMedia = fakeFnMedia();
    const clearing = deferred();
    fnMedia.saveResult = (record) => (record.ts === 0 ? clearing.promise : Promise.resolve({ ok: true }));
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2', restart: true });

    assert.equal(world.players.length, 1);
    const { options, items } = world.players[0];
    assert.equal(options.resumePosition(items[1]), 0);

    const progress = world.players[0].emit(EventType.PROGRESS, status('ep-2', 30));
    await settle();
    assert.deepEqual(fnMedia.writes, [['savePlayRecord', 'ep-2', 0]]);

    clearing.resolve({ ok: true });
    await progress;
    assert.deepEqual(fnMedia.writes, [['savePlayRecord', 'ep-2', 0], ['savePlayRecord', 'ep-2', 30]]);
    assert.equal(fnMedia.stored['ep-2'], 30);
});

test('restart still plays and reports progress when clearing the play record fails, with one warning', async (t) => {
    const warnings = [];
    t.mock.method(require('../dest/modules/logger/index.js'), 'warn', (...args) => warnings.push(args.join(' ')));
    const fnMedia = fakeFnMedia();
    fnMedia.saveResult = async (record) => (record.ts === 0 ? { ok: false, failure: { kind: 'failed', message: 'network down' } } : { ok: true });
    const world = setup(t, { fnMedia });
    await world.play({ id: 'ep-2', restart: true });

    assert.equal(world.players.length, 1);
    assert.equal(world.players[0].items[1].ts, 0);
    await world.players[0].emit(EventType.PROGRESS, status('ep-2', 30));
    assert.equal(fnMedia.stored['ep-2'], 30);
    assert.deepEqual(warnings, ['清零播放进度失败: network down']);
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

test('the requested play item reports progress and leaves with the play info fetched at start, other play items still ask for it', async (t) => {
    const world = setup(t);
    await world.play({ id: 'ep-2' });
    assert.deepEqual(world.fnMedia.playInfoRequests, ['ep-2']);

    await world.players[0].emit(EventType.PROGRESS, status('ep-2', 700));
    assert.deepEqual(world.fnMedia.playInfoRequests, ['ep-2']);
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

    await world.players[0].emit(EventType.ITEM_END, status('ep-2', 1490));
    assert.deepEqual(world.fnMedia.playInfoRequests, ['ep-2']);
    assert.deepEqual(world.fnMedia.writes.slice(-2), [['savePlayRecord', 'ep-2', 1490], ['setWatched', 'ep-2']]);

    await world.players[0].emit(EventType.PROGRESS, status('ep-3', 30));
    assert.deepEqual(world.fnMedia.playInfoRequests, ['ep-2', 'ep-3']);
    assert.deepEqual([world.fnMedia.lastRecord.item_guid, world.fnMedia.lastRecord.media_guid], ['ep-3', 'media-ep-3']);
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

test('when MPV is not found the playback run ends without reading the current login or asking the NAS', async (t) => {
    let connects = 0;
    const world = setup(t, { mpvFound: false, connect: async () => { connects += 1; throw new Error('unexpected'); } });
    await world.play({ id: 'ep-2' });

    assert.equal(connects, 0);
    assert.deepEqual(world.fnMedia.playInfoRequests, []);
    assert.equal(playbackState.isPlaying(), false);
});

function failingStep(step) {
    const fnMedia = fakeFnMedia();
    const failed = async () => ({ ok: false, failure: { kind: 'failed', message: 'gone' } });
    const steps = {
        login: () => ({ connect: async () => { throw new Error('无法找到有效的服务器登录配置'); } }),
        'play info': () => { fnMedia.api.getPlayInfo = failed; },
        'play list': () => { fnMedia.api.getEpisodeList = failed; },
        'empty play list': () => { fnMedia.api.getEpisodeList = async () => ({ ok: true, data: [] }); },
        'playback session': () => ({ onPlaybackSession: () => { throw new Error('proxy down'); } }),
    };
    return { fnMedia, ...steps[step]() };
}

test('a failed step before the play list arrives stops the launched player and ends the playback run without writing', async (t) => {
    for (const step of ['login', 'play info', 'play list', 'empty play list', 'playback session']) {
        await t.test(step, async (t) => {
            const world = setup(t, failingStep(step));
            await world.play({ id: 'ep-2', restart: true });

            assert.equal(world.players.length, 1);
            assert.ok(world.players[0].listError instanceof Error);
            assert.equal(world.players[0].items, undefined);
            assert.equal(playbackState.isPlaying(), false);
            assert.deepEqual(world.fnMedia.writes, []);
        });
    }
});

test('stopping while the play list is still pending stops the player, ends the playback run and writes nothing', async (t) => {
    const fnMedia = fakeFnMedia();
    const info = deferred();
    const getPlayInfo = fnMedia.api.getPlayInfo;
    fnMedia.api.getPlayInfo = (guid) => info.promise.then(() => getPlayInfo(guid));
    const world = setup(t, { fnMedia });
    const playing = world.play({ id: 'ep-2' });
    await settle();

    await playbackState.stopPlaybackAndWait();
    assert.equal(world.players[0].stopped, true);
    assert.equal(playbackState.isPlaying(), false);

    info.resolve();
    await playing;
    await settle();
    assert.equal(world.players[0].items, undefined);
    assert.deepEqual(fnMedia.writes, []);
});
