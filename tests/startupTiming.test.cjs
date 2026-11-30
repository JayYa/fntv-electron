const test = require('node:test');
const assert = require('node:assert/strict');
const playbackState = require('../dest/modules/playback/playbackState.js');
const { EventType, StartupPhase } = require('../dest/modules/players/types.js');
const { listItem, fakeFnMedia, setup, startupTimingLines } = require('./helpers/playWorld.cjs');
const { startupTiming, PreparePhase } = require('../dest/modules/playback/startupTiming.js');

const { MPV_READY, ITEM_LOADING, FIRST_FRAME, PLAYING } = StartupPhase;
const { PLAY_INFO, PLAY_LIST, PLAYBACK_SESSION } = PreparePhase;

const status = (itemGuid, ts, duration = 1500) => ({ itemGuid, ts, duration, percentage: Math.floor((ts / duration) * 100) });

function timedStartupLines(t) {
    const timingLines = startupTimingLines(t);
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    return timingLines;
}

function reachPhases(t, reach, phases) {
    for (const [ms, phase] of phases) {
        t.mock.timers.setTime(ms);
        reach(phase);
    }
}

const emittedBy = (player) => (phase) => player.emit(EventType.STARTUP, { phase });

test('a play that starts playing logs one startup timing line, with each phase since the play request and the play item that started, and no address or session', async (t) => {
    const timingLines = timedStartupLines(t);
    const world = setup(t);
    await world.play({ id: 'requested-id' });

    reachPhases(t, emittedBy(world.players[0]), [[120, MPV_READY], [300, ITEM_LOADING], [900, FIRST_FRAME], [2000, PLAYING]]);
    await world.players[0].emit(EventType.ITEM_END, status('ep-2', 1490));
    await playbackState.stopPlaybackAndWait();

    assert.deepEqual(timingLines(), ['开播耗时（播放项 ep-2）：播放信息 0ms，播放列表 0ms，播放会话 0ms，MPV 就绪 120ms，开始加载 300ms，首帧 900ms，开始出声 2000ms']);
    assert.doesNotMatch(timingLines()[0], /127\.0\.0\.1|nas\.example|session|token/);
});

test('a play that ends before it starts playing logs one startup timing line with only the phases it reached', async (t) => {
    const cases = [
        ['MPV exits', {}, [[120, MPV_READY], [300, ITEM_LOADING]], (player) => player.emit(EventType.EXIT, { code: 4, status: status('', 0) }),
            '开播耗时（播放项 ep-2，没开始播放）：播放信息 0ms，播放列表 0ms，播放会话 0ms，MPV 就绪 120ms，开始加载 300ms'],
        ['playback is stopped', {}, [[120, MPV_READY]], () => playbackState.stopPlaybackAndWait(),
            '开播耗时（播放项 ep-2，没开始播放）：播放信息 0ms，播放列表 0ms，播放会话 0ms，MPV 就绪 120ms'],
        ['MPV fails to start', { playFails: true }, [], () => undefined,
            '开播耗时（播放项 ep-2，没开始播放）：播放信息 0ms，播放列表 0ms，播放会话 0ms'],
    ];
    for (const [name, options, phases, end, expected] of cases) {
        await t.test(name, async (t) => {
            const timingLines = timedStartupLines(t);
            const world = setup(t, options);
            await world.play({ id: 'ep-2' });

            reachPhases(t, emittedBy(world.players[0]), phases);
            await end(world.players[0]);
            await playbackState.stopPlaybackAndWait();

            assert.deepEqual(timingLines(), [expected]);
        });
    }
});

function failingPlayInfo() {
    const fnMedia = fakeFnMedia();
    fnMedia.api.getPlayInfo = async () => ({ ok: false, failure: { kind: 'failed', message: 'gone' } });
    return fnMedia;
}

test('a play that fails before its play list arrives logs one startup timing line with only the phases it reached', async (t) => {
    const cases = [
        ['play info is unavailable', { fnMedia: failingPlayInfo() }, '开播耗时（播放项 requested-id，没开始播放）：没有到达任何阶段'],
        ['the play list is empty', { fnMedia: fakeFnMedia({ episodes: [] }) }, '开播耗时（播放项 ep-2，没开始播放）：播放信息 0ms'],
        ['the play item is not in the play list', { fnMedia: fakeFnMedia({ episodes: [listItem('ep-1')] }) }, '开播耗时（播放项 ep-2，没开始播放）：播放信息 0ms，播放列表 0ms'],
        ['MPV is not found', { mpvFound: false }, '开播耗时（播放项 requested-id，没开始播放）：没有到达任何阶段'],
        ['there is no valid login', { connect: async () => { throw new Error('无法找到有效的服务器登录配置'); } }, '开播耗时（播放项 requested-id，没开始播放）：没有到达任何阶段'],
    ];
    for (const [name, options, expected] of cases) {
        await t.test(name, async (t) => {
            const timingLines = timedStartupLines(t);
            const world = setup(t, options);
            await world.play({ id: 'requested-id' }).catch(() => undefined);
            await playbackState.stopPlaybackAndWait();

            assert.deepEqual(timingLines(), [expected]);
        });
    }
});

function slowFnMedia(t, delays, options) {
    const fnMedia = fakeFnMedia(options);
    for (const [method, ms] of Object.entries(delays)) {
        const original = fnMedia.api[method];
        fnMedia.api[method] = async (...args) => {
            t.mock.timers.setTime(ms);
            return original(...args);
        };
    }
    return fnMedia;
}

test('a play logs when it got the play info, the play list and the playback session, before the MPV phases', async (t) => {
    const timingLines = timedStartupLines(t);
    const fnMedia = slowFnMedia(t, { getPlayInfo: 40, getEpisodeList: 90 });
    const world = setup(t, { fnMedia, onPlaybackSession: () => t.mock.timers.setTime(130) });
    await world.play({ id: 'ep-2' });

    reachPhases(t, emittedBy(world.players[0]), [[300, MPV_READY], [500, ITEM_LOADING], [900, FIRST_FRAME], [1200, PLAYING]]);
    await playbackState.stopPlaybackAndWait();

    assert.deepEqual(timingLines(), ['开播耗时（播放项 ep-2）：播放信息 40ms，播放列表 90ms，播放会话 130ms，MPV 就绪 300ms，开始加载 500ms，首帧 900ms，开始出声 1200ms']);
});

test('MPV can be ready before the play info, the play list and the playback session arrive, and the line keeps the order they were reached in', async (t) => {
    const timingLines = timedStartupLines(t);
    const fnMedia = fakeFnMedia();
    let releasePlayInfo;
    const playInfoHeld = new Promise((resolve) => { releasePlayInfo = resolve; });
    const getPlayInfo = fnMedia.api.getPlayInfo;
    fnMedia.api.getPlayInfo = (guid) => playInfoHeld.then(() => getPlayInfo(guid));
    const world = setup(t, { fnMedia });
    const playing = world.play({ id: 'ep-2' });
    await new Promise(setImmediate);

    reachPhases(t, emittedBy(world.players[0]), [[60, MPV_READY]]);
    t.mock.timers.setTime(200);
    releasePlayInfo();
    await playing;
    reachPhases(t, emittedBy(world.players[0]), [[300, ITEM_LOADING], [700, FIRST_FRAME], [900, PLAYING]]);
    await playbackState.stopPlaybackAndWait();

    assert.deepEqual(timingLines(), ['开播耗时（播放项 ep-2）：MPV 就绪 60ms，播放信息 200ms，播放列表 200ms，播放会话 200ms，开始加载 300ms，首帧 700ms，开始出声 900ms']);
});

test('a play from the start reaches the playback session without waiting for clearing the play record', async (t) => {
    const timingLines = timedStartupLines(t);
    const fnMedia = slowFnMedia(t, { getPlayInfo: 40, getEpisodeList: 90 });
    let clearDone;
    fnMedia.saveResult = () => new Promise((resolve) => { clearDone = () => resolve({ ok: true }); });
    const world = setup(t, { fnMedia, onPlaybackSession: () => t.mock.timers.setTime(130) });
    await world.play({ id: 'ep-2', restart: true });
    t.mock.timers.setTime(400);
    clearDone();
    await playbackState.stopPlaybackAndWait();

    assert.deepEqual(timingLines(), ['开播耗时（播放项 ep-2，没开始播放）：播放信息 40ms，播放列表 90ms，播放会话 130ms']);
});

test('the phases before MPV are logged in the order they are reached, each at most once, on the same line as the MPV phases', (t) => {
    const timingLines = timedStartupLines(t);
    const timing = startupTiming('ep-2');

    reachPhases(t, timing.reached, [[40, PLAY_INFO], [90, PLAY_LIST], [95, PLAY_LIST], [130, PLAYBACK_SESSION], [140, PLAY_INFO],
        [300, MPV_READY], [310, MPV_READY], [500, ITEM_LOADING], [900, FIRST_FRAME], [1200, PLAYING]]);
    timing.ended();

    assert.deepEqual(timingLines(), ['开播耗时（播放项 ep-2）：播放信息 40ms，播放列表 90ms，播放会话 130ms，MPV 就绪 300ms，开始加载 500ms，首帧 900ms，开始出声 1200ms']);
});

test('a play that ends before it starts playing logs only the phases before MPV it reached, once', (t) => {
    const timingLines = timedStartupLines(t);
    const timing = startupTiming('ep-2');

    reachPhases(t, timing.reached, [[40, PLAY_INFO]]);
    timing.ended();
    timing.ended();

    assert.deepEqual(timingLines(), ['开播耗时（播放项 ep-2，没开始播放）：播放信息 40ms']);
});
