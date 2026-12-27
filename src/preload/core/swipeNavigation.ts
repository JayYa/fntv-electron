import type { NavigationDirection, NavigationState } from '../../public/ipcChannels';
import { onPush, request } from './ipc';
import logger from './logger';
import { createSwipeIndicator } from './swipeIndicator';

const TRIGGER_THRESHOLD_PX = 120;
const SETTLE_TIMEOUT_MS = 140;
const COOLDOWN_MS = 450;
const OVERFLOW_TOLERANCE_PX = 1;

const HORIZONTAL_SCROLL_VALUES = new Set(['auto', 'scroll', 'overlay']);

type GesturePhase = 'idle' | 'locked-out' | 'tracking';

function elementFromTarget(target: EventTarget | null): Element | null {
    if (target instanceof Element) return target;
    if (target instanceof Node) return target.parentElement;
    return null;
}

function isInsideHorizontalScrollable(target: EventTarget | null): boolean {
    let current = elementFromTarget(target);
    while (current !== null) {
        const overflowX = window.getComputedStyle(current).overflowX;
        if (HORIZONTAL_SCROLL_VALUES.has(overflowX) && current.scrollWidth > current.clientWidth + OVERFLOW_TOLERANCE_PX) {
            return true;
        }
        current = current.parentElement;
    }
    return false;
}

function hasModifierKey(event: WheelEvent): boolean {
    return event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
}

export function installSwipeNavigation(): void {
    const indicator = createSwipeIndicator();
    let navState: NavigationState = { canGoBack: false, canGoForward: false };
    let phase: GesturePhase = 'idle';
    let direction: NavigationDirection = 'back';
    let distance = 0;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let cooldownUntil = 0;

    const canNavigate = (dir: NavigationDirection): boolean =>
        dir === 'back' ? navState.canGoBack : navState.canGoForward;

    const resetGesture = (): void => {
        if (settleTimer !== undefined) {
            clearTimeout(settleTimer);
            settleTimer = undefined;
        }
        if (phase === 'tracking') {
            indicator.hide();
        }
        phase = 'idle';
        distance = 0;
    };

    const settleGesture = (): void => {
        settleTimer = undefined;
        const shouldNavigate = phase === 'tracking' && distance >= TRIGGER_THRESHOLD_PX && canNavigate(direction);
        const targetDirection = direction;
        if (phase === 'tracking') {
            indicator.hide();
        }
        phase = 'idle';
        distance = 0;
        if (!shouldNavigate) return;
        cooldownUntil = Date.now() + COOLDOWN_MS;
        request('navigate-history', targetDirection).catch((error: unknown) => {
            logger.warn('滑动导航失败:', error);
        });
    };

    const scheduleSettle = (): void => {
        if (settleTimer !== undefined) clearTimeout(settleTimer);
        settleTimer = setTimeout(settleGesture, SETTLE_TIMEOUT_MS);
    };

    const onWheel = (event: WheelEvent): void => {
        if (Date.now() < cooldownUntil) return;

        if (Boolean(document.fullscreenElement) || hasModifierKey(event)) {
            resetGesture();
            return;
        }

        scheduleSettle();

        if (phase === 'locked-out') return;

        if (phase === 'idle') {
            if (isInsideHorizontalScrollable(event.target)) {
                phase = 'locked-out';
                return;
            }
            const absX = Math.abs(event.deltaX);
            const absY = Math.abs(event.deltaY);
            if (absX === 0 || absY >= absX) {
                phase = 'locked-out';
                return;
            }
            const nextDirection: NavigationDirection = event.deltaX < 0 ? 'back' : 'forward';
            if (!canNavigate(nextDirection)) {
                phase = 'locked-out';
                return;
            }
            phase = 'tracking';
            direction = nextDirection;
            distance = absX;
            indicator.update(direction, distance / TRIGGER_THRESHOLD_PX, distance >= TRIGGER_THRESHOLD_PX);
            return;
        }

        const signedDelta = direction === 'back' ? -event.deltaX : event.deltaX;
        distance = Math.max(0, distance + signedDelta);
        if (distance === 0) {
            indicator.hide();
            return;
        }
        indicator.update(direction, distance / TRIGGER_THRESHOLD_PX, distance >= TRIGGER_THRESHOLD_PX);
    };

    onPush('navigation-state', (state) => {
        navState = state;
    });

    request('get-navigation-state').then(
        (state) => { navState = state; },
        (error: unknown) => logger.warn('获取导航状态失败:', error),
    );

    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
}
