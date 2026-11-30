const assert = require('node:assert/strict');
const { fakeMpvProcesses } = require('./fakeMpvProcess.cjs');
const ply = require('../../dest/modules/players/index.js');
const { deferred } = require('./fakeQuitApp.cjs');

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

const listed = (items, pos) => Promise.resolve({ items, pos });

const twoItems = () => playlistOf(['item 1', 'item-2']);
const threeItems = () => playlistOf(['item 1', 'item-2', 'item-3']);

function newPlayer(t, { mpvOptions, ...overrides } = {}) {
    const processes = fakeMpvProcesses(mpvOptions);
    const events = [];
    const startup = [];
    const ready = deferred();
    const player = new ply.MpvPlayer({
        createMpvProcess: processes.createMpvProcess,
        onEvent: (type, data) => {
            if (type !== ply.EventType.STARTUP) {
                events.push({ type, data });
                return;
            }
            startup.push(data.phase);
            if (data.phase === ply.StartupPhase.MPV_READY) ready.resolve();
        },
        resumePosition: () => 0,
        loadSubtitles: async () => [],
        ...overrides,
    });
    t.after(() => player.stop());
    return { player, events, startup, processes, mpvReady: ready.promise };
}

async function startPlaying(t, items, overrides) {
    const started = newPlayer(t, overrides);
    assert.equal(await started.player.playList(listed(items, 0)), true);
    return { ...started, mpv: started.processes.last() };
}

function useMockTimers(t) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    return async (ms) => {
        for (let elapsed = 0; elapsed < ms; elapsed += 50) {
            t.mock.timers.tick(50);
            await new Promise((resolve) => setImmediate(resolve));
        }
    };
}

module.exports = { listed, playItem, twoItems, threeItems, newPlayer, startPlaying, useMockTimers };
