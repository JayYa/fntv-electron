const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const playbackState = require('../dest/modules/playback/playbackState.js');
const { MpvPlayer } = require('../dest/modules/players/index.js');
const { fakeMpvProcesses } = require('./helpers/fakeMpvProcess.cjs');
const { setup } = require('./helpers/playWorld.cjs');

function withMpvPlayer() {
    const processes = fakeMpvProcesses();
    return { processes, newPlayer: (options) => new MpvPlayer({ createMpvProcess: processes.createMpvProcess, ...options }) };
}

async function playInMpv(t, request) {
    const mpv = withMpvPlayer();
    const world = setup(t, { newPlayer: mpv.newPlayer });
    await world.play(request);
    await delay(10);
    return { world, mpv: mpv.processes.last() };
}

test('closing MPV before episode 2 starts playing writes nothing but a requested restart', async (t) => {
    const cases = [
        [false, []],
        [true, [['savePlayRecord', 'ep-2', 0]]],
    ];
    for (const [restart, expectedWrites] of cases) {
        const { world, mpv } = await playInMpv(t, { id: 'ep-2', restart });
        await playbackState.stopPlaybackAndWait();

        assert.deepEqual(mpv.opened, ['http://127.0.0.1:1234/ep-2']);
        assert.deepEqual(world.fnMedia.writes, expectedWrites);
    }
});

test('closing MPV after it seeked episode 2 to where it was left, but before it started playing, writes nothing', async (t) => {
    const { world, mpv } = await playInMpv(t, { id: 'ep-2' });
    mpv.emitSeek(600);
    await delay(0);
    await playbackState.stopPlaybackAndWait();

    assert.deepEqual(mpv.seeks, [600]);
    assert.deepEqual(world.fnMedia.writes, []);
});

test('closing MPV after the episode started playing writes progress and where it was left, and near the end marks it watched', async (t) => {
    const cases = [
        [600, [['savePlayRecord', 'ep-2', 600], ['savePlayRecord', 'ep-2', 600]]],
        [1490, [['savePlayRecord', 'ep-2', 1490], ['savePlayRecord', 'ep-2', 1490], ['setWatched', 'ep-2']]],
    ];
    for (const [seconds, expectedWrites] of cases) {
        const { world, mpv } = await playInMpv(t, { id: 'ep-2' });
        mpv.emitTimePosition(seconds);
        await delay(0);
        await playbackState.stopPlaybackAndWait();

        assert.deepEqual(world.fnMedia.writes, expectedWrites);
    }
});
