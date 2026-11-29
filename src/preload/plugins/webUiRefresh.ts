import { onPush } from '../core/ipc';
import logger from '../core/logger';
import { detectDetailRoute } from '../core/playTarget';
import { recordScrollPosition, restoreScrollPosition } from '../core/webUiScroll';

const HOME_PATH = '/v';
const MISSING_ROUTE = '/v/fntv-web-ui-refresh';

function detourFor(location: Location): string | null {
    if (location.pathname === HOME_PATH || location.pathname === `${HOME_PATH}/`) return MISSING_ROUTE;
    return detectDetailRoute(location.href) === null ? null : HOME_PATH;
}

function navigateInPlace(url: string, state: unknown): void {
    window.history.replaceState(state, '', url);
    window.dispatchEvent(new PopStateEvent('popstate', { state }));
}

function warnFailure(error: unknown): void {
    logger.warn('刷新网页端失败:', error);
}

function refreshWebUi(): void {
    try {
        const detour = detourFor(window.location);
        if (detour === null) return;
        const url = window.location.href;
        const state: unknown = window.history.state;
        const scrollPosition = recordScrollPosition();
        navigateInPlace(detour, state);
        setTimeout(() => {
            try {
                navigateInPlace(url, state);
                if (scrollPosition !== null) restoreScrollPosition(scrollPosition, warnFailure);
            } catch (error) {
                warnFailure(error);
            }
        }, 0);
    } catch (error) {
        warnFailure(error);
    }
}

if (window.location.protocol !== 'file:') {
    onPush('web-ui-refresh', refreshWebUi);
}

export {};
