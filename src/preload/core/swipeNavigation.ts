import type { NavigationDirection, NavigationState } from '../../public/ipcChannels';
import { onPush, request } from './ipc';
import logger from './logger';
import { createSwipeIndicator } from './swipeIndicator';

const TRIGGER_THRESHOLD_PX = 120;
const AXIS_DECISION_PX = 8;
const VERTICAL_ABORT_MIN_PX = 24;
const SETTLE_TIMEOUT_MS = 140;
const HIDE_AFTER_TRIGGER_MS = 120;
const COOLDOWN_MS = 450;
const OVERFLOW_TOLERANCE_PX = 1;
const FLING_MIN_PEAK_DELTA = 28;
const FLING_DECAY_FRAMES = 5;
const FLING_MIN_STRICT_DROPS = 3;
const FLING_DECAY_RATIO = 0.75;

const HORIZONTAL_SCROLL_VALUES = new Set(['auto', 'scroll', 'overlay']);

type GesturePhase = 'idle' | 'detecting' | 'locked-out' | 'tracking';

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
    let receivedPush = false;
    let phase: GesturePhase = 'idle';
    let direction: NavigationDirection = 'back';
    let distance = 0;
    let verticalDistance = 0;
    let pendingX = 0;
    let pendingY = 0;
    let peakDelta = 0;
    let prevSignedDelta = 0;
    let decayFrames = 0;
    let strictDrops = 0;
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    let cooldownUntil = 0;

    const canNavigate = (dir: NavigationDirection): boolean =>
        dir === 'back' ? navState.canGoBack : navState.canGoForward;

    const clearSettleTimer = (): void => {
        if (settleTimer !== undefined) {
            clearTimeout(settleTimer);
            settleTimer = undefined;
        }
    };

    const clearHideTimer = (): void => {
        if (hideTimer !== undefined) {
            clearTimeout(hideTimer);
            hideTimer = undefined;
        }
    };

    const clearTrackingCounters = (): void => {
        distance = 0;
        verticalDistance = 0;
        pendingX = 0;
        pendingY = 0;
        peakDelta = 0;
        prevSignedDelta = 0;
        decayFrames = 0;
        strictDrops = 0;
    };

    const resetGesture = (): void => {
        clearSettleTimer();
        if (phase === 'tracking') {
            clearHideTimer();
            indicator.hide();
        }
        phase = 'idle';
        clearTrackingCounters();
    };

    const scheduleUnlock = (): void => {
        clearSettleTimer();
        settleTimer = setTimeout(resetGesture, SETTLE_TIMEOUT_MS);
    };

    const lockOutGesture = (hideIndicator = true): void => {
        if (hideIndicator && phase === 'tracking') {
            clearHideTimer();
            indicator.hide();
        }
        phase = 'locked-out';
        clearTrackingCounters();
        scheduleUnlock();
    };

    const triggerNavigation = (targetDirection: NavigationDirection): void => {
        clearHideTimer();
        indicator.update(targetDirection, 1);
        lockOutGesture(false);
        cooldownUntil = Date.now() + COOLDOWN_MS;
        hideTimer = setTimeout(() => {
            hideTimer = undefined;
            indicator.hide();
        }, HIDE_AFTER_TRIGGER_MS);
        request('navigate-history', targetDirection).catch((error: unknown) => {
            logger.warn('滑动导航失败:', error);
        });
    };

    const settleOnFingerLift = (): void => {
        if (phase === 'tracking' && distance >= TRIGGER_THRESHOLD_PX && canNavigate(direction)) {
            triggerNavigation(direction);
            return;
        }
        if (phase === 'tracking' || phase === 'detecting') {
            lockOutGesture(true);
        }
    };

    const renderIndicator = (): void => {
        if (distance <= 0) {
            clearHideTimer();
            indicator.hide();
            return;
        }
        clearHideTimer();
        indicator.update(direction, distance / TRIGGER_THRESHOLD_PX);
    };

    const enteredFastFling = (signedDelta: number, deltaY: number): boolean => {
        if (signedDelta > peakDelta) {
            peakDelta = signedDelta;
            decayFrames = 0;
            strictDrops = 0;
        } else if (signedDelta > 0 && Math.abs(deltaY) <= 1 && signedDelta <= prevSignedDelta) {
            decayFrames += 1;
            if (signedDelta < prevSignedDelta) strictDrops += 1;
        } else {
            decayFrames = 0;
            strictDrops = 0;
        }
        prevSignedDelta = signedDelta;
        return (
            distance >= TRIGGER_THRESHOLD_PX
            && peakDelta >= FLING_MIN_PEAK_DELTA
            && decayFrames >= FLING_DECAY_FRAMES
            && strictDrops >= FLING_MIN_STRICT_DROPS
            && signedDelta <= peakDelta * FLING_DECAY_RATIO
        );
    };

    const onWheel = (event: WheelEvent): void => {
        if (Date.now() < cooldownUntil || Boolean(document.fullscreenElement) || hasModifierKey(event)) {
            lockOutGesture();
            return;
        }

        if (phase === 'locked-out') {
            scheduleUnlock();
            return;
        }

        if (phase === 'idle') {
            if (isInsideHorizontalScrollable(event.target)) {
                lockOutGesture();
                return;
            }
            phase = 'detecting';
            pendingX = 0;
            pendingY = 0;
        }

        if (phase === 'detecting') {
            scheduleUnlock();
            pendingX += event.deltaX;
            pendingY += event.deltaY;
            const absX = Math.abs(pendingX);
            const absY = Math.abs(pendingY);
            if (Math.max(absX, absY) < AXIS_DECISION_PX) return;
            if (absY >= absX) {
                lockOutGesture();
                return;
            }
            const nextDirection: NavigationDirection = pendingX < 0 ? 'back' : 'forward';
            if (!canNavigate(nextDirection)) {
                lockOutGesture();
                return;
            }
            clearSettleTimer();
            phase = 'tracking';
            direction = nextDirection;
            distance = absX;
            verticalDistance = absY;
            peakDelta = absX;
            prevSignedDelta = absX;
            decayFrames = 0;
            strictDrops = 0;
            renderIndicator();
            return;
        }

        if (!canNavigate(direction)) {
            lockOutGesture();
            return;
        }

        const signedDelta = direction === 'back' ? -event.deltaX : event.deltaX;
        distance = Math.max(0, distance + signedDelta);
        verticalDistance += Math.abs(event.deltaY);
        if (verticalDistance > Math.max(distance, VERTICAL_ABORT_MIN_PX)) {
            lockOutGesture();
            return;
        }
        renderIndicator();
        if (enteredFastFling(signedDelta, event.deltaY)) {
            settleOnFingerLift();
        }
    };

    onPush('navigation-state', (state) => {
        receivedPush = true;
        navState = state;
        if (phase === 'tracking' && !canNavigate(direction)) {
            lockOutGesture();
        }
    });

    onPush('swipe-gesture-end', settleOnFingerLift);

    request('get-navigation-state').then(
        (state) => {
            if (!receivedPush) navState = state;
        },
        (error: unknown) => logger.warn('获取导航状态失败:', error),
    );

    window.addEventListener('wheel', onWheel, { capture: true, passive: true });
    window.addEventListener('blur', resetGesture);
}
