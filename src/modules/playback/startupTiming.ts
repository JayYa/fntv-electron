import { StartupPhase } from '../players/types';
import * as log from '../logger';

const PHASE_NAMES: Record<StartupPhase, string> = {
    [StartupPhase.MPV_READY]: 'MPV 就绪',
    [StartupPhase.ITEM_LOADING]: '开始加载',
    [StartupPhase.FIRST_FRAME]: '首帧',
    [StartupPhase.PLAYING]: '开始出声',
};

export interface StartupTiming {
    reached(phase: StartupPhase): void;
    ended(): void;
}

export function startupTiming(itemGuid: string): StartupTiming {
    const requestedAt = Date.now();
    const reached: string[] = [];
    let written = false;

    const write = (playing: boolean) => {
        if (written) {
            return;
        }
        written = true;
        const label = playing ? `播放项 ${itemGuid}` : `播放项 ${itemGuid}，没开始播放`;
        const phases = reached.length > 0 ? reached.join('，') : '没有到达任何阶段';
        log.info(`开播耗时（${label}）：${phases}`);
    };

    return {
        reached(phase) {
            if (written) {
                return;
            }
            reached.push(`${PHASE_NAMES[phase]} ${Date.now() - requestedAt}ms`);
            if (phase === StartupPhase.PLAYING) {
                write(true);
            }
        },
        ended() {
            write(false);
        },
    };
}
