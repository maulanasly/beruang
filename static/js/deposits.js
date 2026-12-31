// Deposit rows: { date, amount, interest_rate (percent), term_months,
// maturity_date ('' = start + term), rollover (1 = funded by an earlier
// deposit) }. Interest math lives in src/calc/bankdeposit.rs.

/** LPS guarantee caps for rupiah deposits (apps.lps.go.id/lpsrate). */
export const LPS = { bankPct: 4.25, bprPct: 6.5, until: '2027-01-31', maxPerBank: 2_000_000_000 };
/** PP 131/2000: no tax while deposits and savings total at most this. */
export const TAX_FREE_LIMIT_IDR = 7_500_000;
export const DEFAULT_RATE_PCT = 4;

export function addMonths(dateString, months) {
    if (!dateString) return '';
    const [year, month, day] = String(dateString).split('-').map(Number);
    const total = year * 12 + (month - 1) + Number(months);
    const y = Math.floor(total / 12), m = (total % 12) + 1;
    // Clamp to month-end (Jan 31 + 1mo → Feb 28/29, never Feb 31).
    const lastDay = new Date(y, m, 0).getDate();
    const pad = (n) => String(n).padStart(2, '0');
    return `${y}-${pad(m)}-${pad(Math.min(day, lastDay))}`;
}

export function maturityOf(row) {
    return row.maturity_date || addMonths(row.date, Number(row.term_months) || 12);
}

/** Percent typed with either decimal mark; NaN when blank or not a number. */
export function ratePct(value) {
    const s = String(value ?? '').trim().replace(',', '.');
    return s === '' ? NaN : Number(s);
}

export const isOldRow = (e) => !!e && e.amount === undefined && e.installment_amount !== undefined;

/**
 * Rows saved before each deposit had its own amount and rate (one shared
 * APY, "new money" plus a running balance). Rolled-over rows carried no new
 * money, so their amount becomes the earlier deposit plus its net interest;
 * other rows without new money only updated the balance and are left out.
 */
export function upgradeDeposits(rows, apy) {
    if (!rows.some(isOldRow)) return rows;
    const pct = Number.isFinite(Number(apy)) ? +(Number(apy) * 100).toFixed(4) : DEFAULT_RATE_PCT;
    const sorted = [...rows].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const out = [];
    const used = new Set();
    sorted.forEach((e, i) => {
        if (!isOldRow(e)) { out.push(e); return; }
        const term = Number(e.term_months) || 12;
        let amount = Number(e.installment_amount) || 0;
        let rollover = 0;
        if (amount <= 0) {
            const from = out.find(d => !used.has(d) && maturityOf(d) === e.date);
            if (from) {
                const days = (Date.parse(maturityOf(from)) - Date.parse(from.date)) / 86400000;
                amount = Math.round(from.amount * (1 + (pct / 100) * 0.8 * days / 365));
                rollover = 1;
                used.add(from);
            } else if (i === 0) amount = Number(e.current_value) || 0;
        }
        if (amount <= 0) return;
        const derived = !e.maturity_date || e.maturity_date === addMonths(e.date, term);
        out.push({ date: e.date, amount, interest_rate: pct, term_months: term, maturity_date: derived ? '' : e.maturity_date, rollover });
    });
    return out;
}

/** Portfolio rows (new money + running balance) before the first calculation. */
export function estimateTimeline(entries) {
    let running = 0;
    return [...entries].sort((a, b) => String(a.date).localeCompare(String(b.date))).map(e => {
        const money = e.rollover ? 0 : Number(e.amount) || 0;
        running += money;
        return { date: e.date, installment_amount: money, current_value: running };
    });
}

/** One row per month for spreadsheets. */
export function monthsToCsv(months) {
    const num = (v) => Number(v).toFixed(2);
    return [['month', 'gross_interest', 'net_interest', 'cumulative_net'],
        ...months.map(m => [m.month, num(m.gross), num(m.net), num(m.cumulative_net)])].map(r => r.join(',')).join('\n');
}
