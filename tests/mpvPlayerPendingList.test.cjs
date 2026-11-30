const test = require('node:test');
const assert = require('node:assert/strict');
const ply = require('../dest/modules/players/index.js');
const { twoItems, newPlayer } = require('./helpers/mpvPlayerWorld.cjs');
const { deferred } = require('./helpers/fakeQuitApp.cjs');

const settle = () => new Promise(setImmediate);

function loggedLines(t) {
    const lines = [];
    const logger = require('../dest/modules/logger/index.js');
    for (const level of ['error', 'warn']) {
        t.mock.method(logger, level, (...args) => lines.push([level, args.map(String).join(' ')]));
    }
    return lines;
}

test('MPV is ready before the playlist arrives, and loads it from the item it starts at once it does', async (t) => {
    const items = twoItems();
    const list = deferred();
    const { player, events, startup, processes, mpvReady } = newPlayer(t);

    const playing = player.playList(list.promise);
    await mpvReady;
    const mpv = processes.last();
    assert.deepEqual(mpv.playlists, []);

    list.resolve({ items, pos: 1 });

    assert.equal(await playing, true);
    assert.deepEqual(mpv.opened, [items[1].playLink]);
    assert.deepEqual(startup, [ply.StartupPhase.MPV_READY, ply.StartupPhase.ITEM_LOADING]);
    assert.deepEqual(events, []);
});

test('a playlist that fails to arrive is a failure to load the playlist: MPV is stopped, one error is logged and reported, no exit, and the play request fails', async (t) => {
    const lines = loggedLines(t);
    const list = deferred();
    const { player, events, processes, mpvReady } = newPlayer(t);

    const playing = player.playList(list.promise);
    await mpvReady;
    list.reject(new Error('获取播放信息失败: gone'));

    assert.equal(await playing, false);
    await processes.last().whenExited;
    assert.deepEqual(events, [{ type: ply.EventType.ERROR, data: { message: '获取播放信息失败: gone' } }]);
    assert.deepEqual(lines, [['error', '加载播放列表失败: Error: 获取播放信息失败: gone']]);
});

test('a playlist that arrives with nothing to play stops MPV and fails the play request without reporting anything', async (t) => {
    const lines = loggedLines(t);
    const list = deferred();
    const { player, events, processes, mpvReady } = newPlayer(t);

    const playing = player.playList(list.promise);
    await mpvReady;
    list.resolve(null);

    assert.equal(await playing, false);
    await processes.last().whenExited;
    assert.deepEqual(processes.last().playlists, []);
    assert.deepEqual(events, []);
    assert.deepEqual(lines, []);
});

test('stopping once MPV is ready but before the playlist arrives stops MPV, reports nothing and fails the play request', async (t) => {
    const list = deferred();
    const { player, events, processes, mpvReady } = newPlayer(t);

    const playing = player.playList(list.promise);
    await mpvReady;
    player.stop();

    assert.equal(await playing, false);
    list.resolve({ items: twoItems(), pos: 0 });
    await settle();
    const mpv = processes.last();
    assert.equal(mpv.exited, true);
    assert.deepEqual(mpv.playlists, []);
    assert.deepEqual(events, []);
});

test('MPV exiting on its own before the playlist arrives fails the play request and reports nothing', async (t) => {
    const list = deferred();
    const { player, events, processes, mpvReady } = newPlayer(t);

    const playing = player.playList(list.promise);
    await mpvReady;
    processes.last().exit(4);

    assert.equal(await playing, false);
    list.resolve({ items: twoItems(), pos: 0 });
    await settle();
    assert.deepEqual(processes.last().playlists, []);
    assert.deepEqual(events, []);
});
