import type { NavigationDirection } from '../../public/ipcChannels';

const INDICATOR_ID = 'fntv-swipe-indicator';
const STYLE_ID = 'fntv-swipe-indicator-style';
const MAX_OFFSET_PX = 56;
const HIDDEN_OFFSET_PX = -48;

const BACK_ARROW_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M15 6L9 12L15 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const FORWARD_ARROW_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M9 6L15 12L9 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const INDICATOR_CSS = `
#${INDICATOR_ID} {
    position: fixed;
    top: 50%;
    width: 44px;
    height: 44px;
    border-radius: 9999px;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
    z-index: 99998;
    backdrop-filter: blur(12px);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
    color: #ffffff;
    background-color: rgba(24, 24, 27, 0.78);
    opacity: 0;
    transition: opacity 0.12s ease, background-color 0.12s ease, transform 0.08s ease-out;
}
#${INDICATOR_ID}[data-direction="back"] {
    left: 0;
    right: auto;
}
#${INDICATOR_ID}[data-direction="forward"] {
    right: 0;
    left: auto;
}
#${INDICATOR_ID}[data-ready="true"] {
    background-color: rgba(59, 130, 246, 0.92);
}
#${INDICATOR_ID}[data-visible="false"] {
    opacity: 0;
}
`;

export interface SwipeIndicator {
    update(direction: NavigationDirection, progress: number): void;
    hide(): void;
}

function ensureStyle(): void {
    if (document.getElementById(STYLE_ID)) return;
    const container = document.head ?? document.body;
    if (!container) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = INDICATOR_CSS;
    container.appendChild(style);
}

function ensureElement(): HTMLElement | null {
    const existing = document.getElementById(INDICATOR_ID);
    if (existing instanceof HTMLElement) return existing;
    if (!document.body) return null;

    ensureStyle();
    const el = document.createElement('div');
    el.id = INDICATOR_ID;
    el.dataset.visible = 'false';
    el.dataset.direction = '';
    el.dataset.ready = 'false';
    document.body.appendChild(el);
    return el;
}

export function createSwipeIndicator(): SwipeIndicator {
    return {
        update(direction, progress) {
            const el = ensureElement();
            if (!el) return;

            const clamped = Math.max(0, Math.min(1, progress));
            const ready = clamped >= 1;
            if (el.dataset.direction !== direction) {
                el.dataset.direction = direction;
                el.innerHTML = direction === 'back' ? BACK_ARROW_SVG : FORWARD_ARROW_SVG;
            }

            const offset = HIDDEN_OFFSET_PX + clamped * (MAX_OFFSET_PX - HIDDEN_OFFSET_PX);
            const signedX = direction === 'back' ? offset : -offset;
            const scale = ready ? 1.08 : 0.92 + clamped * 0.08;

            el.dataset.visible = 'true';
            el.dataset.ready = ready ? 'true' : 'false';
            el.style.opacity = String(0.25 + clamped * 0.75);
            el.style.transform = `translate3d(${signedX.toFixed(1)}px, -50%, 0) scale(${scale.toFixed(2)})`;
        },

        hide() {
            const el = document.getElementById(INDICATOR_ID);
            if (!(el instanceof HTMLElement)) return;

            const signedX = el.dataset.direction === 'forward' ? -HIDDEN_OFFSET_PX : HIDDEN_OFFSET_PX;
            el.dataset.visible = 'false';
            el.dataset.ready = 'false';
            el.style.opacity = '0';
            el.style.transform = `translate3d(${signedX}px, -50%, 0) scale(0.9)`;
        },
    };
}
