//! Term deposits the way Indonesian banks pay them: simple interest on the
//! principal (`amount × rate × days / 365`), taxed when paid, one rate per
//! deposit. New product math, separate from `deposits.rs`, which stays the
//! compounding parity port of the `logic.py` oracle.

use chrono::{Datelike, Months, NaiveDate};
use serde::{Deserialize, Serialize};

use super::error::CalcError;

const DAYS_PER_YEAR: f64 = 365.0;
const MAX_DEPOSITS: usize = 500;
const MAX_TERM_MONTHS: u32 = 120;
/// Years ahead shown for "keep renewing every active deposit".
const RENEWAL_YEARS: [u32; 3] = [1, 3, 5];

#[derive(Debug, Clone, Deserialize)]
pub struct BankDeposit {
    pub date: NaiveDate,
    pub amount: f64,
    /// Nominal yearly rate as a fraction (0.04 = 4%).
    pub annual_rate: f64,
    pub term_months: u32,
    /// Overrides start + term when the bank's own date differs.
    #[serde(default)]
    pub maturity_date: Option<NaiveDate>,
    /// Funded by an earlier deposit that matures on `date`.
    #[serde(default)]
    pub rollover: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BankDepositInput {
    pub deposits: Vec<BankDeposit>,
    #[serde(default = "default_tax_rate")]
    pub tax_rate: f64,
    /// Interest is untaxed while the total held never exceeds this
    /// (Rp 7.5 million, PP 131/2000). Zero turns the rule off.
    #[serde(default)]
    pub tax_free_limit: f64,
    /// Valuation date; the route fills in today.
    #[serde(default)]
    pub as_of: Option<NaiveDate>,
}

fn default_tax_rate() -> f64 {
    0.20
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DepositStatus {
    Upcoming,
    Active,
    Matured,
    /// Matured and already moved into a newer deposit.
    RolledOver,
}

#[derive(Debug, Clone, Serialize)]
pub struct BankDepositRow {
    /// Position in the request, so callers can map back to their own rows.
    pub index: usize,
    pub date: NaiveDate,
    pub maturity_date: NaiveDate,
    pub amount: f64,
    pub annual_rate: f64,
    pub term_months: u32,
    pub days_to_maturity: i64,
    pub status: DepositStatus,
    pub interest_gross: f64,
    pub tax: f64,
    pub interest_net: f64,
    /// Principal plus net interest.
    pub maturity_value: f64,
    pub accrued_net: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BankDepositMonth {
    /// `YYYY-MM`; interest is counted in the month its days fall in.
    pub month: String,
    pub gross: f64,
    pub net: f64,
    pub cumulative_net: f64,
}

/// Portfolio state on each date money was placed.
#[derive(Debug, Clone, Serialize)]
pub struct BankDepositPoint {
    pub date: NaiveDate,
    /// New money only; negative when part of a rollover was withdrawn.
    pub installment_amount: f64,
    pub current_value: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RenewalPoint {
    pub years: u32,
    pub value: f64,
    /// Net interest earned from today until then.
    pub interest_net: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct BankDepositSummary {
    pub as_of: NaiveDate,
    pub invested: f64,
    /// Principal plus net interest so far, matured money included.
    pub current_value: f64,
    pub active_principal: f64,
    /// Active deposits weighted by principal; null when none is active.
    pub average_rate: Option<f64>,
    /// Rate applied, 0 when under the tax-free limit.
    pub tax_rate: f64,
    pub tax_free: bool,
    pub interest_to_date_net: f64,
    pub interest_this_month_net: f64,
    /// Interest left in current terms over the next 12 months.
    pub interest_next_12_net: f64,
    pub next_maturity_date: Option<NaiveDate>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BankDepositResult {
    pub summary: BankDepositSummary,
    pub deposits: Vec<BankDepositRow>,
    pub months: Vec<BankDepositMonth>,
    pub timeline: Vec<BankDepositPoint>,
    pub renewals: Vec<RenewalPoint>,
}

/// Month arithmetic clamped to month end (31 Jan + 1 month = 28/29 Feb).
fn add_months(date: NaiveDate, months: u32) -> Result<NaiveDate, CalcError> {
    date.checked_add_months(Months::new(months))
        .ok_or_else(|| CalcError::validation("date is out of range."))
}

struct Held {
    index: usize,
    start: NaiveDate,
    end: NaiveDate,
    amount: f64,
    rate: f64,
    term: u32,
    rolled: bool,
}

impl Held {
    /// Gross interest for the days of the term inside `[from, to)`.
    fn interest(&self, from: NaiveDate, to: NaiveDate) -> f64 {
        let days = (to.min(self.end) - from.max(self.start)).num_days().max(0);
        self.amount * self.rate * days as f64 / DAYS_PER_YEAR
    }
    fn total(&self) -> f64 {
        self.interest(self.start, self.end)
    }
    /// Worth on `date` after tax; zero before it starts or once rolled over.
    fn value(&self, date: NaiveDate, keep: f64) -> f64 {
        if date < self.start || (self.rolled && date >= self.end) {
            return 0.0;
        }
        self.amount + self.interest(self.start, date) * keep
    }
}

pub fn bank_deposits(
    input: &BankDepositInput,
    today: NaiveDate,
) -> Result<BankDepositResult, CalcError> {
    let as_of = input.as_of.unwrap_or(today);
    if input.deposits.is_empty() {
        return Err(CalcError::validation("At least one deposit is required."));
    }
    if input.deposits.len() > MAX_DEPOSITS {
        return Err(CalcError::validation("At most 500 deposits are allowed."));
    }
    if !(0.0..=1.0).contains(&input.tax_rate) {
        return Err(CalcError::validation("tax_rate must be between 0 and 1."));
    }
    if !input.tax_free_limit.is_finite() || input.tax_free_limit < 0.0 {
        return Err(CalcError::validation(
            "tax_free_limit must be a non-negative number.",
        ));
    }

    let mut held = Vec::with_capacity(input.deposits.len());
    for (index, d) in input.deposits.iter().enumerate() {
        if !d.amount.is_finite() || d.amount <= 0.0 {
            return Err(CalcError::validation("amount must be greater than zero."));
        }
        if !(0.0..=1.0).contains(&d.annual_rate) {
            return Err(CalcError::validation(
                "annual_rate must be between 0 and 1.",
            ));
        }
        if !(1..=MAX_TERM_MONTHS).contains(&d.term_months) {
            return Err(CalcError::validation(
                "term_months must be between 1 and 120.",
            ));
        }
        if !(1970..=2200).contains(&d.date.year()) {
            return Err(CalcError::validation("date is out of range."));
        }
        let end = match d.maturity_date {
            Some(end) => end,
            None => add_months(d.date, d.term_months)?,
        };
        if end <= d.date || end > add_months(d.date, MAX_TERM_MONTHS)? {
            return Err(CalcError::validation(
                "maturity_date must be after date and within 120 months.",
            ));
        }
        held.push(Held {
            index,
            start: d.date,
            end,
            amount: d.amount,
            rate: d.annual_rate,
            term: d.term_months,
            rolled: false,
        });
    }
    held.sort_by_key(|h| h.start);

    // Each rollover takes one deposit that matured on its start date; the
    // closest amount wins when several did.
    let mut source = vec![None; held.len()];
    for i in 0..held.len() {
        if !input.deposits[held[i].index].rollover {
            continue;
        }
        let gap = |h: &Held| (h.amount - held[i].amount).abs();
        let found = (0..held.len())
            .filter(|&j| !held[j].rolled && held[j].end == held[i].start)
            .min_by(|&a, &b| gap(&held[a]).total_cmp(&gap(&held[b])));
        if let Some(j) = found {
            held[j].rolled = true;
            source[i] = Some(j);
        }
    }

    // The most held at once decides the exemption (it peaks at a start date).
    let peak = held
        .iter()
        .map(|at| {
            held.iter()
                .filter(|h| h.start <= at.start && at.start < h.end)
                .map(|h| h.amount)
                .sum::<f64>()
        })
        .fold(0.0, f64::max);
    let tax_free = input.tax_free_limit > 0.0 && peak <= input.tax_free_limit;
    let tax_rate = if tax_free { 0.0 } else { input.tax_rate };
    let keep = 1.0 - tax_rate;

    let new_money: Vec<f64> = held
        .iter()
        .zip(&source)
        .map(|(h, from)| match from {
            Some(j) => h.amount - (held[*j].amount + held[*j].total() * keep),
            None => h.amount,
        })
        .collect();

    let mut deposits = Vec::with_capacity(held.len());
    let (mut to_date, mut next_12, mut principal, mut weighted) = (0.0, 0.0, 0.0, 0.0);
    let mut next_maturity: Option<NaiveDate> = None;
    let year_ahead = add_months(as_of, 12)?;
    for h in &held {
        let gross = h.total();
        let accrued = h.interest(h.start, as_of) * keep;
        let status = if as_of < h.start {
            DepositStatus::Upcoming
        } else if as_of < h.end {
            DepositStatus::Active
        } else if h.rolled {
            DepositStatus::RolledOver
        } else {
            DepositStatus::Matured
        };
        if status == DepositStatus::Active {
            principal += h.amount;
            weighted += h.amount * h.rate;
        }
        if as_of < h.end {
            next_maturity = Some(next_maturity.map_or(h.end, |d| d.min(h.end)));
        }
        to_date += accrued;
        next_12 += h.interest(as_of, year_ahead) * keep;
        deposits.push(BankDepositRow {
            index: h.index,
            date: h.start,
            maturity_date: h.end,
            amount: h.amount,
            annual_rate: h.rate,
            term_months: h.term,
            days_to_maturity: (h.end - as_of).num_days(),
            status,
            interest_gross: gross,
            tax: gross * tax_rate,
            interest_net: gross * keep,
            maturity_value: h.amount + gross * keep,
            accrued_net: accrued,
        });
    }

    let month_start = |d: NaiveDate| d.with_day(1).unwrap_or(d);
    let sum = |from, to| held.iter().map(|h| h.interest(from, to)).sum::<f64>();
    let last = held.iter().map(|h| h.end).max().unwrap_or(as_of);
    let mut months = Vec::new();
    let mut cursor = month_start(held[0].start);
    let mut cumulative = 0.0;
    while cursor < last {
        let next = add_months(cursor, 1)?;
        let gross = sum(cursor, next);
        // Gaps between deposits earn nothing and only add empty rows.
        if gross > 0.0 {
            cumulative += gross * keep;
            months.push(BankDepositMonth {
                month: cursor.format("%Y-%m").to_string(),
                gross,
                net: gross * keep,
                cumulative_net: cumulative,
            });
        }
        cursor = next;
    }

    let value_on = |date| held.iter().map(|h| h.value(date, keep)).sum::<f64>();
    let mut timeline: Vec<BankDepositPoint> = Vec::new();
    let mut invested = 0.0;
    for (h, money) in held.iter().zip(&new_money) {
        if h.start > as_of {
            continue;
        }
        invested += money;
        match timeline.last_mut() {
            Some(p) if p.date == h.start => p.installment_amount += money,
            _ => timeline.push(BankDepositPoint {
                date: h.start,
                installment_amount: *money,
                current_value: value_on(h.start),
            }),
        }
    }

    // Each active deposit renews principal and net interest at the same rate
    // and term; the unfinished last term counts the days it has run.
    let mut renewals = Vec::new();
    if principal > 0.0 {
        for years in RENEWAL_YEARS {
            let until = add_months(as_of, years * 12)?;
            let (mut value, mut now) = (0.0, 0.0);
            for h in held.iter().filter(|h| h.start <= as_of && as_of < h.end) {
                now += h.value(as_of, keep);
                let (mut from, mut to, mut amount) = (h.start, h.end, h.amount);
                let mut term = 0;
                while to <= until {
                    amount *= 1.0 + h.rate * keep * (to - from).num_days() as f64 / DAYS_PER_YEAR;
                    from = to;
                    term += h.term;
                    // Counted from the first maturity so month ends don't drift.
                    to = add_months(h.end, term)?;
                }
                let days = (until - from).num_days() as f64;
                value += amount * (1.0 + h.rate * keep * days / DAYS_PER_YEAR);
            }
            renewals.push(RenewalPoint {
                years,
                value,
                interest_net: value - now,
            });
        }
    }

    let this_month = month_start(as_of);
    let summary = BankDepositSummary {
        as_of,
        invested,
        current_value: value_on(as_of),
        active_principal: principal,
        average_rate: (principal > 0.0).then_some(weighted / principal),
        tax_rate,
        tax_free,
        interest_to_date_net: to_date,
        interest_this_month_net: sum(this_month, add_months(this_month, 1)?) * keep,
        interest_next_12_net: next_12,
        next_maturity_date: next_maturity,
    };
    Ok(BankDepositResult {
        summary,
        deposits,
        months,
        timeline,
        renewals,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(s: &str) -> NaiveDate {
        s.parse().unwrap()
    }
    fn deposit(date: &str, amount: f64, rate: f64, term: u32) -> BankDeposit {
        BankDeposit {
            date: day(date),
            amount,
            annual_rate: rate,
            term_months: term,
            maturity_date: None,
            rollover: false,
        }
    }
    fn run(deposits: Vec<BankDeposit>, as_of: &str) -> BankDepositResult {
        let input = BankDepositInput {
            deposits,
            tax_rate: 0.2,
            tax_free_limit: 7_500_000.0,
            as_of: None,
        };
        bank_deposits(&input, day(as_of)).unwrap()
    }
    fn close(a: f64, b: f64) {
        assert!((a - b).abs() < 1e-3, "{a} vs {b}");
    }

    #[test]
    fn pays_simple_interest_by_days() {
        // 100M × 4% × 92 / 365, then 20% tax.
        let out = run(vec![deposit("2026-07-15", 1e8, 0.04, 3)], "2026-08-01");
        let row = &out.deposits[0];
        assert_eq!(row.maturity_date, day("2026-10-15"));
        close(row.interest_gross, 1e8 * 0.04 * 92.0 / 365.0);
        close(row.interest_net, row.interest_gross * 0.8);
        close(row.accrued_net, 1e8 * 0.04 * 17.0 / 365.0 * 0.8);
        close(
            out.summary.interest_this_month_net,
            1e8 * 0.04 * 31.0 / 365.0 * 0.8,
        );
        // Months add up to the whole term, and next-12 to what is left.
        close(out.months.last().unwrap().cumulative_net, row.interest_net);
        close(
            out.summary.interest_next_12_net,
            row.interest_net - row.accrued_net,
        );
        // Two years stay simple: twice one year, no compounding.
        let two = run(vec![deposit("2025-01-01", 1e8, 0.06, 24)], "2025-01-01");
        close(two.deposits[0].interest_gross, 12_000_000.0);
    }

    #[test]
    fn rollover_earns_interest_and_is_not_counted_twice() {
        let first = deposit("2025-06-10", 1e8, 0.04, 12);
        let mut second = deposit("2026-06-10", 103_200_000.0, 0.04, 12);
        second.rollover = true;
        let out = run(vec![second, first], "2026-06-10");
        assert_eq!(out.deposits[0].status, DepositStatus::RolledOver);
        assert_eq!(out.deposits[0].index, 1);
        assert_eq!(out.deposits[1].status, DepositStatus::Active);
        close(out.summary.invested, 1e8);
        close(out.summary.current_value, 103_200_000.0);
        close(out.deposits[1].interest_net, 103_200_000.0 * 0.04 * 0.8);
        close(out.timeline[1].installment_amount, 0.0);
        close(out.timeline[1].current_value, 103_200_000.0);
    }

    #[test]
    fn small_balances_are_tax_free() {
        let small = run(vec![deposit("2026-01-01", 7.5e6, 0.04, 12)], "2026-02-01");
        assert!(small.summary.tax_free);
        assert_eq!(small.deposits[0].tax, 0.0);
        let pair = vec![
            deposit("2026-01-01", 5e6, 0.04, 12),
            deposit("2026-03-01", 5e6, 0.04, 12),
        ];
        assert!(!run(pair, "2026-02-01").summary.tax_free);
    }

    #[test]
    fn renewals_compound_net_interest() {
        let out = run(vec![deposit("2026-01-01", 1e8, 0.05, 12)], "2026-01-01");
        close(out.renewals[0].value, 104_000_000.0);
        // 2028 is a leap year, so the third term has 366 days at most once.
        let three = 1e8 * 1.04 * 1.04 * (1.0 + 0.04 * 366.0 / 365.0);
        close(out.renewals[1].value, three);
    }

    #[test]
    fn month_end_starts_clamp_and_bad_input_fails() {
        let out = run(vec![deposit("2026-01-31", 1e8, 0.04, 1)], "2026-03-01");
        assert_eq!(out.deposits[0].maturity_date, day("2026-02-28"));
        assert_eq!(out.deposits[0].status, DepositStatus::Matured);
        assert!(out.renewals.is_empty());
        assert_eq!(out.summary.average_rate, None);
        let mut backwards = deposit("2026-01-31", 1e8, 0.04, 1);
        backwards.maturity_date = Some(day("2026-01-31"));
        for bad in [
            deposit("2026-01-31", 0.0, 0.04, 1),
            deposit("2026-01-31", 1e8, 4.0, 1),
            deposit("2026-01-31", 1e8, 0.04, 0),
            backwards,
        ] {
            let input = BankDepositInput {
                deposits: vec![bad],
                tax_rate: 0.2,
                tax_free_limit: 0.0,
                as_of: None,
            };
            assert!(bank_deposits(&input, day("2026-03-01")).is_err());
        }
    }
}
