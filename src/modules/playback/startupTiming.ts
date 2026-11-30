import { StartupPhase } from '../players/types';
import * as log from '../logger';

export enum PreparePhase {
    PLAY_INFO = 'play_info',
    PLAY_LIST = 'play_list',
    PLAYBACK_SESSION = 'playback_session',
}

type Phase = PreparePhase | StartupPhase;

const PHASE_NAMES: Record<Phase, string> = {
    [PreparePhase.PLAY_INFO]: '播放信息',
    [PreparePhase.PLAY_LIST]: '播放列表',
    [PreparePhase.PLAYBACK_SESSION]: '播放会话',
    [StartupPhase.MPV_READY]: 'MPV 就绪',
    [StartupPhase.ITEM_LOADING]: '开始加载',
    [StartupPhase.FIRST_FRAME]: '首帧',
    [StartupPhase.PLAYING]: '开始出声',
};

export interface StartupTiming {
    startsWith(itemGuid: string): void;
    reached(phase: Phase): void;
    ended(): void;
}

export function startupTiming(requestedItemGuid: string): StartupTiming {
    let itemGuid = requestedItemGuid;
    const requestedAt = Date.now();
    const reached = new Map<Phase, number>();
    let written = false;

    const write = (playing: boolean) => {
        if (written) {
            return;
        }
        written = true;
        const label = playing ? `播放项 ${itemGuid}` : `播放项 ${itemGuid}，没开始播放`;
        const phases = reached.size > 0
            ? [...reached].map(([phase, ms]) => `${PHASE_NAMES[phase]} ${ms}ms`).join('，')
            : '没有到达任何阶段';
        log.info(`开播耗时（${label}）：${phases}`);
    };

    return {
        startsWith(startItemGuid) {
            itemGuid = startItemGuid;
        },
        reached(phase) {
            if (written || reached.has(phase)) {
                return;
            }
            reached.set(phase, Date.now() - requestedAt);
            if (phase === StartupPhase.PLAYING) {
                write(true);
            }
        },
        ended() {
            write(false);
        },
    };
}
