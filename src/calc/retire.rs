use serde::{Deserialize, Serialize};

use super::error::CalcError;

/// Inputs for the retirement target plan. Rates are annual fractions on
/// the wire (0.08 = 8%); the UI takes percent. All money figures share
/// one currency (e.g. IDR).
#[derive(Debug, Clone, Deserialize)]
pub struct RetireInput {
    pub years_to_retire: f64,
    pub monthly_need_today: f64,
    pub inflation_annual: f64,
    pub invest_return_annual: f64,
    pub current_savings: f64,
    #[serde(default = "default_withdrawal")]
    pub withdrawal_rate: f64,
    #[serde(default)]
    pub current_monthly_invest: f64,
    /// Yearly raise of the monthly invest (0 = level).
    #[serde(default)]
    pub contribution_growth_annual: f64,
    /// Monthly pension from elsewhere in today's money; follows inflation.
    #[serde(default)]
    pub other_income_monthly_today: f64,
}

fn default_withdrawal() -> f64 {
    0.04
}

/// Required monthly invest at one assumed return (sensitivity strip).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RetireSensitivityPoint {
    pub invest_return: f64,
    pub required_monthly: f64,
}

/// Fund at each year-end on both paths.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RetireYearPoint {
    pub year: u32,
    /// With the required monthly invest.
    pub fund_value: f64,
    /// With the current monthly invest.
    pub current_fund: f64,
    pub target_fund: f64,
}

/// Closed-form retirement plan: the future monthly need inflated to
/// retirement, the fund that sustains it at the withdrawal rate, and the
/// monthly invest closing the gap left by current savings. With a yearly
/// raise, monthly amounts are those of the first year.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RetireComparison {
    /// What the fund has to pay, net of other income.
    pub need_at_retirement_monthly: f64,
    pub target_fund: f64,
    /// Target in today's money.
    pub target_fund_today: f64,
    pub required_monthly: f64,
    /// On top of the current monthly invest.
    pub additional_monthly: f64,
    pub on_track: bool,
    /// Months the fund pays the inflating need, still earning the invest
    /// return. `None` = more than `LASTS_CAP_MONTHS`.
    pub required_lasts_months: Option<u32>,
    pub current_lasts_months: Option<u32>,
    pub projected_fund: f64,
    pub funded_ratio: f64,
    pub shortfall: f64,
    pub sensitivity: Vec<RetireSensitivityPoint>,
    pub schedule: Vec<RetireYearPoint>,
}

fn require_amount(value: f64, field: &str) -> Result<f64, CalcError> {
    if !value.is_finite() || value < 0.0 {
        return Err(CalcError::validation(format!(
            "{field} must be a non-negative number."
        )));
    }
    Ok(value)
}

fn require_rate(value: f64, field: &str) -> Result<f64, CalcError> {
    let v = require_amount(value, field)?;
    if v > 1.0 {
        return Err(CalcError::validation(format!(
            "{field} must be between 0 and 1 (0.08 = 8%)."
        )));
    }
    Ok(v)
}

/// Convert an effective annual rate to its monthly compounding equivalent.
fn monthly_factor(annual: f64) -> f64 {
    (1.0 + annual).powf(1.0 / 12.0)
}

/// Future value of `principal` plus month-end contributions over `years` at
/// effective annual `rate`. The contribution starts at `monthly` and is
/// raised by `growth` once a year.
fn future_value(principal: f64, monthly: f64, rate: f64, growth: f64, years: u32) -> f64 {
    let factor = monthly_factor(rate);
    (0..years).fold(principal, |fund, y| {
        let paid = monthly * (1.0 + growth).powi(y as i32);
        (0..12).fold(fund, |f, _| f * factor + paid)
    })
}

/// First-year monthly invest closing `gap` over `years` (0 when the gap is
/// already closed). The future value is linear in the contribution.
fn required_pmt(gap: f64, rate: f64, growth: f64, years: u32) -> f64 {
    if gap <= 0.0 || years == 0 {
        return 0.0;
    }
    gap / future_value(0.0, 1.0, rate, growth, years)
}

const LASTS_CAP_MONTHS: u32 = 60 * 12;

/// Full months a `fund` covers a month-end `need` growing with inflation.
fn lasts_months(mut fund: f64, mut need: f64, rate: f64, inflation: f64) -> Option<u32> {
    let (earn, grow) = (monthly_factor(rate), monthly_factor(inflation));
    for m in 0..LASTS_CAP_MONTHS {
        fund = fund * earn - need;
        if fund < 0.0 {
            return Some(m);
        }
        need *= grow;
    }
    None
}

pub fn retire_comparison(input: &RetireInput) -> Result<RetireComparison, CalcError> {
    let years_f = require_amount(input.years_to_retire, "years_to_retire")?;
    let need = require_amount(input.monthly_need_today, "monthly_need_today")?;
    let inf = require_rate(input.inflation_annual, "inflation_annual")?;
    let rate = require_rate(input.invest_return_annual, "invest_return_annual")?;
    let savings = require_amount(input.current_savings, "current_savings")?;
    let withdrawal = require_amount(input.withdrawal_rate, "withdrawal_rate")?;
    let current = require_amount(input.current_monthly_invest, "current_monthly_invest")?;
    let growth = require_rate(
        input.contribution_growth_annual,
        "contribution_growth_annual",
    )?;
    let other = require_amount(
        input.other_income_monthly_today,
        "other_income_monthly_today",
    )?;

    if !(1.0..=50.0).contains(&years_f) || (years_f.round() - years_f).abs() > 1e-9 {
        return Err(CalcError::validation(
            "years_to_retire must be a whole number of years between 1 and 50.",
        ));
    }
    if need <= 0.0 {
        return Err(CalcError::validation(
            "monthly_need_today must be greater than zero.",
        ));
    }
    if withdrawal <= 0.0 || withdrawal > 1.0 {
        return Err(CalcError::validation(
            "withdrawal_rate must be between 0 (exclusive) and 1 (0.04 = 4%).",
        ));
    }

    let years = years_f.round() as u32;
    let inflated = (1.0 + inf).powf(years as f64);
    let need_end = (need - other).max(0.0) * inflated;
    let target = need_end * 12.0 / withdrawal;
    let grown_savings = savings * (1.0 + rate).powf(years as f64);
    let gap = target - grown_savings;
    let required = required_pmt(gap, rate, growth, years);
    let projected = future_value(savings, current, rate, growth, years);

    let schedule: Vec<RetireYearPoint> = (0..=years)
        .map(|y| RetireYearPoint {
            year: y,
            fund_value: future_value(savings, required, rate, growth, y),
            current_fund: future_value(savings, current, rate, growth, y),
            target_fund: target,
        })
        .collect();

    // Rates clamp at zero; clamped duplicates are dropped.
    let mut rates: Vec<f64> = [-0.02, -0.01, 0.0, 0.01, 0.02]
        .into_iter()
        .map(|d| ((rate + d).max(0.0) * 10_000.0).round() / 10_000.0)
        .collect();
    rates.dedup();
    let sensitivity = rates
        .into_iter()
        .map(|r| {
            let g = target - savings * (1.0 + r).powf(years as f64);
            RetireSensitivityPoint {
                invest_return: r,
                required_monthly: required_pmt(g, r, growth, years),
            }
        })
        .collect();
    let on_track = projected >= target * (1.0 - 1e-9);
    let required_fund = future_value(savings, required, rate, growth, years);

    Ok(RetireComparison {
        need_at_retirement_monthly: need_end,
        target_fund: target,
        target_fund_today: target / inflated,
        required_monthly: required,
        additional_monthly: if on_track { 0.0 } else { required - current },
        on_track,
        required_lasts_months: lasts_months(required_fund, need_end, rate, inf),
        current_lasts_months: lasts_months(projected, need_end, rate, inf),
        projected_fund: projected,
        funded_ratio: if target > 0.0 {
            projected / target
        } else {
            1.0
        },
        shortfall: target - projected,
        sensitivity,
        schedule,
    })
}

#[cfg(test)]
mod tests {
    use super::{future_value, required_pmt, retire_comparison, RetireInput};

    fn typical() -> RetireInput {
        // Jakarta case: need Rp10M/mo today, retire in 20y, inflation 4%,
        // invest 8%, Rp100M saved, 4% rule, currently investing Rp2M/mo.
        RetireInput {
            years_to_retire: 20.0,
            monthly_need_today: 10_000_000.0,
            inflation_annual: 0.04,
            invest_return_annual: 0.08,
            current_savings: 100_000_000.0,
            withdrawal_rate: 0.04,
            current_monthly_invest: 2_000_000.0,
            contribution_growth_annual: 0.0,
            other_income_monthly_today: 0.0,
        }
    }

    #[test]
    fn typical_plan_hangs_together() {
        let out = retire_comparison(&typical()).unwrap();
        // Need inflates 20y at 4%; target is 25x annual need (4% rule).
        assert!((out.need_at_retirement_monthly - 10_000_000.0 * 1.04_f64.powi(20)).abs() < 1.0);
        assert!((out.target_fund - out.need_at_retirement_monthly * 12.0 / 0.04).abs() < 1.0);
        assert!(out.target_fund > 6_000_000_000.0);
        // Rp2M/mo falls far short of the ~Rp10.7M/mo required.
        assert!(out.required_monthly > 10_000_000.0);
        assert!(out.projected_fund < out.target_fund);
        assert!(out.funded_ratio < 1.0);
        assert!(out.shortfall > 0.0);
        assert!((out.shortfall - (out.target_fund - out.projected_fund)).abs() < 1.0);
        // Required monthly exactly closes the gap by construction.
        let closed = future_value(100_000_000.0, out.required_monthly, 0.08, 0.0, 20);
        assert!((closed - out.target_fund).abs() / out.target_fund < 1e-9);
    }

    #[test]
    fn zero_return_uses_straight_division() {
        assert_eq!(required_pmt(12_000_000.0, 0.0, 0.0, 10), 100_000.0);
        assert_eq!(
            future_value(5_000_000.0, 100_000.0, 0.0, 0.0, 10),
            17_000_000.0
        );
        let mut input = typical();
        input.invest_return_annual = 0.0;
        let out = retire_comparison(&input).unwrap();
        let gap = out.target_fund - 100_000_000.0;
        assert!((out.required_monthly - gap / 240.0).abs() < 1.0);
    }

    #[test]
    fn already_funded_needs_nothing() {
        let mut input = typical();
        input.current_savings = 10_000_000_000.0;
        let out = retire_comparison(&input).unwrap();
        assert_eq!(out.required_monthly, 0.0);
        assert!(out.shortfall < 0.0);
        assert!(out.funded_ratio > 1.0);
    }

    #[test]
    fn schedule_tracks_required_trajectory_to_target() {
        let out = retire_comparison(&typical()).unwrap();
        assert_eq!(out.schedule.len(), 21);
        assert_eq!(out.schedule[0].fund_value, 100_000_000.0);
        let last = out.schedule.last().unwrap();
        assert!((last.fund_value - out.target_fund).abs() / out.target_fund < 1e-9);
        for w in out.schedule.windows(2) {
            assert!(w[1].fund_value >= w[0].fund_value);
        }
    }

    #[test]
    fn sensitivity_falls_as_returns_rise() {
        let out = retire_comparison(&typical()).unwrap();
        assert_eq!(out.sensitivity.len(), 5);
        assert_eq!(out.sensitivity[2].invest_return, 0.08);
        assert!((out.sensitivity[2].required_monthly - out.required_monthly).abs() < 1e-6);
        for w in out.sensitivity.windows(2) {
            assert!(w[1].required_monthly <= w[0].required_monthly + 1e-6);
        }
    }

    /// Regression: contributions used to earn nothing within their first
    /// year. Expected values come from an independent monthly simulation.
    #[test]
    fn contributions_compound_monthly() {
        let out = retire_comparison(&typical()).unwrap();
        assert!((out.required_monthly - 10_730_000.0).abs() < 10_000.0);
        assert!((out.projected_fund - 1_604_000_000.0).abs() < 1_000_000.0);
        let mut input = typical();
        input.contribution_growth_annual = 0.07;
        let out = retire_comparison(&input).unwrap();
        assert!((out.required_monthly - 6_210_000.0).abs() < 10_000.0);
    }

    #[test]
    fn schedule_shows_the_current_path_too() {
        let out = retire_comparison(&typical()).unwrap();
        let last = out.schedule.last().unwrap();
        assert_eq!(last.current_fund, out.projected_fund);
        assert!(last.current_fund < last.target_fund);
        assert!((out.additional_monthly - (out.required_monthly - 2_000_000.0)).abs() < 1e-6);
        assert!((out.target_fund_today - 3_000_000_000.0).abs() < 1.0);
    }

    #[test]
    fn investing_enough_is_on_track() {
        let mut input = typical();
        input.current_monthly_invest = 13_000_000.0;
        let out = retire_comparison(&input).unwrap();
        assert!(out.on_track && out.required_monthly > 0.0);
        assert_eq!(out.additional_monthly, 0.0);
        assert!(!retire_comparison(&typical()).unwrap().on_track);
        // Exactly the required amount is enough.
        input.current_monthly_invest = out.required_monthly;
        assert!(retire_comparison(&input).unwrap().on_track);
    }

    #[test]
    fn fund_duration_depends_on_withdrawal_rate() {
        let lasts = |w: f64, r: f64| {
            let mut input = typical();
            input.withdrawal_rate = w;
            input.invest_return_annual = r;
            retire_comparison(&input).unwrap().required_lasts_months
        };
        assert_eq!(lasts(0.04, 0.08), None);
        assert_eq!(lasts(0.04, 0.05).unwrap() / 12, 28);
        assert_eq!(lasts(0.06, 0.08).unwrap() / 12, 26);
        assert_eq!(lasts(0.10, 0.08).unwrap() / 12, 12);
        let current = retire_comparison(&typical()).unwrap().current_lasts_months;
        assert!(current.unwrap() < 10 * 12);
    }

    #[test]
    fn other_income_lowers_the_target() {
        let base = retire_comparison(&typical()).unwrap();
        let mut input = typical();
        input.other_income_monthly_today = 2_500_000.0;
        let out = retire_comparison(&input).unwrap();
        assert!((out.target_fund - base.target_fund * 0.75).abs() < 1.0);
        input.other_income_monthly_today = 12_000_000.0;
        let out = retire_comparison(&input).unwrap();
        assert_eq!((out.target_fund, out.required_monthly), (0.0, 0.0));
        assert!(out.on_track);
        assert_eq!(out.current_lasts_months, None);
    }

    #[test]
    fn sensitivity_drops_clamped_duplicates() {
        let mut input = typical();
        input.invest_return_annual = 0.01;
        let out = retire_comparison(&input).unwrap();
        let rates: Vec<f64> = out.sensitivity.iter().map(|s| s.invest_return).collect();
        assert_eq!(rates, [0.0, 0.01, 0.02, 0.03]);
    }

    #[test]
    fn rejects_bad_input() {
        let mut input = typical();
        input.years_to_retire = 0.0;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.years_to_retire = 51.0;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.years_to_retire = 20.5;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.monthly_need_today = 0.0;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.withdrawal_rate = 0.0;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.withdrawal_rate = 1.5;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.invest_return_annual = 1.5;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.current_savings = -1.0;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.contribution_growth_annual = 7.0;
        assert!(retire_comparison(&input).is_err());
        input = typical();
        input.other_income_monthly_today = -1.0;
        assert!(retire_comparison(&input).is_err());
    }
}
