const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const ply = require('../dest/modules/players/index.js');
const { twoItems, newPlayer } = require('./helpers/mpvPlayerWorld.cjs');

function pendingList() {
    let resolve;
    let reject;
    const list = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { list, resolve, reject };
}

test('MPV is ready before the playlist arrives, and loads it from the item it starts at once it does', async (t) => {
    const items = twoItems();
    const pending = pendingList();
    const { player, events, startup, processes } = newPlayer(t);

    const playing = player.playList(pending.list);
    await delay(10);
    const mpv = processes.last();
    assert.deepEqual(startup, [ply.StartupPhase.MPV_READY]);
    assert.deepEqual(mpv.playlists, []);

    pending.resolve({ items, pos: 1 });

    assert.equal(await playing, true);
    assert.deepEqual(mpv.opened, [items[1].playLink]);
    assert.deepEqual(startup, [ply.StartupPhase.MPV_READY, ply.StartupPhase.ITEM_LOADING]);
    assert.deepEqual(events, []);
});

test('a playlist that fails to arrive stops MPV, reports one error and no exit, and fails the play request', async (t) => {
    const pending = pendingList();
    const { player, events, processes } = newPlayer(t);

    const playing = player.playList(pending.list);
    await delay(10);
    pending.reject(new Error('getPlayInfo failed'));

    assert.equal(await playing, false);
    await delay(10);
    assert.equal(processes.last().exited, true);
    assert.deepEqual(events, [{ type: ply.EventType.ERROR, data: { message: 'getPlayInfo failed' } }]);
});

test('stopping once MPV is ready but before the playlist arrives stops MPV, reports nothing and fails the play request', async (t) => {
    const pending = pendingList();
    const { player, events, processes } = newPlayer(t);

    const playing = player.playList(pending.list);
    await delay(10);
    player.stop();

    assert.equal(await playing, false);
    pending.resolve({ items: twoItems(), pos: 0 });
    await delay(10);
    const mpv = processes.last();
    assert.equal(mpv.exited, true);
    assert.deepEqual(mpv.playlists, []);
    assert.deepEqual(events, []);
});

test('MPV exiting on its own before the playlist arrives fails the play request and reports nothing', async (t) => {
    const pending = pendingList();
    const { player, events, processes } = newPlayer(t);

    const playing = player.playList(pending.list);
    await delay(10);
    processes.last().exit(4);

    assert.equal(await playing, false);
    pending.resolve({ items: twoItems(), pos: 0 });
    await delay(10);
    assert.deepEqual(processes.last().playlists, []);
    assert.deepEqual(events, []);
});
