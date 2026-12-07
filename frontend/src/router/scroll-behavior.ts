import type { RouterScrollBehavior } from 'vue-router';

/** How long a restored position is held while the page renders. */
const SETTLE_MS = 1500;

const USER_SCROLL_EVENTS = [
    'wheel',
    'touchstart',
    'pointerdown',
    'keydown',
] as const;

/**
 * Back and Forward return to where the page was scrolled; every other
 * navigation starts at the top.
 */
export const scrollBehavior: RouterScrollBehavior = (
    _to,
    _from,
    savedPosition,
) => {
    if (!savedPosition) return { left: 0, top: 0 };
    holdPosition(savedPosition.left, savedPosition.top);
    return false;
};

/**
 * The position is restored only if the page is tall enough for it by the
 * first frame after the navigation: a list whose data has to load again
 * would otherwise appear at the top and jump down once its rows arrive, so
 * it stays at the top. A restored position is then held until the page
 * settles, since a refetch can re-render the list and briefly leave the page
 * too short for it, unless the user scrolls or the page changes first.
 */
function holdPosition(left: number, top: number): void {
    const page = currentPage();
    const deadline = performance.now() + SETTLE_MS;
    let stopped = false;

    const stop = (): void => {
        stopped = true;
        for (const type of USER_SCROLL_EVENTS) {
            globalThis.removeEventListener(type, stop, true);
        }
    };
    for (const type of USER_SCROLL_EVENTS) {
        globalThis.addEventListener(type, stop, {
            capture: true,
            passive: true,
        });
    }

    let restored = false;
    const step = (beforeFirstFrame: boolean): void => {
        if (stopped) return;
        if (currentPage() !== page || performance.now() > deadline) {
            stop();
            return;
        }
        const maxTop =
            document.documentElement.scrollHeight - globalThis.innerHeight;
        if (maxTop >= top) {
            if (Math.abs(globalThis.scrollY - top) > 1) {
                globalThis.scrollTo({ left, top, behavior: 'instant' });
            }
            restored = true;
        } else if (!restored) {
            // The window still has the previous page's offset.
            globalThis.scrollTo({ left: 0, top: 0, behavior: 'instant' });
            if (!beforeFirstFrame) {
                stop();
                return;
            }
        }
        requestAnimationFrame(() => {
            step(false);
        });
    };
    step(true);
}

/** Changes when the user leaves the page, but not when a list rewrites its query. */
function currentPage(): string {
    const position = (globalThis.history.state as { position?: number } | null)
        ?.position;
    return `${String(position)}:${globalThis.location.pathname}`;
}
