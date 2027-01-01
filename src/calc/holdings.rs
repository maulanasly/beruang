//! Fund and stock returns per holding, then combined. The oracle ports in
//! `mutual.rs` and `stock.rs` treat every row as one position; here rows are
//! grouped by name, received dividends and withdrawals are cash flows, and
//! dividend yields only feed a forecast.

use std::collections::{BTreeMap, BTreeSet};

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use super::error::CalcError;
use super::xirr::calculate_xirr;

const MAX_ROWS: usize = 5000;
const MAX_NAME_CHARS: usize = 64;

#[derive(Debug, Clone, Deserialize)]
pub struct HoldingEntry {
    /// Stock code or fund name; rows with the same name are one holding.
    #[serde(default)]
    pub name: String,
    pub date: NaiveDate,
    /// Money put in on this date.
    #[serde(default)]
    pub installment_amount: f64,
    /// Money taken out on this date (sale proceeds).
    #[serde(default)]
    pub withdrawal: f64,
    /// Dividends received in cash.
    #[serde(default)]
    pub dividends: f64,
    /// Value after this date's deposit and withdrawal.
    pub current_value: f64,
    /// Yearly yield as a fraction; forecast only.
    #[serde(default)]
    pub dividend_yield: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HoldingsSummary {
    pub start_date: NaiveDate,
    pub end_date: NaiveDate,
    /// Deposits plus the value of holdings that already existed.
    pub invested: f64,
    pub withdrawn: f64,
    pub dividends: f64,
    pub ending_value: f64,
    pub profit: f64,
    pub roi: Option<f64>,
    /// Null when no yearly rate fits (one date only, or a total loss).
    pub xirr: Option<f64>,
    pub estimated_annual_dividend: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HoldingResult {
    pub name: String,
    #[serde(flatten)]
    pub summary: HoldingsSummary,
    /// The first row had a value but no deposit, so the return starts there.
    pub started_with_value: bool,
    /// The first row is worth over twice its deposit: probably money that was
    /// already there, which would read as an instant gain.
    pub first_row_gap: bool,
}

/// All holdings combined on one date; holdings without a row on that date
/// keep their last value.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HoldingsPoint {
    pub date: NaiveDate,
    pub opening_value: f64,
    pub installment_amount: f64,
    pub withdrawal: f64,
    pub dividends: f64,
    pub current_value: f64,
    pub month_start_value: Option<f64>,
    /// Return since the previous date, without deposits and withdrawals.
    pub mom_return: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HoldingsReturns {
    pub summary: HoldingsSummary,
    pub holdings: Vec<HoldingResult>,
    pub ledger: Vec<HoldingsPoint>,
}

#[derive(Debug, Clone, Copy, Default)]
struct Day {
    opening: f64,
    deposit: f64,
    withdrawal: f64,
    dividends: f64,
    value: f64,
}

impl Day {
    fn money_in(&self) -> f64 {
        self.opening + self.deposit
    }
    fn money_out(&self) -> f64 {
        self.withdrawal + self.dividends
    }
}

type Days = BTreeMap<NaiveDate, Day>;

fn require_amount(value: f64, field: &str) -> Result<f64, CalcError> {
    if !value.is_finite() || value < 0.0 {
        return Err(CalcError::validation(format!(
            "{field} must be a non-negative number."
        )));
    }
    Ok(value)
}

fn summarize(days: &Days, annual_dividend: f64) -> Result<HoldingsSummary, CalcError> {
    let (Some((&start, _)), Some((&end, last))) = (days.first_key_value(), days.last_key_value())
    else {
        return Err(CalcError::validation(
            "At least one ledger row is required.",
        ));
    };
    let sum = |f: fn(&Day) -> f64| days.values().map(f).sum::<f64>();
    let invested = sum(Day::money_in);
    let withdrawn = sum(|d| d.withdrawal);
    let dividends = sum(|d| d.dividends);
    let ending_value = last.value;
    let profit = ending_value + withdrawn + dividends - invested;

    let dates: Vec<NaiveDate> = days.keys().copied().collect();
    let mut flows: Vec<f64> = days
        .values()
        .map(|d| d.money_out() - d.money_in())
        .collect();
    if let Some(flow) = flows.last_mut() {
        *flow += ending_value;
    }
    Ok(HoldingsSummary {
        start_date: start,
        end_date: end,
        invested,
        withdrawn,
        dividends,
        ending_value,
        profit,
        roi: (invested > 0.0).then_some(profit / invested),
        xirr: calculate_xirr(&dates, &flows).ok(),
        estimated_annual_dividend: (annual_dividend > 0.0).then_some(annual_dividend),
    })
}

pub fn holdings_returns(entries: &[HoldingEntry]) -> Result<HoldingsReturns, CalcError> {
    if entries.is_empty() {
        return Err(CalcError::validation(
            "At least one ledger row is required.",
        ));
    }
    if entries.len() > MAX_ROWS {
        return Err(CalcError::validation(format!(
            "At most {MAX_ROWS} ledger rows are allowed."
        )));
    }

    let mut names: Vec<String> = Vec::new();
    let mut groups: Vec<Vec<&HoldingEntry>> = Vec::new();
    for entry in entries {
        require_amount(entry.installment_amount, "installment_amount")?;
        require_amount(entry.withdrawal, "withdrawal")?;
        require_amount(entry.dividends, "dividends")?;
        require_amount(entry.current_value, "current_value")?;
        require_amount(entry.dividend_yield.unwrap_or(0.0), "dividend_yield")?;
        let name = entry.name.trim();
        if name.chars().count() > MAX_NAME_CHARS {
            return Err(CalcError::validation(format!(
                "name must be at most {MAX_NAME_CHARS} characters."
            )));
        }
        let key = name.to_lowercase();
        match names.iter().position(|n| n.to_lowercase() == key) {
            Some(i) => groups[i].push(entry),
            None => {
                names.push(name.to_string());
                groups.push(vec![entry]);
            }
        }
    }

    let mut holdings = Vec::with_capacity(groups.len());
    let mut all_days: Vec<Days> = Vec::with_capacity(groups.len());
    let mut total_annual = 0.0;
    for (name, mut rows) in names.into_iter().zip(groups) {
        rows.sort_by_key(|e| e.date);
        let first = rows[0].date;
        let mut days = Days::new();
        for row in &rows {
            let day = days.entry(row.date).or_default();
            day.deposit += row.installment_amount;
            day.withdrawal += row.withdrawal;
            day.dividends += row.dividends;
            // Rows on one date are entered in order; the last value stands.
            day.value = row.current_value;
        }
        let mut started_with_value = false;
        let mut first_row_gap = false;
        if let Some(day) = days.get_mut(&first) {
            let worth = day.value + day.withdrawal;
            if day.deposit == 0.0 && worth > 0.0 {
                day.opening = worth;
                started_with_value = true;
            } else {
                first_row_gap = day.deposit > 0.0 && worth > 2.0 * day.deposit;
            }
        }
        let last_yield = rows.iter().rev().find_map(|e| e.dividend_yield);
        let value = days.last_key_value().map_or(0.0, |(_, d)| d.value);
        let annual = value * last_yield.unwrap_or(0.0);
        total_annual += annual;
        holdings.push(HoldingResult {
            name,
            summary: summarize(&days, annual)?,
            started_with_value,
            first_row_gap,
        });
        all_days.push(days);
    }

    let dates: BTreeSet<NaiveDate> = all_days.iter().flat_map(|d| d.keys().copied()).collect();
    let mut latest = vec![0.0; all_days.len()];
    let mut combined = Days::new();
    for date in dates {
        let mut total = Day::default();
        for (days, value) in all_days.iter().zip(latest.iter_mut()) {
            if let Some(day) = days.get(&date) {
                total.opening += day.opening;
                total.deposit += day.deposit;
                total.withdrawal += day.withdrawal;
                total.dividends += day.dividends;
                *value = day.value;
            }
            total.value += *value;
        }
        combined.insert(date, total);
    }

    let mut ledger: Vec<HoldingsPoint> = Vec::with_capacity(combined.len());
    for (&date, day) in &combined {
        let start = ledger.last().map(|p| p.current_value);
        ledger.push(HoldingsPoint {
            date,
            opening_value: day.opening,
            installment_amount: day.deposit,
            withdrawal: day.withdrawal,
            dividends: day.dividends,
            current_value: day.value,
            month_start_value: start,
            mom_return: start
                .filter(|s| *s > 0.0)
                .map(|s| (day.value + day.money_out() - day.money_in() - s) / s),
        });
    }

    let summary = summarize(&combined, total_annual)?;
    holdings.sort_by(|a, b| b.summary.ending_value.total_cmp(&a.summary.ending_value));
    Ok(HoldingsReturns {
        summary,
        holdings,
        ledger,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(name: &str, date: &str, deposit: f64, value: f64) -> HoldingEntry {
        HoldingEntry {
            name: name.into(),
            date: date.parse().unwrap(),
            installment_amount: deposit,
            withdrawal: 0.0,
            dividends: 0.0,
            current_value: value,
            dividend_yield: None,
        }
    }
    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-7, "{a} != {b}");
    }

    #[test]
    fn two_holdings_are_combined_in_any_order() {
        let mut rows = vec![
            row("BBCA", "2026-01-01", 1e7, 1e7),
            row("TLKM", "2026-01-01", 5e7, 5e7),
            row("bbca ", "2027-01-01", 0.0, 1.1e7),
            row("TLKM", "2027-01-01", 0.0, 5.5e7),
        ];
        for _ in 0..2 {
            let r = holdings_returns(&rows).unwrap();
            assert_eq!(r.holdings.len(), 2);
            assert_eq!(r.holdings[0].name, "TLKM");
            close(r.summary.ending_value, 6.6e7);
            close(r.summary.roi.unwrap(), 0.1);
            close(r.summary.xirr.unwrap(), 0.1);
            close(r.ledger[1].mom_return.unwrap(), 0.1);
            rows.reverse();
        }
    }

    #[test]
    fn a_holding_keeps_its_value_between_its_own_rows() {
        let r = holdings_returns(&[
            row("A", "2026-01-01", 100.0, 100.0),
            row("B", "2026-02-01", 100.0, 100.0),
            row("A", "2026-03-01", 0.0, 110.0),
        ])
        .unwrap();
        let values: Vec<f64> = r.ledger.iter().map(|p| p.current_value).collect();
        assert_eq!(values, [100.0, 200.0, 210.0]);
        close(r.ledger[1].mom_return.unwrap(), 0.0);
        close(r.ledger[2].mom_return.unwrap(), 0.05);
    }

    #[test]
    fn dividends_count_and_yield_is_only_a_forecast() {
        let mut rows = vec![
            row("A", "2026-01-01", 1e8, 1e8),
            row("A", "2027-01-01", 0.0, 1e8),
        ];
        rows[1].dividends = 5e6;
        let plain = holdings_returns(&rows).unwrap();
        close(plain.summary.xirr.unwrap(), 0.05);
        close(plain.summary.roi.unwrap(), 0.05);
        rows[1].dividend_yield = Some(0.04);
        let with_yield = holdings_returns(&rows).unwrap();
        assert_eq!(with_yield.summary.xirr, plain.summary.xirr);
        assert_eq!(with_yield.ledger, plain.ledger);
        close(with_yield.summary.estimated_annual_dividend.unwrap(), 4e6);
    }

    #[test]
    fn deposits_and_withdrawals_are_not_returns() {
        let mut rows = vec![
            row("A", "2026-01-31", 1e6, 1e6),
            row("A", "2026-02-28", 1e6, 2e6),
            row("A", "2026-03-31", 0.0, 1.5e6),
            row("A", "2026-04-30", 0.0, 0.0),
        ];
        rows[2].withdrawal = 5e5;
        rows[3].withdrawal = 1.5e6;
        let r = holdings_returns(&rows).unwrap();
        for p in &r.ledger[1..] {
            close(p.mom_return.unwrap(), 0.0);
        }
        close(r.summary.profit, 0.0);
        close(r.summary.xirr.unwrap(), 0.0);
    }

    #[test]
    fn existing_money_starts_the_return_at_its_value() {
        let r = holdings_returns(&[
            row("", "2026-01-01", 0.0, 5e7),
            row("", "2027-01-01", 0.0, 5.5e7),
        ])
        .unwrap();
        assert!(r.holdings[0].started_with_value);
        close(r.summary.invested, 5e7);
        close(r.summary.xirr.unwrap(), 0.1);

        let gap = holdings_returns(&[row("", "2026-01-01", 1e6, 5e7)]).unwrap();
        assert!(gap.holdings[0].first_row_gap);
    }

    #[test]
    fn rates_that_do_not_exist_are_null_and_bad_input_fails() {
        let one = holdings_returns(&[row("A", "2026-01-01", 1e6, 1e6)]).unwrap();
        assert_eq!(one.summary.xirr, None);
        let lost = holdings_returns(&[
            row("A", "2026-01-01", 1e6, 1e6),
            row("A", "2026-06-01", 0.0, 0.0),
        ])
        .unwrap();
        assert_eq!(lost.summary.xirr, None);
        close(lost.summary.roi.unwrap(), -1.0);

        assert!(holdings_returns(&[]).is_err());
        assert!(holdings_returns(&[row("A", "2026-01-01", -1.0, 1.0)]).is_err());
        assert!(holdings_returns(&[row("A", "2026-01-01", 1.0, f64::NAN)]).is_err());
        assert!(holdings_returns(&[row(&"x".repeat(65), "2026-01-01", 1.0, 1.0)]).is_err());
    }
}
