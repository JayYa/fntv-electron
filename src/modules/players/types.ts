import type { CreateMpvProcess } from './impl/mpvProcess';

export enum EventType {
    PROGRESS = 'progress',
    ERROR = 'error',
    EXIT = 'exit',
    ITEM_END = 'item_end',
    STARTUP = 'startup',
}

export enum StartupPhase {
    MPV_READY = 'mpv_ready',
    ITEM_LOADING = 'item_loading',
    FIRST_FRAME = 'first_frame',
    PLAYING = 'playing',
}

export interface PlayItem {
    itemGuid: string;
    title: string;
    tvTitle: string;
    seasonNumber: number;
    episodeNumber: number;
    ts: number;
    duration: number;
    playLink: string;
}

export type PlayList = {
    items: PlayItem[];
    pos: number;
}

export type PlayStatusData = {
    itemGuid: string;
    ts: number;
    duration: number;
    percentage: number;
}

export type PlayExitData = {
    code: number;
    status: PlayStatusData;
}

export type PlayErrorData = {
    message: string;
}

export type PlayStartupData = {
    phase: StartupPhase;
}

export type PlayerEvent =
    | [type: EventType.PROGRESS, data: PlayStatusData]
    | [type: EventType.ITEM_END, data: PlayStatusData]
    | [type: EventType.ERROR, data: PlayErrorData]
    | [type: EventType.EXIT, data: PlayExitData]
    | [type: EventType.STARTUP, data: PlayStartupData];

export type EventHandler = (...event: PlayerEvent) => void;

export type Config = {
    createMpvProcess: CreateMpvProcess;
    onEvent: EventHandler;
    onVolumeChange?: (volume: number) => void;
    resumePosition: (item: PlayItem) => number;
    loadSubtitles: (itemGuid: string) => Promise<string[]>;
}

export interface Player {
    playList(list: Promise<PlayList | null>): Promise<boolean>;
    stop(): void;
}
