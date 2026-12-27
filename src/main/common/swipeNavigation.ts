import type { WebContents } from 'electron';
import type { NavigationDirection, NavigationState } from '../../public/ipcChannels';

type PageKind = 'loginPage' | 'webUi';

export type SwipeNavigationWebContents = Pick<WebContents, 'navigationHistory' | 'isDestroyed' | 'getURL' | 'on'>;

export interface AttachSwipeNavigationDeps {
    isLoginPageUrl(url: string): boolean;
    pushState(state: NavigationState): void;
    pushGestureEnd(): void;
}

export function readNavigationState(webContents: Pick<WebContents, 'navigationHistory'>): NavigationState {
    return {
        canGoBack: webContents.navigationHistory.canGoBack(),
        canGoForward: webContents.navigationHistory.canGoForward(),
    };
}

export function navigateHistory(
    webContents: Pick<WebContents, 'navigationHistory'>,
    direction: NavigationDirection,
): void {
    if (direction === 'back' && webContents.navigationHistory.canGoBack()) {
        webContents.navigationHistory.goBack();
    } else if (direction === 'forward' && webContents.navigationHistory.canGoForward()) {
        webContents.navigationHistory.goForward();
    }
}

export function attachSwipeNavigation(
    webContents: SwipeNavigationWebContents,
    deps: AttachSwipeNavigationDeps,
): void {
    let previousKind: PageKind | null = null;

    const kindOf = (url: string): PageKind => (deps.isLoginPageUrl(url) ? 'loginPage' : 'webUi');

    const pushStateIfWebUi = (url: string): void => {
        if (webContents.isDestroyed() || deps.isLoginPageUrl(url)) return;
        deps.pushState(readNavigationState(webContents));
    };

    webContents.on('did-navigate', (_event, url) => {
        const currentKind = kindOf(url);
        if (previousKind !== null && previousKind !== currentKind) {
            webContents.navigationHistory.clear();
        }
        previousKind = currentKind;
        pushStateIfWebUi(url);
    });

    webContents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (!isMainFrame) return;
        pushStateIfWebUi(url);
    });

    webContents.on('input-event', (_event, inputEvent) => {
        if (inputEvent.type !== 'gestureFlingStart' && inputEvent.type !== 'gestureScrollEnd') return;
        if (webContents.isDestroyed()) return;
        const url = webContents.getURL();
        if (!url || deps.isLoginPageUrl(url)) return;
        deps.pushGestureEnd();
    });
}
