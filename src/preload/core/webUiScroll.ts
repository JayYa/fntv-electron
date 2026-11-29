const RESTORE_WINDOW_MS = 3000;

interface ScrollPosition {
    tagName: string;
    className: string;
    index: number;
    scrollTop: number;
}

function elementsLike(position: Pick<ScrollPosition, 'tagName' | 'className'>): Element[] {
    return Array.from(document.getElementsByTagName(position.tagName)).filter(element => element.className === position.className);
}

export function recordScrollPosition(): ScrollPosition | null {
    let scrolled: Element | null = null;
    for (const element of document.querySelectorAll('*')) {
        if (element.scrollTop > (scrolled?.scrollTop ?? 0)) scrolled = element;
    }
    if (scrolled === null) return null;
    const kind = { tagName: scrolled.tagName, className: scrolled.className };
    return { ...kind, index: elementsLike(kind).indexOf(scrolled), scrollTop: scrolled.scrollTop };
}

const USER_SCROLL_EVENTS = ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const;

export function restoreScrollPosition(position: ScrollPosition, onError: (error: unknown) => void): void {
    let restored: Element | null = null;
    const attempt = (): void => {
        try {
            const container = elementsLike(position)[position.index];
            if (container === undefined || container === restored) return;
            container.scrollTop = position.scrollTop;
            if (container.scrollTop >= position.scrollTop) restored = container;
        } catch (error) {
            onError(error);
            stop();
        }
    };
    const observer = new MutationObserver(attempt);
    const timer = setTimeout(stop, RESTORE_WINDOW_MS);
    function stop(): void {
        observer.disconnect();
        clearTimeout(timer);
        for (const type of USER_SCROLL_EVENTS) window.removeEventListener(type, stop, true);
    }
    for (const type of USER_SCROLL_EVENTS) window.addEventListener(type, stop, true);
    observer.observe(document.documentElement, { childList: true, subtree: true });
    attempt();
}
