import { useState, useEffect } from './vendor/preact-htm-signals.js';

// SVG charts used a fixed 640-wide viewBox inside height="220", so on a
// desktop card the plot letterboxed into the middle ~55% of its frame.
// Charts now draw at the real card width: one shared ResizeObserver on
// <main> publishes the inner card width (main minus card padding + border).
const CARD_INSET = 38;
const MIN = 300, MAX = 1160, FALLBACK = 640;
let width = FALLBACK;
const subs = new Set();
let observer = null;

function measure(el) {
    const next = Math.max(MIN, Math.min(MAX, Math.round(el.clientWidth - CARD_INSET)));
    if (next !== width) { width = next; subs.forEach(fn => fn(width)); }
}
function ensureObserver() {
    if (observer || typeof ResizeObserver === 'undefined') return;
    const main = document.getElementById('main');
    if (!main) return;
    measure(main);
    observer = new ResizeObserver(() => measure(main));
    observer.observe(main);
}

/** Current inner width of a full-width card, in CSS px. */
export function useChartWidth() {
    ensureObserver();
    const [w, setW] = useState(width);
    useEffect(() => {
        ensureObserver();
        subs.add(setW);
        if (w !== width) setW(width);
        return () => subs.delete(setW);
    }, []);
    return w;
}
