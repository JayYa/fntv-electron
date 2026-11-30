import type { ApiService } from '../fn_api/api';
import type { ItemListRequest, PlayInfo, PlayListItem, PlayRecord } from '../fn_api/core/types';
import type { FnApiResult } from '../fn_api/core/request';
import { EventHandler, EventType, Player, PlayerEvent, PlayExitData, PlayItem, PlayList, PlayStatusData } from '../players/types';
import * as log from '../logger';
import { isNearEnd, resumePosition } from './nearEnd';
import type { PlaybackPrefetch } from '../proxy_service/playbackSessions';
import type { PlayRequest } from './playRequest';
import type { PlaybackRun } from './playbackState';
import { createWriteQueue, Enqueue, WriteKind } from './writeQueue';
import { PreparePhase, startupTiming, StartupTiming } from './startupTiming';

export type PlayApi = Pick<ApiService,
    'getPlayInfo' | 'getPlayInfoCached' | 'getEpisodeList' | 'getItemList'
    | 'savePlayRecord' | 'setWatched' | 'getVideoUrl' | 'getSubtitle' | 'downloadSubtitle'>;

export type PlaybackUrl = (itemGuid: string, sourceIndex?: number) => string;

type RecordWriter = {
    fnapi: PlayApi;
    playInfo(itemGuid: string): Promise<FnApiResult<PlayInfo>>;
};

type RecordWriterSlot = {
    writer?: RecordWriter;
};

type Launch = {
    readonly enqueue: Enqueue;
    readonly timing: StartupTiming;
    readonly records: RecordWriterSlot;
    over: boolean;
};

export type PlayerOptions = {
    onEvent: EventHandler;
    resumePosition: (item: PlayItem) => number;
    loadSubtitles: (itemGuid: string) => Promise<string[]>;
};

export interface PlayDeps {
    connect(): Promise<{
        fnapi: PlayApi;
        openPlaybackSession(itemGuids: string[], prefetch: PlaybackPrefetch): Promise<PlaybackUrl>;
    }>;
    launchPlayer(options: PlayerOptions): Player | undefined;
}

export function createPlay(deps: PlayDeps): (request: PlayRequest, run: PlaybackRun) => Promise<void> {
    return (request, run) => startPlayback(deps, request, run);
}

async function startPlayback(deps: PlayDeps, request: PlayRequest, run: PlaybackRun): Promise<void> {
    log.info('Play movie event received id:', request.id, ' index:', request.sourceIndex, ' restart:', request.restart === true);
    const timing = startupTiming(request.id);
    let started = false;
    try {
        started = await launchPlayback(deps, request, run, timing);
    } finally {
        if (!started) {
            timing.ended();
        }
    }
}

async function launchPlayback(deps: PlayDeps, request: PlayRequest, run: PlaybackRun, timing: StartupTiming): Promise<boolean> {
    const launch: Launch = { enqueue: createWriteQueue(), timing, records: {}, over: false };
    const player = deps.launchPlayer({
        onEvent: eventHandler(launch, run),
        resumePosition,
        loadSubtitles: (itemGuid) => loadSubtitles(launch.records, itemGuid),
    });
    if (!player) {
        return false;
    }

    const launched = {
        stop: () => {
            launch.over = true;
            player.stop();
        },
    };
    return run.start(launched, async () => {
        const list = preparePlayList(deps, request, launch);
        void list.catch(() => undefined);
        try {
            return await player.playList(list);
        } finally {
            launch.over = true;
        }
    });
}

async function preparePlayList(deps: PlayDeps, { id, sourceIndex, restart }: PlayRequest, launch: Launch): Promise<PlayList | null> {
    const { timing } = launch;
    const { fnapi, openPlaybackSession } = await deps.connect();
    if (launch.over) {
        return null;
    }

    const response = await fnapi.getPlayInfo(id);
    if (launch.over) {
        return null;
    }
    if (!response.ok || !response.data) {
        throw new Error(`获取播放信息失败: ${failureMessage(response)}`);
    }
    const info = response.data;
    log.info('获取播放信息成功:', { guid: info.guid, type: info.type, parent_guid: info.parent_guid || '' });
    timing.startsWith(info.guid);
    timing.reached(PreparePhase.PLAY_INFO);
    launch.records.writer = recordWriter(fnapi, info);

    let playList = await buildPlayList(fnapi, info);
    if (launch.over) {
        return null;
    }
    if (playList.length === 0) {
        log.warn('播放列表为空');
        return null;
    }
    timing.reached(PreparePhase.PLAY_LIST);

    const currentIndex = playList.findIndex(item => item.itemGuid === info.guid);
    if (currentIndex < 0) {
        throw new Error('当前播放项不在生成的播放列表中');
    }

    const selectedSourceIndex = Number.isInteger(sourceIndex) && sourceIndex > 0 ? sourceIndex : 0;
    const urlFor = await openPlaybackSession(playList.map(item => item.itemGuid), { itemGuid: info.guid, sourceIndex: selectedSourceIndex });
    if (launch.over) {
        return null;
    }
    timing.reached(PreparePhase.PLAYBACK_SESSION);
    if (selectedSourceIndex > 0) {
        log.info(`使用指定的播放源索引: ${selectedSourceIndex}`);
    }
    if (restart === true) {
        log.info('从头播放', { itemGuid: info.guid, previousTs: playList[currentIndex].ts });
        const { duration } = playList[currentIndex];
        void launch.enqueue({ itemGuid: info.guid, kind: 'other', write: () => clearPlayRecord(fnapi, info, duration) });
        playList[currentIndex] = { ...playList[currentIndex], ts: 0 };
    }

    playList = playList.map((item, index) => ({
        ...item,
        playLink: index === currentIndex ? urlFor(item.itemGuid, selectedSourceIndex) : urlFor(item.itemGuid),
    }));

    return { items: playList, pos: currentIndex };
}

async function buildPlayList(fnapi: PlayApi, info: PlayInfo): Promise<PlayItem[]> {
    if (info.type === 'Episode' && info.parent_guid) {
        log.info('当前为剧集，尝试获取系列下的所有剧集进行播放');
        const episodeList = await fnapi.getEpisodeList(info.parent_guid);
        if (!episodeList.ok || !episodeList.data) {
            log.error('获取剧集列表失败:', failureMessage(episodeList));
            return [];
        }
        return episodeList.data.map(fromListItem);
    }

    if (info.type === 'Video' && info.parent_guid) {
        log.info('当前为其他视频，添加到播放列表');
        const req: ItemListRequest = {
            parent_guid: info.parent_guid,
            exclude_folder: 1,
            sort_column: 'sort_title',
            sort_type: 'ASC',
        };
        const mediaList = await fnapi.getItemList(req);
        if (!mediaList.ok || !mediaList.data?.list) {
            log.error('获取媒体列表失败:', failureMessage(mediaList));
            return [];
        }
        log.info(`获取媒体列表成功，共 ${mediaList.data.list.length} 项`);
        return mediaList.data.list.map(fromListItem);
    }

    return [{
        itemGuid: info.guid,
        title: info.item.title,
        tvTitle: info.item.tv_title,
        seasonNumber: info.item.season_number,
        episodeNumber: info.item.episode_number,
        ts: info.ts,
        duration: info.item.duration,
        playLink: '',
    }];
}

function failureMessage(result: FnApiResult): string {
    return result.ok ? '服务端没有返回数据' : result.failure.message;
}

function fromListItem(item: PlayListItem): PlayItem {
    return {
        itemGuid: item.guid,
        title: item.title,
        tvTitle: item.tv_title,
        seasonNumber: item.season_number,
        episodeNumber: item.episode_number,
        ts: item.ts,
        duration: item.duration,
        playLink: '',
    };
}

async function loadSubtitles({ writer }: RecordWriterSlot, itemGuid: string): Promise<string[]> {
    return writer ? writer.fnapi.downloadSubtitle(await writer.fnapi.getSubtitle(itemGuid)) : [];
}

function recordWriter(fnapi: PlayApi, started: PlayInfo): RecordWriter {
    return {
        fnapi,
        playInfo: async (itemGuid) => (itemGuid === started.guid ? { ok: true, data: started } : fnapi.getPlayInfoCached(itemGuid)),
    };
}

function buildPlayRecord(fnapi: PlayApi, info: PlayInfo, itemGuid: string, ts: number, duration: number): PlayRecord {
    return {
        item_guid: itemGuid,
        media_guid: info.media_guid,
        video_guid: info.video_guid,
        audio_guid: info.audio_guid,
        subtitle_guid: info.subtitle_guid,
        play_link: new URL(fnapi.getVideoUrl(info.media_guid)).hostname,
        ts,
        duration,
    };
}

async function reportPlayRecord({ fnapi, playInfo }: RecordWriter, status: PlayStatusData): Promise<boolean> {
    const resp = await playInfo(status.itemGuid);
    if (!resp.ok || !resp.data) {
        log.error('获取播放信息失败:', failureMessage(resp));
        return false;
    }

    const record = buildPlayRecord(fnapi, resp.data, status.itemGuid, status.ts, status.duration);
    log.info('播放进度更新:', { item_guid: record.item_guid, ts: record.ts, duration: record.duration });

    const recorded = await fnapi.savePlayRecord(record);
    if (!recorded.ok) {
        log.error('回传播放进度失败:', recorded.failure.message);
        return false;
    }
    return true;
}

async function clearPlayRecord(fnapi: PlayApi, info: PlayInfo, duration: number): Promise<void> {
    const record = buildPlayRecord(fnapi, info, info.guid, 0, duration);
    log.info('从头播放，清零服务端播放进度:', { item_guid: record.item_guid, duration: record.duration });

    const recorded = await fnapi.savePlayRecord(record);
    if (!recorded.ok) {
        log.warn('清零播放进度失败:', recorded.failure.message);
    }
}

async function finishPlayItem(writer: RecordWriter | undefined, status: PlayStatusData): Promise<void> {
    if (!writer || status.itemGuid.length === 0) {
        return;
    }

    await reportPlayRecord(writer, status);

    if (!isNearEnd(status.ts, status.duration)) {
        return;
    }

    const watchedResp = await writer.fnapi.setWatched(status.itemGuid);
    if (!watchedResp.ok) {
        log.error('标记已观看失败:', watchedResp.failure.message);
        return;
    }
    log.info('已标记为已观看:', status.itemGuid);
}

function eventHandler({ enqueue, timing, records }: Launch, run: PlaybackRun) {
    return async (...[type, data]: PlayerEvent) => {
        switch (type) {
            case EventType.PROGRESS: {
                const progress = { ...data };
                const progressWriter = records.writer;
                if (progress.itemGuid.length === 0 || !progressWriter) {
                    log.info('process itemguid is empty');
                    return;
                }
                await enqueue({ itemGuid: progress.itemGuid, kind: 'progress', write: () => reportPlayRecord(progressWriter, progress) });
                break;
            }

            case EventType.ITEM_END: {
                const endedItem = { ...data };
                log.info('播放项结束:', endedItem);
                await enqueue({ itemGuid: endedItem.itemGuid, kind: 'final', write: () => finishPlayItem(records.writer, endedItem) });
                break;
            }

            case EventType.ERROR:
                break;

            case EventType.STARTUP:
                timing.reached(data.phase);
                break;

            case EventType.EXIT:
                timing.ended();
                await run.ended(enqueue({ itemGuid: data.status.itemGuid, kind: exitWriteKind(data), write: () => handleExit(records.writer, data) }));
                break;

            default:
                log.debug('收到播放器事件:', type satisfies never);
                break;
        }
    };
}

function isAbnormalExit(event: PlayExitData): boolean {
    return event.code !== 0;
}

function exitWriteKind(event: PlayExitData): WriteKind {
    return isAbnormalExit(event) ? 'other' : 'final';
}

async function handleExit(writer: RecordWriter | undefined, event: PlayExitData): Promise<void> {
    if (isAbnormalExit(event)) {
        log.error(`播放器异常退出 (code ${event.code})`);
        return;
    }

    log.info('MPV exited with code:', event.code);
    log.info('最后播放位置:', event.status);
    await finishPlayItem(writer, event.status);
}
