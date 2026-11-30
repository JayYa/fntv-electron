const test = require('node:test');
const assert = require('node:assert/strict');
const playbackState = require('../dest/modules/playback/playbackState.js');
const { fakeFnMedia, setup } = require('./helpers/playWorld.cjs');

const settle = () => new Promise(setImmediate);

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
            assert.equal(world.players[0].items, undefined);
            assert.equal(playbackState.isPlaying(), false);
            assert.deepEqual(world.fnMedia.writes, []);
        });
    }
});

function countingPlayListRequests(fnMedia) {
    const requests = [];
    const getEpisodeList = fnMedia.api.getEpisodeList;
    fnMedia.api.getEpisodeList = (guid) => {
        requests.push(guid);
        return getEpisodeList(guid);
    };
    return requests;
}

test('stopping while the play info is pending stops the player, ends the playback run, asks the NAS nothing more and writes nothing', async (t) => {
    const world = setup(t, { holdsPlayInfo: true });
    const playListRequests = countingPlayListRequests(world.fnMedia);
    const playing = world.play({ id: 'ep-2', restart: true });
    await world.heldPlayInfo.requested;

    await playbackState.stopPlaybackAndWait();
    assert.equal(world.players[0].stopped, true);
    assert.equal(playbackState.isPlaying(), false);

    world.heldPlayInfo.release();
    await playing;
    await settle();
    assert.equal(world.players[0].items, undefined);
    assert.deepEqual(playListRequests, []);
    assert.deepEqual(world.proxyItems, []);
    assert.deepEqual(world.fnMedia.writes, []);
});

test('MPV exiting while the play info is pending ends the playback run, asks the NAS nothing more and writes nothing', async (t) => {
    const world = setup(t, { holdsPlayInfo: true });
    const playListRequests = countingPlayListRequests(world.fnMedia);
    const playing = world.play({ id: 'ep-2', restart: true });
    await world.heldPlayInfo.requested;

    world.players[0].exitBeforeList();
    await playing;
    assert.equal(playbackState.isPlaying(), false);

    world.heldPlayInfo.release();
    await settle();
    assert.equal(world.players[0].items, undefined);
    assert.deepEqual(playListRequests, []);
    assert.deepEqual(world.proxyItems, []);
    assert.deepEqual(world.fnMedia.writes, []);
});
