const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { fakeMpvProcesses } = require('./helpers/fakeMpvProcess.cjs');
const ply = require('../dest/modules/players/index.js');

const playItem = {
    itemGuid: 'item-1',
    title: 'Episode 1',
    playLink: 'http://127.0.0.1/stream',
    ts: 0,
    duration: 100,
};

function playlistOf(itemGuids) {
    return itemGuids.map((itemGuid) => ({
        ...playItem,
        itemGuid,
        playLink: `http://127.0.0.1:1234/api/v1/playvideo/${encodeURIComponent(itemGuid)}?session=s`,
        duration: 1500,
    }));
}

const twoItems = () => playlistOf(['item 1', 'item-2']);
const threeItems = () => playlistOf(['item 1', 'item-2', 'item-3']);

function newPlayer(t, { mpvOptions, ...overrides } = {}) {
    const processes = fakeMpvProcesses(mpvOptions);
    const events = [];
    const startup = [];
    const player = new ply.MpvPlayer({
        createMpvProcess: processes.createMpvProcess,
        onEvent: (type, data) => (type === ply.EventType.STARTUP ? startup.push(data.phase) : events.push({ type, data })),
        resumePosition: () => 0,
        loadSubtitles: async () => [],
        ...overrides,
    });
    t.after(() => player.stop());
    return { player, events, startup, processes };
}

async function startPlaying(t, items, overrides) {
    const started = newPlayer(t, overrides);
    assert.equal(await started.player.playList(items, 0), true);
    return { ...started, mpv: started.processes.last() };
}

const types = (events) => events.map(({ type }) => type);

function holdPlaylistLoad() {
    let markRequested;
    let release;
    const requested = new Promise((resolve) => { markRequested = resolve; });
    const onLoadPlaylist = () => {
        markRequested();
        return new Promise((resolve) => { release = resolve; });
    };
    return { onLoadPlaylist, requested, release: () => release() };
}

test('stopping before MPV finishes starting fails the play request and reports nothing', async (t) => {
    const { player, events } = newPlayer(t, { mpvOptions: { startPending: true } });

    const playing = player.playList([playItem], 0);
    player.stop();

    assert.equal(await playing, false);
    await delay(10);
    assert.deepEqual(events, []);
});

test('MPV that fails to start fails the play request with one error and no exit', async (t) => {
    const { player, events } = newPlayer(t, { mpvOptions: { startError: new Error('spawn EACCES') } });

    assert.equal(await player.playList([playItem], 0), false);

    assert.deepEqual(events, [{ type: ply.EventType.ERROR, data: { message: 'spawn EACCES' } }]);
});

test('stopping the player reports its exit only once MPV has exited, with the latest progress', async (t) => {
    const items = twoItems();
    const { player, events, mpv } = await startPlaying(t, items);
    mpv.emitTimePosition(250);
    await delay(0);
    mpv.emitSeek(300);

    player.stop();
    assert.deepEqual(types(events), [ply.EventType.PROGRESS, ply.EventType.PROGRESS]);
    await delay(10);

    assert.deepEqual(events.slice(2), [{
        type: ply.EventType.EXIT,
        data: { code: 0, status: { itemGuid: 'item 1', ts: 300, duration: 1500, percentage: 40 } },
    }]);
});

const noItem = { itemGuid: '', ts: 0, duration: 0, percentage: 0 };

test('a resume seek before the current item has started playing reports no progress, and stopping reports the exit without a play item', async (t) => {
    const { player, events, mpv } = await startPlaying(t, twoItems());
    mpv.emitSeek(600);

    player.stop();
    await delay(10);

    assert.deepEqual(events, [{
        type: ply.EventType.EXIT,
        data: { code: 0, status: noItem },
    }]);
});

test('an item MPV moves on from before it started playing ends no play item, even after a resume seek', async (t) => {
    for (const resumeSeek of [false, true]) {
        const items = twoItems();
        const { events, mpv } = await startPlaying(t, items);
        if (resumeSeek) mpv.emitSeek(600);

        mpv.path = items[1].playLink;
        mpv.emitProperty('playlist-pos', 1);
        mpv.emitProperty('path', items[1].playLink);
        await delay(0);

        assert.deepEqual(types(events).filter((type) => type === ply.EventType.ITEM_END), []);
    }
});

test('an item that started playing, then one MPV leaves before it starts: only the first ends, and the exit has no play item', async (t) => {
    const items = threeItems();
    const { player, events, mpv } = await startPlaying(t, items);
    mpv.emitTimePosition(1400);
    await delay(0);

    for (const index of [1, 2]) {
        mpv.path = items[index].playLink;
        mpv.emitProperty('playlist-pos', index);
        mpv.emitProperty('path', items[index].playLink);
    }
    player.stop();
    await delay(10);

    assert.deepEqual(events.filter(({ type }) => type !== ply.EventType.PROGRESS), [
        { type: ply.EventType.ITEM_END, data: { itemGuid: 'item 1', ts: 1400, duration: 1500, percentage: 40 } },
        { type: ply.EventType.EXIT, data: { code: 0, status: noItem } },
    ]);
});

test('stopping while the playlist is still loading lets MPV start and reports its exit once it has exited', async (t) => {
    const heldLoad = holdPlaylistLoad();
    const { player, events } = newPlayer(t, { mpvOptions: { onLoadPlaylist: heldLoad.onLoadPlaylist } });

    const playing = player.playList(twoItems(), 1);
    await heldLoad.requested;
    player.stop();
    heldLoad.release();

    assert.equal(await playing, true);
    await delay(10);
    assert.deepEqual(events.map(({ type, data }) => ({ type, code: data.code })), [{ type: ply.EventType.EXIT, code: 0 }]);
});

test('progress MPV reports while playing reaches the caller at most once every 15 seconds', async (t) => {
    const items = twoItems();
    const { events, mpv } = await startPlaying(t, items);
    mpv.path = items[0].playLink;
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    t.after(() => { Date.now = realNow; });

    for (const [seconds, later] of [[100, 0], [101, 14999], [102, 1], [103, 5000]]) {
        now += later;
        mpv.emitTimePosition(seconds);
        await delay(0);
    }

    assert.deepEqual(events.map(({ type, data }) => [type, data.ts]), [
        [ply.EventType.PROGRESS, 100],
        [ply.EventType.PROGRESS, 102],
    ]);
});

test('MPV exiting on its own ends the player with its exit code and no separate error', async (t) => {
    const { events, mpv } = await startPlaying(t, twoItems());

    mpv.exit(4);

    assert.deepEqual(events.map(({ type, data }) => ({ type, code: data.code })), [{ type: ply.EventType.EXIT, code: 4 }]);
});

test('event data stays as emitted after the player moves on to the next item', async (t) => {
    const items = twoItems();
    const { events, mpv } = await startPlaying(t, items);
    mpv.emitProperty('playlist-pos', 0);

    mpv.path = items[0].playLink;
    mpv.emitTimePosition(600);
    await delay(0);
    mpv.emitSeek(700);
    mpv.emitProperty('playlist-pos', 1);

    const expected = { itemGuid: 'item 1', duration: 1500, percentage: 40 };
    assert.deepEqual(
        events.map(({ type, data }) => ({ type, ...data })),
        [
            { type: ply.EventType.PROGRESS, ...expected, ts: 600 },
            { type: ply.EventType.PROGRESS, ...expected, ts: 700 },
            { type: ply.EventType.ITEM_END, ...expected, ts: 700 },
        ],
    );
});

test('an item starting seeks to the position the caller gives for it, with its latest progress', async (t) => {
    const items = twoItems();
    const asked = [];
    const { mpv } = await startPlaying(t, items, {
        resumePosition: (item) => {
            asked.push([item.itemGuid, item.ts]);
            return item.itemGuid === 'item 1' ? item.ts : 0;
        },
    });

    mpv.emitTimePosition(600);
    await delay(0);
    mpv.emitProperty('path', items[1].playLink);
    mpv.emitProperty('path', items[0].playLink);
    await delay(300);

    assert.deepEqual(asked, [['item 1', 0], ['item-2', 0], ['item 1', 600]]);
    assert.deepEqual(mpv.seeks, [600]);
});

test('subtitles the caller loads for an item are added to MPV', async (t) => {
    const items = twoItems();
    const { mpv } = await startPlaying(t, items, {
        loadSubtitles: async (itemGuid) => [`/tmp/${itemGuid}.zh@1.srt`],
    });

    mpv.emitProperty('path', items[1].playLink);
    await delay(0);

    assert.deepEqual(mpv.subtitles, ['/tmp/item 1.zh@1.srt', '/tmp/item-2.zh@1.srt']);
});

test('a path that is not a play item in the playlist is ignored', async (t) => {
    const asked = [];
    const { events, mpv } = await startPlaying(t, twoItems(), {
        resumePosition: (item) => { asked.push(item.itemGuid); return 0; },
        loadSubtitles: async (itemGuid) => { asked.push(itemGuid); return []; },
    });
    await delay(0);
    const askedForPlaylistStart = [...asked];

    mpv.emitProperty('path', 'C:\\Temp\\mpv_playlist_1.m3u8');
    mpv.path = 'C:\\Temp\\mpv_playlist_1.m3u8';
    mpv.emitTimePosition(5);
    await delay(0);

    assert.deepEqual(asked, askedForPlaylistStart);
    assert.deepEqual(events, []);
});

test('playList resolves only once MPV has loaded the item it starts at', async (t) => {
    const heldLoad = holdPlaylistLoad();
    const { player } = newPlayer(t, { mpvOptions: { onLoadPlaylist: heldLoad.onLoadPlaylist } });

    let settled = false;
    const playing = player.playList(twoItems(), 1).then((ok) => {
        settled = true;
        return ok;
    });

    await heldLoad.requested;
    await delay(10);
    assert.equal(settled, false);

    heldLoad.release();
    assert.equal(await playing, true);
});

test('starting past the first item opens only that item and ends no play item', async (t) => {
    const items = threeItems();
    const asked = [];
    const { player, events, processes } = newPlayer(t, {
        resumePosition: (item) => { asked.push(item.itemGuid); return 0; },
        loadSubtitles: async (itemGuid) => { asked.push(`subtitles ${itemGuid}`); return []; },
    });

    assert.equal(await player.playList(items, 2), true);
    const mpv = processes.last();
    await delay(10);

    assert.deepEqual(mpv.opened, [items[2].playLink]);
    assert.deepEqual(asked, ['item-3', 'subtitles item-3']);
    assert.deepEqual(events, []);
});

test('starting at the first item of a one-item playlist opens that item', async (t) => {
    const { events, mpv } = await startPlaying(t, [playItem]);

    assert.deepEqual(mpv.opened, [playItem.playLink]);
    assert.deepEqual(events, []);
});

test('a playlist that fails to load after MPV started stops MPV and reports one error and nothing more', async (t) => {
    const onLoadPlaylist = () => Promise.reject(new Error('loadlist failed'));
    const { player, events, processes } = newPlayer(t, { mpvOptions: { onLoadPlaylist } });

    assert.equal(await player.playList(twoItems(), 1), false);
    const mpv = processes.last();
    await delay(10);
    player.stop();

    assert.equal(mpv.exited, true);
    assert.deepEqual(events, [{ type: ply.EventType.ERROR, data: { message: 'loadlist failed' } }]);
});

test('the playlist the caller passes in is left unchanged while MPV reports progress', async (t) => {
    const items = twoItems();
    const before = structuredClone(items);
    const { mpv } = await startPlaying(t, items);

    mpv.path = items[0].playLink;
    mpv.emitProperty('path', items[0].playLink);
    mpv.emitTimePosition(600);
    await delay(0);
    mpv.emitSeek(700);

    assert.deepEqual(items, before);
});

test('the item a play starts at opens at the position the caller gives for it, with no seek', async (t) => {
    const { mpv } = await startPlaying(t, twoItems(), { resumePosition: (item) => (item.itemGuid === 'item 1' ? 600 : 0) });
    await delay(50);

    assert.deepEqual(mpv.startPositions, [600]);
    assert.equal(mpv.seekAttempts, 0);
});

test('the item a play starts at opens with no start position when the caller gives 0 for it', async (t) => {
    const { mpv } = await startPlaying(t, twoItems(), { resumePosition: (item) => (item.itemGuid === 'item 1' ? 0 : 300) });
    await delay(50);

    assert.deepEqual(mpv.startPositions, [0]);
    assert.equal(mpv.seekAttempts, 0);
});

const resumeAt = (positions) => ({ resumePosition: (item) => positions[item.itemGuid] ?? 0 });
const resumeItem2At300 = resumeAt({ 'item 1': 600, 'item-2': 300 });

function moveOn(mpv, item, pos) {
    mpv.path = item.playLink;
    mpv.emitProperty('playlist-pos', pos);
    mpv.emitProperty('path', item.playLink);
}

test('MPV moving on to the next item seeks to the position the caller gives for that item', async (t) => {
    const items = twoItems();
    const { mpv } = await startPlaying(t, items, resumeItem2At300);

    moveOn(mpv, items[1], 1);
    await delay(300);

    assert.deepEqual(mpv.startPositions, [600]);
    assert.deepEqual(mpv.seeks, [300]);
});

function useMockTimers(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    return async (ms) => {
        for (let elapsed = 0; elapsed < ms; elapsed += 50) {
            t.mock.timers.tick(50);
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
}

test('a resume seek MPV rejects at first is retried every 250ms until MPV accepts it, once', async (t) => {
    const items = twoItems();
    const { mpv } = await startPlaying(t, items, { ...resumeItem2At300, mpvOptions: { seekFailures: 3 } });
    const advance = useMockTimers(t);

    moveOn(mpv, items[1], 1);
    await advance(950);
    assert.equal(mpv.seekAttempts, 3);
    await advance(100);

    assert.equal(mpv.seekAttempts, 4);
    assert.deepEqual(mpv.seeks, [300]);
    await advance(1000);
    assert.equal(mpv.seekAttempts, 4);
});

test('a resume seek still being retried stops once MPV moves on to another play item', async (t) => {
    const items = threeItems();
    const { mpv } = await startPlaying(t, items, { ...resumeItem2At300, mpvOptions: { seekFailures: Infinity } });
    const advance = useMockTimers(t);

    moveOn(mpv, items[1], 1);
    await advance(600);
    moveOn(mpv, items[2], 2);
    const attemptsWhenMovedOn = mpv.seekAttempts;
    mpv.seekFailures = 0;
    await advance(1000);

    assert.equal(mpv.seekAttempts, attemptsWhenMovedOn);
    assert.deepEqual(mpv.seeks, []);
});

test('a resume seek MPV keeps rejecting is given up after 30 seconds', async (t) => {
    const items = twoItems();
    const { events, mpv } = await startPlaying(t, items, { ...resumeItem2At300, mpvOptions: { seekFailures: Infinity } });
    const advance = useMockTimers(t);

    moveOn(mpv, items[1], 1);
    await advance(29_000);
    const attemptsBeforeLimit = mpv.seekAttempts;
    await advance(2_000);
    const attemptsAtLimit = mpv.seekAttempts;
    await advance(1_000);

    assert.ok(attemptsAtLimit > attemptsBeforeLimit);
    assert.equal(mpv.seekAttempts, attemptsAtLimit);
    assert.deepEqual(types(events), []);
});

const { MPV_READY, ITEM_LOADING, FIRST_FRAME, PLAYING } = ply.StartupPhase;
const videoOutput = (w, h) => ({ w, h, pixelformat: 'yuv420p' });

test('a play reports its startup phases for the item it starts at in order, once each, and none for later items', async (t) => {
    const items = threeItems();
    const { player, startup, processes } = newPlayer(t, {
        mpvOptions: { onLoadPlaylist: () => processes.last().emitProperty('video-out-params', videoOutput(960, 480)) },
    });
    assert.equal(await player.playList(items, 1), true);
    const mpv = processes.last();

    for (const index of [1, 1, 2]) {
        mpv.emitProperty('path', items[index].playLink);
        mpv.emitProperty('video-out-params', videoOutput(1920, 1080));
        mpv.emitProperty('core-idle', true);
        mpv.emitProperty('core-idle', false);
    }

    assert.deepEqual(startup, [MPV_READY, ITEM_LOADING, FIRST_FRAME, PLAYING]);
});

test('startup phases stop once MPV moves on from the item it starts at before that item plays', async (t) => {
    const items = twoItems();
    const { startup, mpv } = await startPlaying(t, items);

    mpv.emitProperty('playlist-pos', 1);
    mpv.emitProperty('path', items[1].playLink);
    mpv.emitProperty('video-out-params', videoOutput(1920, 1080));
    mpv.emitProperty('core-idle', false);

    assert.deepEqual(startup, [MPV_READY, ITEM_LOADING]);
});

test('MPV that fails to start reports no startup phase', async (t) => {
    const { player, startup } = newPlayer(t, { mpvOptions: { startError: new Error('spawn EACCES') } });

    assert.equal(await player.playList([playItem], 0), false);

    assert.deepEqual(startup, []);
});
