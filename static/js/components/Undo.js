import { html, useState, useEffect, useRef } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';

const UNDO_MS = 10000;

/**
 * One-step undo for destructive ledger actions (row delete, import,
 * restore). `offer(message, restore)` shows a status bar with an undo
 * button for 10 seconds; a newer offer replaces the older one.
 */
export function useUndo() {
    const [offer, setOffer] = useState(null);
    const timer = useRef(0);
    useEffect(() => () => clearTimeout(timer.current), []);
    const dismiss = () => { clearTimeout(timer.current); setOffer(null); };
    return {
        offer(message, restore) {
            clearTimeout(timer.current);
            setOffer({ message, restore });
            timer.current = setTimeout(() => setOffer(null), UNDO_MS);
        },
        dismiss,
        current: offer,
    };
}

export function UndoBar({ undo, locale }) {
    const o = undo.current;
    // Always rendered so screen readers announce changes in the live region.
    return html`<div class="undo-bar" role="status" aria-live="polite">
        ${o && html`<span>${o.message}</span>
            <button type="button" class="btn-ghost btn-sm" onClick=${() => { o.restore(); undo.dismiss(); }}>${t(locale, 'undo.action')}</button>
            <button type="button" class="undo-bar__close" aria-label=${t(locale, 'undo.dismiss')} onClick=${undo.dismiss}>×</button>`}
    </div>`;
}
