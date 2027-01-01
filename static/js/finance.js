// Pure portfolio math (legacy Vue monthly-returns/TWR/benchmark parity).
// No framework, no I/O.

export const ASSETS = ['mutual-funds', 'stocks', 'term-deposits'];

const num = (v) => Number(v) || 0;
/** Net money put in on a row: existing value, deposits, less withdrawals. */
export const netMoneyIn = (r) => num(r.opening_value) + num(r.installment_amount) - num(r.withdrawal);

function seriesFor(rows) {
    const sorted = [...(rows || [])].filter(r => r?.date).sort((a, b) => String(a.date).localeCompare(String(b.date)));
    return sorted.map((row, i) => {
        const start = i > 0 ? num(sorted[i - 1].current_value) : 0;
        // Everything that changed the value besides the market.
        const flow = netMoneyIn(row) - num(row.dividends);
        const value = num(row.current_value);
        return { date: String(row.date), value, flow, mom: start > 0 ? (value - flow - start) / start : null };
    });
}

/** `rowsByAsset`: one combined row per date for each asset class. */
export function buildMonthlyReturns(rowsByAsset) {
    const series = {};
    const months = new Set();
    for (const asset of ASSETS) {
        series[asset] = seriesFor(rowsByAsset?.[asset]);
        series[asset].forEach(row => months.add(row.date));
    }
    const sortedMonths = [...months].sort();
    const byAsset = {};
    for (const asset of ASSETS) {
        const lookup = new Map(series[asset].map(row => [row.date, row.mom]));
        byAsset[asset] = sortedMonths.map(m => lookup.get(m) ?? null);
    }
    // An asset without a row on a date keeps its last value, so a change in
    // one asset counts for its share of the whole portfolio.
    const last = {};
    let start = 0;
    const portfolio = sortedMonths.map(month => {
        let flow = 0;
        for (const asset of ASSETS) {
            const row = series[asset].find(r => r.date === month);
            if (row) { last[asset] = row.value; flow += row.flow; }
        }
        const value = ASSETS.reduce((s, a) => s + (last[a] || 0), 0);
        const mom = start > 0 ? (value - flow - start) / start : null;
        start = value;
        return mom;
    });
    return { months: sortedMonths, byAsset, portfolio };
}

/** Chain-link sub-period returns: (1+r1)(1+r2)… − 1. Null when <2 valid. */
export function chainLink(returns) {
    const valid = (returns || []).filter(v => typeof v === 'number' && Number.isFinite(v));
    if (valid.length < 2) return null;
    return valid.reduce((acc, v) => acc * (1 + v), 1) - 1;
}

/** Annualize a total return over a date window (365-day year). */
export function annualize(total, startDate, endDate) {
    if (total == null || !Number.isFinite(total)) return null;
    const start = Date.parse(startDate), end = Date.parse(endDate);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    const days = (end - start) / 86400000;
    if (days <= 0) return null;
    return (1 + total) ** (365 / days) - 1;
}

export function portfolioTwr(monthly) {
    const total = chainLink(monthly.portfolio);
    const months = monthly.months;
    return { total, annualized: annualize(total, months[0], months[months.length - 1]) };
}

function latestCloseOnOrBefore(points, date) {
    let latest = null;
    for (const p of points) {
        if (String(p.date) <= date) latest = Number(p.close);
        else break;
    }
    return latest;
}

/**
 * Normalize portfolio values + index closes to 100 at the first common date.
 * Portfolio dates before the index window are dropped (a short period on an
 * older portfolio compares the overlapping part instead of failing).
 */
export function buildComparison(labels, values, indexPoints) {
    if (!Array.isArray(indexPoints) || !indexPoints.length) return null;
    const firstIndexDate = String(indexPoints[0].date);
    const dates = (labels || []).map((date, i) => ({ date: String(date), value: Number(values?.[i]) }))
        .filter(p => p.value > 0 && p.date && p.date >= firstIndexDate);
    if (dates.length < 2) return null;
    const baseIndex = latestCloseOnOrBefore(indexPoints, dates[0].date);
    if (baseIndex == null) return null;
    const series = dates.map(p => ({
        date: p.date,
        portfolio: (p.value / dates[0].value) * 100,
        index: ((latestCloseOnOrBefore(indexPoints, p.date) ?? baseIndex) / baseIndex) * 100,
    }));
    return {
        labels: series.map(p => p.date),
        portfolio: series.map(p => p.portfolio),
        index: series.map(p => p.index),
    };
}
