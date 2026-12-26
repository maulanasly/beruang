use serde::{Deserialize, Serialize};

use super::error::CalcError;

/// Ownership horizon the month-by-month simulation runs over (15 years).
pub const HORIZON_MONTHS: u32 = 180;

/// Inputs for an ICE-vs-EV total-cost-of-running comparison. All money
/// figures share one currency; all distances share one unit (e.g. IDR, km).
///
/// Tax fields default to 0 so older payloads (share links made before tax
/// support) still parse.
#[derive(Debug, Clone, Deserialize)]
pub struct EvComparisonInput {
    pub price_ice: f64,
    pub price_ev: f64,
    pub km_per_month: f64,
    pub fuel_price_per_liter: f64,
    pub fuel_km_per_liter: f64,
    pub electricity_price_per_kwh: f64,
    pub ev_kwh_per_100km: f64,
    pub service_ice_per_month: f64,
    pub service_ev_per_month: f64,
    /// Annual vehicle tax (PKB), paid at purchase and every 12 months.
    #[serde(default)]
    pub tax_ice_per_year: f64,
    #[serde(default)]
    pub tax_ev_per_year: f64,
    /// Extra fee every 5th anniversary (STNK renewal + new plate), on top of
    /// that year's annual tax.
    #[serde(default)]
    pub five_year_fee_ice: f64,
    #[serde(default)]
    pub five_year_fee_ev: f64,
}

/// Which way the cumulative-cost race goes inside the horizon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EvOutcome {
    /// EV total is never above the petrol total, from month 0 on.
    EvCheaperAlways,
    /// EV starts more expensive and its savings win the gap back.
    EvPaysBack,
    /// EV starts cheaper (or equal) but the petrol car overtakes it.
    IceCatchesUp,
    /// EV starts more expensive and never wins it back in the horizon.
    NeverWithinHorizon,
}

/// Cumulative spend at the end of each ownership year (year 0 = purchase).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EvYearPoint {
    pub year: u32,
    pub cum_ice: f64,
    pub cum_ev: f64,
}

/// JSON shape served by `POST /api/v1/ev/comparison`
/// (UI route `/kalkulator/mobil-listrik`).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct EvComparison {
    /// Purchase price gap, EV minus petrol (negative = EV cheaper).
    pub upfront_delta: f64,
    /// Fuel/electricity plus service per month (no tax).
    pub monthly_ice: f64,
    pub monthly_ev: f64,
    pub monthly_saving: f64,
    /// Running cost plus taxes spread evenly (tax/12 + 5-year fee/60).
    pub monthly_ice_avg: f64,
    pub monthly_ev_avg: f64,
    /// Annual tax gap, petrol minus EV.
    pub yearly_tax_delta: f64,
    pub outcome: EvOutcome,
    /// First month the cumulative totals cross (0 for `EvCheaperAlways`,
    /// `None` for `NeverWithinHorizon`).
    pub break_even_months: Option<u32>,
    pub horizon_months: u32,
    pub total_ice: f64,
    pub total_ev: f64,
    pub cumulative: Vec<EvYearPoint>,
}

fn require_amount(value: f64, field: &str) -> Result<f64, CalcError> {
    if !value.is_finite() || value < 0.0 {
        return Err(CalcError::validation(format!(
            "{field} must be a non-negative number."
        )));
    }
    Ok(value)
}

fn require_positive(value: f64, field: &str) -> Result<f64, CalcError> {
    let v = require_amount(value, field)?;
    if v <= 0.0 {
        return Err(CalcError::validation(format!(
            "{field} must be greater than zero."
        )));
    }
    Ok(v)
}

/// Lump-sum taxes due at `month`: annual tax at the start of every
/// ownership year inside the horizon (months 0, 12, ... 168), plus the
/// 5-yearly fee on each 5th anniversary (months 60, 120).
fn lumps_at(month: u32, tax: f64, five_year_fee: f64) -> f64 {
    let mut due = 0.0;
    if month < HORIZON_MONTHS && month.is_multiple_of(12) {
        due += tax;
    }
    if month > 0 && month < HORIZON_MONTHS && month.is_multiple_of(60) {
        due += five_year_fee;
    }
    due
}

/// Simulate cumulative ownership cost month by month over 15 years and
/// report when (and which way) the petrol and EV totals cross.
pub fn ev_comparison(input: &EvComparisonInput) -> Result<EvComparison, CalcError> {
    let price_ice = require_amount(input.price_ice, "price_ice")?;
    let price_ev = require_amount(input.price_ev, "price_ev")?;
    let km = require_amount(input.km_per_month, "km_per_month")?;
    let fuel_price = require_positive(input.fuel_price_per_liter, "fuel_price_per_liter")?;
    let fuel_eff = require_positive(input.fuel_km_per_liter, "fuel_km_per_liter")?;
    let elec_price = require_amount(input.electricity_price_per_kwh, "electricity_price_per_kwh")?;
    let ev_use = require_positive(input.ev_kwh_per_100km, "ev_kwh_per_100km")?;
    let service_ice = require_amount(input.service_ice_per_month, "service_ice_per_month")?;
    let service_ev = require_amount(input.service_ev_per_month, "service_ev_per_month")?;
    let tax_ice = require_amount(input.tax_ice_per_year, "tax_ice_per_year")?;
    let tax_ev = require_amount(input.tax_ev_per_year, "tax_ev_per_year")?;
    let fee_ice = require_amount(input.five_year_fee_ice, "five_year_fee_ice")?;
    let fee_ev = require_amount(input.five_year_fee_ev, "five_year_fee_ev")?;

    let monthly_ice = km / fuel_eff * fuel_price + service_ice;
    let monthly_ev = km / 100.0 * ev_use * elec_price + service_ev;
    let upfront_delta = price_ev - price_ice;
    let monthly_saving = monthly_ice - monthly_ev;

    let mut cum_ice = price_ice + lumps_at(0, tax_ice, fee_ice);
    let mut cum_ev = price_ev + lumps_at(0, tax_ev, fee_ev);
    let ev_starts_ahead = cum_ice - cum_ev >= 0.0;
    let mut crossing: Option<u32> = None;
    let mut cumulative = vec![EvYearPoint {
        year: 0,
        cum_ice,
        cum_ev,
    }];

    for month in 1..=HORIZON_MONTHS {
        cum_ice += monthly_ice + lumps_at(month, tax_ice, fee_ice);
        cum_ev += monthly_ev + lumps_at(month, tax_ev, fee_ev);
        if crossing.is_none() {
            let diff = cum_ice - cum_ev;
            if (ev_starts_ahead && diff < 0.0) || (!ev_starts_ahead && diff >= 0.0) {
                crossing = Some(month);
            }
        }
        if month.is_multiple_of(12) {
            cumulative.push(EvYearPoint {
                year: month / 12,
                cum_ice,
                cum_ev,
            });
        }
    }

    let (outcome, break_even_months) = match (ev_starts_ahead, crossing) {
        (true, None) => (EvOutcome::EvCheaperAlways, Some(0)),
        (true, Some(m)) => (EvOutcome::IceCatchesUp, Some(m)),
        (false, Some(m)) => (EvOutcome::EvPaysBack, Some(m)),
        (false, None) => (EvOutcome::NeverWithinHorizon, None),
    };

    Ok(EvComparison {
        upfront_delta,
        monthly_ice,
        monthly_ev,
        monthly_saving,
        monthly_ice_avg: monthly_ice + tax_ice / 12.0 + fee_ice / 60.0,
        monthly_ev_avg: monthly_ev + tax_ev / 12.0 + fee_ev / 60.0,
        yearly_tax_delta: tax_ice - tax_ev,
        outcome,
        break_even_months,
        horizon_months: HORIZON_MONTHS,
        total_ice: cum_ice,
        total_ev: cum_ev,
        cumulative,
    })
}

#[cfg(test)]
mod tests {
    use super::{ev_comparison, EvComparisonInput, EvOutcome, HORIZON_MONTHS};

    fn typical() -> EvComparisonInput {
        EvComparisonInput {
            price_ice: 250_000_000.0,
            price_ev: 300_000_000.0,
            km_per_month: 1500.0,
            fuel_price_per_liter: 10_000.0,
            fuel_km_per_liter: 12.0,
            electricity_price_per_kwh: 1_444.0,
            ev_kwh_per_100km: 15.0,
            service_ice_per_month: 500_000.0,
            service_ev_per_month: 200_000.0,
            tax_ice_per_year: 0.0,
            tax_ev_per_year: 0.0,
            five_year_fee_ice: 0.0,
            five_year_fee_ev: 0.0,
        }
    }

    #[test]
    fn typical_id_case_breaks_even() {
        let out = ev_comparison(&typical()).unwrap();
        assert_eq!(out.upfront_delta, 50_000_000.0);
        // ICE: 1500/12*10000 + 500k; EV: 1500/100*15*1444 + 200k.
        let ice = 1500.0 / 12.0 * 10_000.0 + 500_000.0;
        let ev = 1500.0 / 100.0 * 15.0 * 1_444.0 + 200_000.0;
        assert!((out.monthly_ice - ice).abs() < 1e-6);
        assert!((out.monthly_ev - ev).abs() < 1e-6);
        assert_eq!(out.outcome, EvOutcome::EvPaysBack);
        assert_eq!(
            out.break_even_months,
            Some((50_000_000.0_f64 / (ice - ev)).ceil() as u32)
        );
        assert_eq!(out.cumulative.len(), 16);
        assert_eq!(out.horizon_months, HORIZON_MONTHS);
    }

    #[test]
    fn no_payback_without_saving() {
        let mut input = typical();
        input.km_per_month = 0.0;
        input.service_ev_per_month = 600_000.0;
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.outcome, EvOutcome::NeverWithinHorizon);
        assert_eq!(out.break_even_months, None);
    }

    #[test]
    fn cheaper_ev_wins_immediately() {
        let mut input = typical();
        input.price_ev = 200_000_000.0;
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.outcome, EvOutcome::EvCheaperAlways);
        assert_eq!(out.break_even_months, Some(0));
    }

    /// Regression: a cheaper-to-buy EV that costs more to run is overtaken
    /// by the petrol car; it must not be reported as cheaper from the start.
    #[test]
    fn cheaper_ev_with_higher_running_cost_is_caught() {
        let mut input = typical();
        input.price_ev = 240_000_000.0; // 10M cheaper
        input.km_per_month = 0.0;
        input.service_ice_per_month = 0.0;
        input.service_ev_per_month = 500_000.0; // 500k/month dearer
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.outcome, EvOutcome::IceCatchesUp);
        // 10M / 500k = 20 months to tie; petrol is strictly cheaper at 21.
        assert_eq!(out.break_even_months, Some(21));
    }

    #[test]
    fn equal_price_dearer_ev_is_not_cheaper_always() {
        let mut input = typical();
        input.price_ev = input.price_ice;
        input.service_ev_per_month = 5_000_000.0;
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.outcome, EvOutcome::IceCatchesUp);
        assert_eq!(out.break_even_months, Some(1));
    }

    #[test]
    fn yearly_tax_alone_can_pay_back() {
        let mut input = typical();
        input.km_per_month = 0.0;
        input.service_ice_per_month = 0.0;
        input.service_ev_per_month = 0.0;
        input.price_ev = 260_000_000.0; // 10M premium
        input.tax_ice_per_year = 4_000_000.0;
        input.tax_ev_per_year = 500_000.0; // 3.5M/yr gap
        let out = ev_comparison(&input).unwrap();
        // Month 0: -10M + 3.5M = -6.5M; m12: -3M; m24: +0.5M.
        assert_eq!(out.outcome, EvOutcome::EvPaysBack);
        assert_eq!(out.break_even_months, Some(24));
        assert!((out.yearly_tax_delta - 3_500_000.0).abs() < 1e-9);
    }

    #[test]
    fn five_year_fee_lands_on_anniversaries() {
        let mut input = typical();
        input.km_per_month = 0.0;
        input.service_ice_per_month = 0.0;
        input.service_ev_per_month = 0.0;
        input.price_ev = input.price_ice;
        input.tax_ice_per_year = 1_000_000.0;
        input.five_year_fee_ice = 300_000.0;
        let out = ev_comparison(&input).unwrap();
        let base = input.price_ice;
        let p = |y: usize| out.cumulative[y].cum_ice - base;
        assert!((p(0) - 1_000_000.0).abs() < 1e-6);
        assert!((p(4) - 5_000_000.0).abs() < 1e-6);
        // Year 5 point (month 60): 6 annual taxes + first 5-year fee.
        assert!((p(5) - 6_300_000.0).abs() < 1e-6);
        assert!((p(10) - 11_600_000.0).abs() < 1e-6);
        // 15 annual taxes (months 0..168) + 2 fees (60, 120).
        assert!((out.total_ice - base - 15_600_000.0).abs() < 1e-6);
        assert!((out.monthly_ice_avg - (1_000_000.0 / 12.0 + 5_000.0)).abs() < 1e-9);
        assert_eq!(out.outcome, EvOutcome::EvCheaperAlways);
    }

    #[test]
    fn old_payload_without_tax_parses() {
        let json = r#"{"price_ice": 1, "price_ev": 2, "km_per_month": 1,
            "fuel_price_per_liter": 1, "fuel_km_per_liter": 1,
            "electricity_price_per_kwh": 1, "ev_kwh_per_100km": 1,
            "service_ice_per_month": 0, "service_ev_per_month": 0}"#;
        let input: EvComparisonInput = serde_json::from_str(json).unwrap();
        assert_eq!(input.tax_ice_per_year, 0.0);
        assert_eq!(input.five_year_fee_ev, 0.0);
    }

    #[test]
    fn rejects_bad_input() {
        let mut input = typical();
        input.fuel_km_per_liter = 0.0;
        assert!(ev_comparison(&input).is_err());
        input = typical();
        input.price_ev = -1.0;
        assert!(ev_comparison(&input).is_err());
        input = typical();
        input.ev_kwh_per_100km = 0.0;
        assert!(ev_comparison(&input).is_err());
        input = typical();
        input.fuel_price_per_liter = 0.0;
        assert!(ev_comparison(&input).is_err());
        input = typical();
        input.tax_ev_per_year = f64::NAN;
        assert!(ev_comparison(&input).is_err());
    }
}
