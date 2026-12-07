const DRAG_DISTANCE_PX = 4;

let pressedAt: { x: number; y: number } | undefined;

// Registered once for the whole page: a click handler only sees where the
// pointer was released, and needs to know where it went down.
document.addEventListener(
    'pointerdown',
    (event) => {
        pressedAt = { x: event.clientX, y: event.clientY };
    },
    { capture: true, passive: true },
);

/**
 * Whether a click finishes a drag that selected text inside the clicked
 * element. Clickable rows use this to let people select and copy what they
 * show without opening it.
 *
 * The pointer has to have moved: pressing on some elements, links among them,
 * leaves an earlier selection in place, and a plain click there must still
 * open the row.
 */
export function endsTextSelection(event: Event | undefined): boolean {
    if (!(event instanceof MouseEvent) || pressedAt === undefined) return false;

    const moved = Math.hypot(
        event.clientX - pressedAt.x,
        event.clientY - pressedAt.y,
    );
    if (moved < DRAG_DISTANCE_PX) return false;

    const selection = globalThis.getSelection();
    if (!selection || selection.isCollapsed || selection.toString() === '') {
        return false;
    }

    const element = event.currentTarget ?? event.target;
    if (!(element instanceof Node)) return false;

    return (
        element.contains(selection.anchorNode) ||
        element.contains(selection.focusNode)
    );
}
