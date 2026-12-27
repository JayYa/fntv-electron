import type { NavigationDirection } from '../../public/ipcChannels';

const INDICATOR_ID = 'fntv-swipe-indicator';
const MAX_OFFSET_PX = 56;
const HIDDEN_OFFSET_PX = -48;

const BACK_ARROW_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M15 6L9 12L15 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const FORWARD_ARROW_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M9 6L15 12L9 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export interface SwipeIndicator {
    update(direction: NavigationDirection, progress: number, ready: boolean): void;
    hide(): void;
}

function ensureElement(): HTMLElement | null {
    const existing = document.getElementById(INDICATOR_ID);
    if (existing instanceof HTMLElement) return existing;
    if (!document.body) return null;

    const el = document.createElement('div');
    el.id = INDICATOR_ID;
    el.dataset.visible = 'false';
    el.dataset.direction = '';
    el.dataset.ready = 'false';
    el.style.cssText = [
        'position:fixed',
        'top:50%',
        'width:44px',
        'height:44px',
        'border-radius:9999px',
        'display:flex',
        'align-items:center',
        'justify-content:center',
        'pointer-events:none',
        'z-index:99998',
        'backdrop-filter:blur(12px)',
        'box-shadow:0 4px 16px rgba(0,0,0,0.35)',
        'color:#ffffff',
        'opacity:0',
        'transition:opacity 0.12s ease, background-color 0.12s ease, transform 0.08s ease-out',
    ].join(';');
    document.body.appendChild(el);
    return el;
}

export function createSwipeIndicator(): SwipeIndicator {
    let currentDirection: NavigationDirection | null = null;

    return {
        update(direction, progress, ready) {
            const el = ensureElement();
            if (!el) return;

            const clamped = Math.max(0, Math.min(1, progress));
            if (currentDirection !== direction) {
                currentDirection = direction;
                el.innerHTML = direction === 'back' ? BACK_ARROW_SVG : FORWARD_ARROW_SVG;
                if (direction === 'back') {
                    el.style.left = '0px';
                    el.style.right = 'auto';
                } else {
                    el.style.right = '0px';
                    el.style.left = 'auto';
                }
            }

            const offset = HIDDEN_OFFSET_PX + clamped * (MAX_OFFSET_PX - HIDDEN_OFFSET_PX);
            const signedX = direction === 'back' ? offset : -offset;
            const scale = ready ? 1.08 : 0.92 + clamped * 0.08;

            el.dataset.visible = 'true';
            el.dataset.direction = direction;
            el.dataset.ready = ready ? 'true' : 'false';
            el.style.opacity = String(0.25 + clamped * 0.75);
            el.style.backgroundColor = ready ? 'rgba(59, 130, 246, 0.92)' : 'rgba(24, 24, 27, 0.78)';
            el.style.transform = `translate3d(${signedX.toFixed(1)}px, -50%, 0) scale(${scale.toFixed(2)})`;
        },

        hide() {
            const el = document.getElementById(INDICATOR_ID);
            if (!(el instanceof HTMLElement)) return;

            const direction = currentDirection ?? 'back';
            const signedX = direction === 'back' ? HIDDEN_OFFSET_PX : -HIDDEN_OFFSET_PX;
            el.dataset.visible = 'false';
            el.dataset.ready = 'false';
            el.style.opacity = '0';
            el.style.transform = `translate3d(${signedX}px, -50%, 0) scale(0.9)`;
        },
    };
}
