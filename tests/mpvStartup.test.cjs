const test = require('node:test');
const assert = require('node:assert/strict');
const ply = require('../dest/modules/players/index.js');
const { listed, playItem, twoItems, threeItems, newPlayer, startPlaying } = require('./helpers/mpvPlayerWorld.cjs');

const { MPV_READY, ITEM_LOADING, FIRST_FRAME, PLAYING } = ply.StartupPhase;
const videoOutput = (w, h) => ({ w, h, pixelformat: 'yuv420p' });

test('a play reports its startup phases for the item it starts at in order, once each, and none for later items', async (t) => {
    const items = threeItems();
    const { player, startup, processes } = newPlayer(t, {
        mpvOptions: { onLoadPlaylist: () => processes.last().emitProperty('video-out-params', videoOutput(960, 480)) },
    });
    assert.equal(await player.playList(listed(items, 1)), true);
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

    assert.equal(await player.playList(listed([playItem], 0)), false);

    assert.deepEqual(startup, []);
});
