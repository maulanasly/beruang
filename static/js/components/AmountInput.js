import { html } from '../vendor/preact-htm-signals.js';

// Rupiah-sized figures (800000000) are unreadable without grouping and easy
// to mistype by 10x, so money inputs show locale grouping while typing
// ("800.000.000" in id-ID, "800,000,000" in en-US). The parent keeps the raw
// dot-decimal string ("800000000", "1500.5"), so storage, share links and
// the API payload are unchanged. Drop-in for <input type="number">: onInput
// receives { target: { value: raw } }.

const sepCache = {};
function separators(locale) {
    if (!sepCache[locale]) {
        const parts = new Intl.NumberFormat(locale).formatToParts(12345.6);
        sepCache[locale] = {
            group: parts.find(p => p.type === 'group')?.value || ',',
            decimal: parts.find(p => p.type === 'decimal')?.value || '.',
        };
    }
    return sepCache[locale];
}

/** Display text typed by the user → raw dot-decimal string. */
export function parseAmount(text, locale) {
    const { group, decimal } = separators(locale);
    let s = String(text ?? '').split(group).join('');
    if (decimal !== '.') s = s.replace(/\./g, '').split(decimal).join('.');
    const neg = s.trim().startsWith('-');
    s = s.replace(/[^0-9.]/g, '');
    const dot = s.indexOf('.');
    if (dot !== -1) s = s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, '');
    return (neg ? '-' : '') + s;
}

/** Raw dot-decimal string/number → grouped display text. */
export function formatAmount(raw, locale) {
    if (raw == null || raw === '') return '';
    const { group, decimal } = separators(locale);
    const str = String(raw);
    const neg = str.startsWith('-');
    const [intPart, fracPart] = str.replace('-', '').split('.');
    const grouped = (intPart || (fracPart != null ? '0' : '')).replace(/\B(?=(\d{3})+(?!\d))/g, group);
    return (neg ? '-' : '') + grouped + (fracPart != null ? decimal + fracPart : '');
}

export function AmountInput({ value, onInput, locale = 'id-ID', ...rest }) {
    const handle = (e) => {
        const el = e.currentTarget;
        const caret = el.selectionStart ?? el.value.length;
        // Keep the caret after the same number of digits once regrouped.
        const digitsBefore = el.value.slice(0, caret).replace(/[^0-9]/g, '').length;
        const raw = parseAmount(el.value, locale);
        const next = formatAmount(raw, locale);
        if (el.value !== next) {
            el.value = next;
            let pos = 0, seen = 0;
            while (pos < next.length && seen < digitsBefore) { if (/[0-9]/.test(next[pos])) seen++; pos++; }
            try { el.setSelectionRange(pos, pos); } catch { /* not focusable */ }
        }
        onInput?.({ target: { value: raw } });
    };
    return html`<input type="text" inputmode="decimal" autocomplete="off" spellcheck="false"
        class="amount-input" ...${rest} value=${formatAmount(value, locale)} onInput=${handle} />`;
}
