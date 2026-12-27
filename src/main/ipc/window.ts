import { mainWindow } from '../common/mainWindow';
import { platformBehavior } from '../../public/platform';
import type { NavigationDirection } from '../../public/ipcChannels';
import * as log from '../../modules/logger';
import { type ChannelHandlers, InvalidPayload, noPayload } from './adapter';

function parseDirection(raw: unknown): NavigationDirection {
    if (raw === 'back' || raw === 'forward') return raw;
    throw new InvalidPayload('导航方向必须是 back 或 forward');
}

export const windowHandlers: Pick<
    ChannelHandlers,
    'window-minimize' | 'window-maximize' | 'window-close' | 'get-title-bar' | 'get-navigation-state' | 'navigate-history'
> = {
    'window-minimize': {
        parse: noPayload,
        handle() {
            log.info('窗口控制: 最小化');
            mainWindow.minimize();
        },
    },
    'window-maximize': {
        parse: noPayload,
        handle() {
            log.info('窗口控制: 最大化或还原');
            mainWindow.toggleMaximized();
        },
    },
    'window-close': {
        parse: noPayload,
        handle() {
            log.info('窗口控制: 关闭');
            mainWindow.close();
        },
    },
    'get-title-bar': { parse: noPayload, handle: () => platformBehavior().titleBar },
    'get-navigation-state': {
        parse: noPayload,
        handle: () => mainWindow.navigationState(),
    },
    'navigate-history': {
        parse: parseDirection,
        handle(direction) {
            mainWindow.navigateHistory(direction);
        },
    },
};
