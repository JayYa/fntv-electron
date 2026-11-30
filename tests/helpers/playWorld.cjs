const { createPlay } = require('../../dest/modules/playback/play.js');
const playbackState = require('../../dest/modules/playback/playbackState.js');
const { EventType } = require('../../dest/modules/players/types.js');
const { deferred } = require('./fakeQuitApp.cjs');

function playInfo(overrides = {}) {
    return {
        guid: 'ep-2',
        type: 'Episode',
        parent_guid: 'season-1',
        ts: 0,
        media_guid: 'media-ep-2',
        video_guid: 'video-ep-2',
        audio_guid: 'audio-ep-2',
        subtitle_guid: '',
        item: { title: 'Episode 2', tv_title: 'Show', season_number: 1, episode_number: 2, duration: 1500 },
        ...overrides,
    };
}

function listItem(guid, ts = 0) {
    return { guid, title: guid, tv_title: 'Show', season_number: 1, episode_number: 1, ts, duration: 1500 };
}

function fakeFnMedia({ info = playInfo(), episodes = [listItem('ep-1'), listItem('ep-2', 600), listItem('ep-3')], items = [] } = {}) {
    const writes = [];
    const playInfoRequests = [];
    const fnMedia = {
        writes,
        playInfoRequests,
        stored: {},
        saveResult: async () => ({ ok: true }),
        api: {
            getPlayInfo: async (guid) => {
                playInfoRequests.push(guid);
                return { ok: true, data: info };
            },
            getPlayInfoCached: async (guid) => {
                playInfoRequests.push(guid);
                return { ok: true, data: { ...info, guid, media_guid: `media-${guid}` } };
            },
            getEpisodeList: async () => ({ ok: true, data: episodes }),
            getItemList: async () => ({ ok: true, data: { list: items } }),
            savePlayRecord: async (record) => {
                writes.push(['savePlayRecord', record.item_guid, record.ts]);
                fnMedia.lastRecord = record;
                const result = await fnMedia.saveResult(record);
                if (result.ok) fnMedia.stored[record.item_guid] = record.ts;
                return result;
            },
            setWatched: async (guid) => {
                writes.push(['setWatched', guid]);
                return { ok: true };
            },
            getVideoUrl: (mediaGuid) => `https://nas.example:5666/v/api/v1/media/${mediaGuid}`,
            getSubtitle: async () => [],
            downloadSubtitle: async () => [],
        },
    };
    return fnMedia;
}

class FakePlayer {
    constructor(options, playResult = true) {
        this.options = options;
        this.playResult = playResult;
        this.exitStatus = { itemGuid: '', ts: 0, duration: 0, percentage: 0 };
    }
    async playList(list) {
        this.list = list;
        const ended = new Promise((resolve) => { this.endBeforeList = () => resolve(null); });
        let arrived;
        try {
            arrived = await Promise.race([list, ended]);
        } catch (error) {
            this.listError = error;
            return false;
        }
        if (!arrived) return false;
        ({ items: this.items, pos: this.pos } = arrived);
        this.loaded = true;
        return this.playResult;
    }
    stop() {
        if (!this.loaded) {
            this.stopped = true;
            this.endBeforeList?.();
            return;
        }
        this.options.onEvent(EventType.EXIT, { code: 0, status: this.exitStatus });
    }
    exitBeforeList() {
        this.endBeforeList();
    }
    emit(type, data) { return this.options.onEvent(type, data); }
}

function holdPlayInfo(fnMedia) {
    const requested = deferred();
    const released = deferred();
    const getPlayInfo = fnMedia.api.getPlayInfo;
    fnMedia.api.getPlayInfo = async (guid) => {
        requested.resolve();
        await released.promise;
        return getPlayInfo(guid);
    };
    return { requested: requested.promise, release: released.resolve };
}

function setup(t, { fnMedia = fakeFnMedia(), mpvFound = true, connect, playFails = false, newPlayer = (options) => new FakePlayer(options, !playFails), onPlaybackSession = () => undefined, holdsPlayInfo = false } = {}) {
    const world = { fnMedia, players: [], proxyItems: [], prefetches: [] };
    if (holdsPlayInfo) {
        world.heldPlayInfo = holdPlayInfo(fnMedia);
    }
    const play = createPlay({
        connect: connect ?? (async () => ({
            fnapi: fnMedia.api,
            openPlaybackSession: async (itemGuids, prefetch) => {
                world.proxyItems.push(itemGuids);
                world.prefetches.push(prefetch);
                onPlaybackSession();
                return (itemGuid, sourceIndex) => `http://127.0.0.1:1234/${itemGuid}${sourceIndex ? `?sourceIndex=${sourceIndex}` : ''}`;
            },
        })),
        launchPlayer: (options) => {
            if (!mpvFound) return undefined;
            const player = newPlayer(options);
            world.players.push(player);
            return player;
        },
    });
    world.play = (request) => playbackState.runPlayback((run) => play({ sourceIndex: 0, ...request }, run));
    t.after(() => playbackState.stopPlaybackAndWait());
    return world;
}

function startupTimingLines(t) {
    const lines = [];
    t.mock.method(require('../../dest/modules/logger/index.js'), 'info', (...args) => lines.push(args.join(' ')));
    return () => lines.filter((line) => line.startsWith('开播耗时'));
}

module.exports = { playInfo, listItem, fakeFnMedia, setup, startupTimingLines };
