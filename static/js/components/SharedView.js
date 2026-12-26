import { html, useState, useRef } from '../vendor/preact-htm-signals.js';
import { t } from '../i18n.js';

// A share link (?s=) shows someone else's ledger. Viewing it must never
// touch the visitor's own ledger in localStorage: the ledger pages run in
// "shared view" (every persist is skipped) until the visitor explicitly
// saves the shared rows over their own, or goes back to their own rows.
export function useSharedView() {
    const ref = useRef(false);
    const [active, setActive] = useState(false);
    const set = (v) => { ref.current = v; setActive(v); };
    return {
        active,
        /** Read at call time (closures from the first render stay correct). */
        isActive: () => ref.current,
        enter: () => set(true),
        leave: () => {
            set(false);
            // Drop ?s= so a reload shows the visitor's own ledger.
            if (window.location.search) history.replaceState(null, '', window.location.pathname);
        },
    };
}

export function SharedBanner({ locale, count, mineCount, onSave, onBack }) {
    function save() {
        // Native confirm: keyboard operable, Escape cancels, screen-reader safe.
        if (mineCount > 0 && !window.confirm(t(locale, 'share.confirmReplace', { mine: mineCount, count }))) return;
        onSave();
    }
    return html`<div class="card attention-panel" role="status" style="border-left:4px solid var(--link)">
        <div style="font-size:var(--fs-sm)">${t(locale, 'share.viewing', { count })}</div>
        <div style="display:flex; gap:8px; flex-wrap:wrap">
            <button class="btn-sm" onClick=${save}>${t(locale, 'share.saveMine')}</button>
            <button class="btn-ghost btn-sm" onClick=${onBack}>${t(locale, 'share.backMine')}</button>
        </div>
    </div>`;
}
