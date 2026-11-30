const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const playbackState = require('../dest/modules/playback/playbackState.js');
const { MpvPlayer } = require('../dest/modules/players/index.js');
const { fakeMpvProcesses } = require('./helpers/fakeMpvProcess.cjs');
const { fakeFnMedia, setup, startupTimingLines } = require('./helpers/playWorld.cjs');

function withMpvPlayer(processes) {
    return (options) => new MpvPlayer({ createMpvProcess: processes.createMpvProcess, ...options });
}

async function playInMpv(t, request) {
    const processes = fakeMpvProcesses();
    const world = setup(t, { newPlayer: withMpvPlayer(processes) });
    await world.play(request);
    await delay(10);
    return { world, mpv: processes.last() };
}

test('MPV is started and ready while the play info is still pending, and opens episode 2 once it arrives', async (t) => {
    const timingLines = startupTimingLines(t);
    const processes = fakeMpvProcesses();
    const world = setup(t, { holdsPlayInfo: true, newPlayer: withMpvPlayer(processes) });
    const playing = world.play({ id: 'ep-2' });
    await world.heldPlayInfo.requested;

    const mpv = processes.last();
    assert.equal(mpv.started, true);
    assert.deepEqual(mpv.opened, []);

    world.heldPlayInfo.release();
    await playing;
    await delay(10);
    assert.deepEqual(mpv.opened, ['http://127.0.0.1:1234/ep-2']);
    await playbackState.stopPlaybackAndWait();

    assert.match(timingLines()[0], /^开播耗时（播放项 ep-2，没开始播放）：MPV 就绪 \d+ms，播放信息 \d+ms，播放列表 \d+ms，播放会话 \d+ms/);
});

test('play info the NAS fails to give is logged once, as a failure to load the play list, and MPV is stopped', async (t) => {
    const lines = [];
    t.mock.method(require('../dest/modules/logger/index.js'), 'error', (...args) => lines.push(args.map(String).join(' ')));
    const fnMedia = fakeFnMedia();
    fnMedia.api.getPlayInfo = async () => ({ ok: false, failure: { kind: 'failed', message: 'gone' } });
    const processes = fakeMpvProcesses();
    const world = setup(t, { fnMedia, newPlayer: withMpvPlayer(processes) });
    await world.play({ id: 'ep-2' });
    await processes.last().whenExited;

    assert.equal(playbackState.isPlaying(), false);
    assert.deepEqual(lines, ['加载播放列表失败: Error: 获取播放信息失败: gone']);
});

test('MPV starting to play episode 2 and then moving on to episode 3 logs one startup timing line for episode 2', async (t) => {
    const timingLines = startupTimingLines(t);
    const { mpv } = await playInMpv(t, { id: 'ep-2' });

    for (const link of ['http://127.0.0.1:1234/ep-2', 'http://127.0.0.1:1234/ep-3']) {
        mpv.emitProperty('path', link);
        mpv.emitProperty('video-out-params', { w: 1920, h: 1080 });
        mpv.emitProperty('core-idle', false);
    }
    await playbackState.stopPlaybackAndWait();

    assert.equal(timingLines().length, 1);
    for (const phase of ['播放信息', '播放列表', '播放会话', 'MPV 就绪', '开始加载', '首帧', '开始出声']) {
        assert.match(timingLines()[0], new RegExp(`^开播耗时（播放项 ep-2）：.*${phase} \\d+ms`));
    }
});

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

test('closing MPV after it opened episode 2 where it was left, but before it started playing, writes nothing', async (t) => {
    const { world, mpv } = await playInMpv(t, { id: 'ep-2' });
    mpv.emitSeek(600);
    await delay(0);
    await playbackState.stopPlaybackAndWait();

    assert.deepEqual(mpv.startPositions, [600]);
    assert.deepEqual(mpv.seeks, []);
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
