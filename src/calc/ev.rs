use serde::{Deserialize, Serialize};

use super::error::CalcError;

/// Longest (and, when `own_years` is absent, the default) ownership period.
pub const MAX_YEARS: u32 = 15;

/// Average used-price drops in percent of the new price: (first year, each
/// later year). Harian Kompas used-car data, June 2026.
const RESALE_DROP_ICE: (f64, f64) = (14.5, 4.7);
const RESALE_DROP_EV: (f64, f64) = (26.6, 8.4);
/// The data covers young cars only; never estimate below this share.
const RESALE_FLOOR_PCT: f64 = 10.0;

fn default_years() -> f64 {
    f64::from(MAX_YEARS)
}

fn default_bobot() -> f64 {
    1.0
}

/// Inputs for an ICE-vs-EV total-cost-of-ownership comparison. All money
/// figures share one currency; all distances share one unit (e.g. IDR, km).
///
/// Every field added after the first release defaults so older payloads
/// (share links) still parse and reproduce their original result: with no
/// PKB rate, the estimated tax is 0, exactly as before tax support.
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
    /// Manual annual tax (PKB). `Some` overrides the estimate below.
    #[serde(default)]
    pub tax_ice_per_year: Option<f64>,
    #[serde(default)]
    pub tax_ev_per_year: Option<f64>,
    /// Extra fee every 5th anniversary (STNK renewal + new plate), on top of
    /// that year's annual tax.
    #[serde(default)]
    pub five_year_fee_ice: f64,
    #[serde(default)]
    pub five_year_fee_ev: f64,
    /// NJKB (government taxable value). `None`/0 falls back to the price.
    #[serde(default)]
    pub njkb_ice: Option<f64>,
    #[serde(default)]
    pub njkb_ev: Option<f64>,
    /// Body-type weight (Permendagri 11/2026: sedan 1.025, minibus 1.050).
    #[serde(default = "default_bobot")]
    pub bobot_ice: f64,
    #[serde(default = "default_bobot")]
    pub bobot_ev: f64,
    /// Provincial PKB rate in percent (e.g. 2 for 2%).
    #[serde(default)]
    pub pkb_rate_pct: f64,
    /// Regency surcharge on the PKB due, in percent (66, or 0 for DKI).
    #[serde(default)]
    pub opsen_pct: f64,
    /// Provincial EV incentive: percent discount on the EV's PKB (100 = exempt).
    #[serde(default)]
    pub ev_pkb_discount_pct: f64,
    /// Battery capacity in kWh (0 = unknown; range figures are omitted).
    #[serde(default)]
    pub battery_kwh: f64,
    /// Whole years until the car is sold (1 to 15).
    #[serde(default = "default_years")]
    pub own_years: f64,
    /// Sale price at the end. `None` means 0, or the estimate below when
    /// `estimate_resale` is set.
    #[serde(default)]
    pub resale_ice: Option<f64>,
    #[serde(default)]
    pub resale_ev: Option<f64>,
    #[serde(default)]
    pub estimate_resale: bool,
    /// Share of the electricity drawn that never reaches the battery.
    #[serde(default)]
    pub charging_loss_pct: f64,
    /// Share of charging done at public chargers, and their price.
    #[serde(default)]
    pub public_share_pct: f64,
    #[serde(default)]
    pub public_price_per_kwh: f64,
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

/// One car's cost split over the horizon. Categories sum to `total`, which
/// equals that car's `total_*` in the comparison.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct CostBreakdown {
    pub purchase: f64,
    pub energy: f64,
    pub service: f64,
    pub yearly_tax: f64,
    pub five_year_fee: f64,
    pub total: f64,
    pub energy_per_month: f64,
    pub service_per_month: f64,
}

/// How the annual PKB figure was reached, so the UI can show the working.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TaxEstimate {
    /// Annual tax actually used in the simulation.
    pub per_year: f64,
    /// `false` when a manual override was supplied.
    pub estimated: bool,
    /// NJKB used (falls back to the purchase price).
    pub njkb: f64,
    pub bobot: f64,
    pub rate_pct: f64,
    /// PKB before opsen and EV discount.
    pub pokok: f64,
    pub opsen: f64,
    pub discount: f64,
}

/// What the car sells for at the end of the ownership period.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Resale {
    pub value: f64,
    /// `false` when the amount was given (or defaulted to 0).
    pub estimated: bool,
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
    pub tax_ice: TaxEstimate,
    pub tax_ev: TaxEstimate,
    /// Range on a full battery (km); `None` when battery size is unknown.
    pub range_km: Option<f64>,
    /// Cost of charging a full battery at the given tariff.
    pub full_charge_cost: Option<f64>,
    pub outcome: EvOutcome,
    /// First month the cumulative totals cross (0 for `EvCheaperAlways`,
    /// `None` for `NeverWithinHorizon`).
    pub break_even_months: Option<u32>,
    pub horizon_months: u32,
    /// Money spent over the period, before any resale.
    pub total_ice: f64,
    pub total_ev: f64,
    pub resale_ice: Resale,
    pub resale_ev: Resale,
    /// Total minus resale: what owning the car really cost.
    pub net_ice: f64,
    pub net_ev: f64,
    pub breakdown_ice: CostBreakdown,
    pub breakdown_ev: CostBreakdown,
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

fn require_range(value: f64, field: &str, lo: f64, hi: f64) -> Result<f64, CalcError> {
    if !value.is_finite() || value < lo || value > hi {
        return Err(CalcError::validation(format!(
            "{field} must be between {lo} and {hi}."
        )));
    }
    Ok(value)
}

fn optional_amount(value: Option<f64>, field: &str) -> Result<Option<f64>, CalcError> {
    value.map(|v| require_amount(v, field)).transpose()
}

/// PKB = NJKB × bobot × rate, plus opsen on the PKB due, minus any
/// provincial EV discount. A manual override wins over the estimate.
fn tax_estimate(
    price: f64,
    njkb: Option<f64>,
    bobot: f64,
    rate_pct: f64,
    opsen_pct: f64,
    discount_pct: f64,
    manual: Option<f64>,
) -> TaxEstimate {
    let njkb = njkb.filter(|v| *v > 0.0).unwrap_or(price);
    let pokok = njkb * bobot * rate_pct / 100.0;
    let opsen = pokok * opsen_pct / 100.0;
    let discount = (pokok + opsen) * discount_pct / 100.0;
    let estimate = pokok + opsen - discount;
    TaxEstimate {
        per_year: manual.unwrap_or(estimate),
        estimated: manual.is_none(),
        njkb,
        bobot,
        rate_pct,
        pokok,
        opsen,
        discount,
    }
}

fn resale(price: f64, given: Option<f64>, estimate: bool, drop: (f64, f64), years: u32) -> Resale {
    let estimated = given.is_none() && estimate;
    let left = (100.0 - drop.0 - drop.1 * f64::from(years - 1)).max(RESALE_FLOOR_PCT);
    Resale {
        value: given.unwrap_or(if estimated { price * left / 100.0 } else { 0.0 }),
        estimated,
    }
}

/// Simulate cumulative ownership cost month by month until the car is
/// sold and report when (and which way) the petrol and EV spending cross.
///
/// Annual tax is due at the start of every ownership year inside the
/// period (months 0, 12, ...); the 5-yearly fee on each 5th anniversary.
/// Nothing falls due in the month of the sale. Resale only enters `net_*`.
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
    let manual_ice = optional_amount(input.tax_ice_per_year, "tax_ice_per_year")?;
    let manual_ev = optional_amount(input.tax_ev_per_year, "tax_ev_per_year")?;
    let fee_ice = require_amount(input.five_year_fee_ice, "five_year_fee_ice")?;
    let fee_ev = require_amount(input.five_year_fee_ev, "five_year_fee_ev")?;
    let njkb_ice = optional_amount(input.njkb_ice, "njkb_ice")?;
    let njkb_ev = optional_amount(input.njkb_ev, "njkb_ev")?;
    let bobot_ice = require_range(input.bobot_ice, "bobot_ice", 1.0, 1.5)?;
    let bobot_ev = require_range(input.bobot_ev, "bobot_ev", 1.0, 1.5)?;
    let rate = require_range(input.pkb_rate_pct, "pkb_rate_pct", 0.0, 10.0)?;
    let opsen = require_range(input.opsen_pct, "opsen_pct", 0.0, 100.0)?;
    let discount = require_range(input.ev_pkb_discount_pct, "ev_pkb_discount_pct", 0.0, 100.0)?;
    let battery = require_amount(input.battery_kwh, "battery_kwh")?;

    let years = require_range(input.own_years, "own_years", 1.0, f64::from(MAX_YEARS))?;
    if years.fract() != 0.0 {
        return Err(CalcError::validation(
            "own_years must be a whole number.".to_string(),
        ));
    }
    let years = years as u32;
    let horizon = years * 12;
    let given_ice = optional_amount(input.resale_ice, "resale_ice")?;
    let given_ev = optional_amount(input.resale_ev, "resale_ev")?;
    let loss = require_range(input.charging_loss_pct, "charging_loss_pct", 0.0, 50.0)?;
    let public = require_range(input.public_share_pct, "public_share_pct", 0.0, 100.0)?;
    let public_price = if public > 0.0 {
        require_positive(input.public_price_per_kwh, "public_price_per_kwh")?
    } else {
        0.0
    };

    let tax_ice = tax_estimate(price_ice, njkb_ice, bobot_ice, rate, opsen, 0.0, manual_ice);
    let tax_ev = tax_estimate(
        price_ev, njkb_ev, bobot_ev, rate, opsen, discount, manual_ev,
    );
    let tax_ice_y = tax_ice.per_year;
    let tax_ev_y = tax_ev.per_year;

    let energy_ice = km / fuel_eff * fuel_price;
    let avg_price = elec_price * (1.0 - public / 100.0) + public_price * public / 100.0;
    let delivered = 1.0 - loss / 100.0;
    let energy_ev = km / 100.0 * ev_use * avg_price / delivered;
    let monthly_ice = energy_ice + service_ice;
    let monthly_ev = energy_ev + service_ev;
    let upfront_delta = price_ev - price_ice;
    let monthly_saving = monthly_ice - monthly_ev;

    let lumps = |month: u32, tax: f64, fee: f64| -> (f64, f64) {
        (
            if month < horizon && month.is_multiple_of(12) {
                tax
            } else {
                0.0
            },
            if month > 0 && month < horizon && month.is_multiple_of(60) {
                fee
            } else {
                0.0
            },
        )
    };

    let (t0_ice, f0_ice) = lumps(0, tax_ice_y, fee_ice);
    let (t0_ev, f0_ev) = lumps(0, tax_ev_y, fee_ev);
    let (mut tax_paid_ice, mut fee_paid_ice) = (t0_ice, f0_ice);
    let (mut tax_paid_ev, mut fee_paid_ev) = (t0_ev, f0_ev);
    let mut cum_ice = price_ice + t0_ice + f0_ice;
    let mut cum_ev = price_ev + t0_ev + f0_ev;
    let ev_starts_ahead = cum_ice - cum_ev >= 0.0;
    let mut crossing: Option<u32> = None;
    let mut cumulative = vec![EvYearPoint {
        year: 0,
        cum_ice,
        cum_ev,
    }];

    for month in 1..=horizon {
        let (ti, fi) = lumps(month, tax_ice_y, fee_ice);
        let (te, fe) = lumps(month, tax_ev_y, fee_ev);
        tax_paid_ice += ti;
        fee_paid_ice += fi;
        tax_paid_ev += te;
        fee_paid_ev += fe;
        cum_ice += monthly_ice + ti + fi;
        cum_ev += monthly_ev + te + fe;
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

    let months = f64::from(horizon);
    let breakdown = |purchase: f64, energy: f64, service: f64, tax: f64, fee: f64| {
        let (e, s) = (energy * months, service * months);
        CostBreakdown {
            purchase,
            energy: e,
            service: s,
            yearly_tax: tax,
            five_year_fee: fee,
            total: purchase + e + s + tax + fee,
            energy_per_month: energy,
            service_per_month: service,
        }
    };

    let (range_km, full_charge_cost) = if battery > 0.0 {
        (
            Some(battery / ev_use * 100.0),
            Some(battery * elec_price / delivered),
        )
    } else {
        (None, None)
    };

    let resale_ice = resale(
        price_ice,
        given_ice,
        input.estimate_resale,
        RESALE_DROP_ICE,
        years,
    );
    let resale_ev = resale(
        price_ev,
        given_ev,
        input.estimate_resale,
        RESALE_DROP_EV,
        years,
    );

    Ok(EvComparison {
        upfront_delta,
        monthly_ice,
        monthly_ev,
        monthly_saving,
        monthly_ice_avg: monthly_ice + tax_ice_y / 12.0 + fee_ice / 60.0,
        monthly_ev_avg: monthly_ev + tax_ev_y / 12.0 + fee_ev / 60.0,
        yearly_tax_delta: tax_ice_y - tax_ev_y,
        tax_ice,
        tax_ev,
        range_km,
        full_charge_cost,
        outcome,
        break_even_months,
        horizon_months: horizon,
        total_ice: cum_ice,
        total_ev: cum_ev,
        net_ice: cum_ice - resale_ice.value,
        net_ev: cum_ev - resale_ev.value,
        resale_ice,
        resale_ev,
        breakdown_ice: breakdown(
            price_ice,
            energy_ice,
            service_ice,
            tax_paid_ice,
            fee_paid_ice,
        ),
        breakdown_ev: breakdown(price_ev, energy_ev, service_ev, tax_paid_ev, fee_paid_ev),
        cumulative,
    })
}

#[cfg(test)]
mod tests {
    use super::{ev_comparison, EvComparisonInput, EvOutcome};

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
            tax_ice_per_year: None,
            tax_ev_per_year: None,
            five_year_fee_ice: 0.0,
            five_year_fee_ev: 0.0,
            njkb_ice: None,
            njkb_ev: None,
            bobot_ice: 1.0,
            bobot_ev: 1.0,
            pkb_rate_pct: 0.0,
            opsen_pct: 0.0,
            ev_pkb_discount_pct: 0.0,
            battery_kwh: 0.0,
            own_years: 15.0,
            resale_ice: None,
            resale_ev: None,
            estimate_resale: false,
            charging_loss_pct: 0.0,
            public_share_pct: 0.0,
            public_price_per_kwh: 0.0,
        }
    }

    /// Strip running costs so only price and tax drive the result.
    fn tax_only() -> EvComparisonInput {
        let mut input = typical();
        input.km_per_month = 0.0;
        input.service_ice_per_month = 0.0;
        input.service_ev_per_month = 0.0;
        input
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
        assert_eq!(out.horizon_months, 180);
        assert_eq!(out.range_km, None);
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
        let mut input = tax_only();
        input.price_ev = 240_000_000.0; // 10M cheaper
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
    fn manual_yearly_tax_alone_can_pay_back() {
        let mut input = tax_only();
        input.price_ev = 260_000_000.0; // 10M premium
        input.tax_ice_per_year = Some(4_000_000.0);
        input.tax_ev_per_year = Some(500_000.0); // 3.5M/yr gap
        let out = ev_comparison(&input).unwrap();
        // Month 0: -10M + 3.5M = -6.5M; m12: -3M; m24: +0.5M.
        assert_eq!(out.outcome, EvOutcome::EvPaysBack);
        assert_eq!(out.break_even_months, Some(24));
        assert!((out.yearly_tax_delta - 3_500_000.0).abs() < 1e-9);
        assert!(!out.tax_ice.estimated);
    }

    #[test]
    fn five_year_fee_lands_on_anniversaries() {
        let mut input = tax_only();
        input.price_ev = input.price_ice;
        input.tax_ice_per_year = Some(1_000_000.0);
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

    /// DKI: NJKB × bobot × 2%, no opsen.
    #[test]
    fn estimates_dki_pkb_without_opsen() {
        let mut input = tax_only();
        input.njkb_ice = Some(200_000_000.0);
        input.bobot_ice = 1.05;
        input.pkb_rate_pct = 2.0;
        let out = ev_comparison(&input).unwrap();
        assert!(out.tax_ice.estimated);
        assert!((out.tax_ice.pokok - 4_200_000.0).abs() < 1e-6);
        assert_eq!(out.tax_ice.opsen, 0.0);
        assert!((out.tax_ice.per_year - 4_200_000.0).abs() < 1e-6);
    }

    /// Jawa Barat: 1.12% plus 66% opsen; NJKB falls back to the price.
    #[test]
    fn estimates_jabar_pkb_with_opsen_and_price_fallback() {
        let mut input = tax_only();
        input.njkb_ice = Some(0.0);
        input.pkb_rate_pct = 1.12;
        input.opsen_pct = 66.0;
        let out = ev_comparison(&input).unwrap();
        let pokok = 250_000_000.0 * 0.0112;
        assert_eq!(out.tax_ice.njkb, 250_000_000.0);
        assert!((out.tax_ice.per_year - pokok * 1.66).abs() < 1e-6);
    }

    #[test]
    fn ev_discount_and_manual_override() {
        let mut input = tax_only();
        input.pkb_rate_pct = 2.0;
        input.ev_pkb_discount_pct = 100.0;
        let out = ev_comparison(&input).unwrap();
        assert!(out.tax_ev.per_year.abs() < 1e-9);
        assert!(out.tax_ev.pokok > 0.0);
        input.ev_pkb_discount_pct = 50.0;
        let out = ev_comparison(&input).unwrap();
        assert!((out.tax_ev.per_year - 300_000_000.0 * 0.02 * 0.5).abs() < 1e-6);
        input.tax_ev_per_year = Some(123.0);
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.tax_ev.per_year, 123.0);
        assert!(!out.tax_ev.estimated);
    }

    #[test]
    fn breakdown_sums_to_totals() {
        let mut input = typical();
        input.pkb_rate_pct = 2.0;
        input.five_year_fee_ice = 300_000.0;
        input.five_year_fee_ev = 300_000.0;
        let out = ev_comparison(&input).unwrap();
        for (b, total) in [
            (&out.breakdown_ice, out.total_ice),
            (&out.breakdown_ev, out.total_ev),
        ] {
            let sum = b.purchase + b.energy + b.service + b.yearly_tax + b.five_year_fee;
            assert!((sum - b.total).abs() < 1e-3);
            assert!((b.total - total).abs() < 1e-3);
            assert!((b.five_year_fee - 600_000.0).abs() < 1e-9);
        }
        assert!((out.breakdown_ice.yearly_tax - 15.0 * 5_000_000.0).abs() < 1e-3);
        assert!((out.breakdown_ice.energy_per_month - 1_250_000.0).abs() < 1e-6);
    }

    #[test]
    fn battery_gives_range_and_charge_cost() {
        let mut input = typical();
        input.battery_kwh = 60.0;
        let out = ev_comparison(&input).unwrap();
        assert!((out.range_km.unwrap() - 400.0).abs() < 1e-9);
        assert!((out.full_charge_cost.unwrap() - 86_640.0).abs() < 1e-6);
    }

    #[test]
    fn sale_after_five_years_counts_resale() {
        let mut input = typical();
        input.own_years = 5.0;
        input.estimate_resale = true;
        input.tax_ice_per_year = Some(1_000_000.0);
        input.five_year_fee_ice = 300_000.0;
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.horizon_months, 60);
        assert_eq!(out.cumulative.len(), 6);
        // Sold at month 60: five taxes, and no plate renewal.
        assert_eq!(out.breakdown_ice.yearly_tax, 5_000_000.0);
        assert_eq!(out.breakdown_ice.five_year_fee, 0.0);
        // 100 - 14.5 - 4*4.7 = 66.7%; 100 - 26.6 - 4*8.4 = 39.8%.
        assert!((out.resale_ice.value - 250_000_000.0 * 0.667).abs() < 1e-3);
        assert!((out.resale_ev.value - 300_000_000.0 * 0.398).abs() < 1e-3);
        assert!((out.net_ev - (out.total_ev - out.resale_ev.value)).abs() < 1e-6);
        // The EV has spent less by then, yet costs more once both are sold.
        assert!(out.total_ev < out.total_ice);
        assert!(out.net_ev > out.net_ice);
        // Given amounts win, zero included.
        input.resale_ev = Some(0.0);
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.resale_ev.value, 0.0);
        assert!(!out.resale_ev.estimated);
        // Old EVs stop at the floor instead of going negative.
        input.own_years = 15.0;
        input.resale_ev = None;
        let out = ev_comparison(&input).unwrap();
        assert!((out.resale_ev.value - 30_000_000.0).abs() < 1e-3);
    }

    #[test]
    fn charging_mix_and_loss_raise_energy_cost() {
        let mut input = typical();
        input.battery_kwh = 44.0;
        input.charging_loss_pct = 12.0;
        input.public_share_pct = 25.0;
        input.public_price_per_kwh = 2_444.0;
        let out = ev_comparison(&input).unwrap();
        // 225 kWh used, /0.88 drawn, at 0.75*1444 + 0.25*2444 = 1694.
        let energy = 225.0 / 0.88 * 1_694.0;
        assert!((out.breakdown_ev.energy_per_month - energy).abs() < 1e-6);
        // A full charge at home draws 44/0.88 = 50 kWh.
        assert!((out.full_charge_cost.unwrap() - 72_200.0).abs() < 1e-6);
    }

    #[test]
    fn old_payloads_parse_and_keep_results() {
        // Pre-tax link: no tax fields at all -> tax 0.
        let json = r#"{"price_ice": 1, "price_ev": 2, "km_per_month": 1,
            "fuel_price_per_liter": 1, "fuel_km_per_liter": 1,
            "electricity_price_per_kwh": 1, "ev_kwh_per_100km": 1,
            "service_ice_per_month": 0, "service_ev_per_month": 0}"#;
        let input: EvComparisonInput = serde_json::from_str(json).unwrap();
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.tax_ice.per_year, 0.0);
        assert_eq!(input.bobot_ev, 1.0);
        // No ownership fields: 15 years and nothing back from a sale.
        assert_eq!(out.horizon_months, 180);
        assert_eq!(out.net_ev, out.total_ev);
        // v0.8.0 link: manual yearly tax numbers -> used as overrides.
        let json = r#"{"price_ice": 1, "price_ev": 2, "km_per_month": 1,
            "fuel_price_per_liter": 1, "fuel_km_per_liter": 1,
            "electricity_price_per_kwh": 1, "ev_kwh_per_100km": 1,
            "service_ice_per_month": 0, "service_ev_per_month": 0,
            "tax_ice_per_year": 4000000, "tax_ev_per_year": 500000,
            "five_year_fee_ice": 300000, "five_year_fee_ev": 300000}"#;
        let input: EvComparisonInput = serde_json::from_str(json).unwrap();
        let out = ev_comparison(&input).unwrap();
        assert_eq!(out.tax_ice.per_year, 4_000_000.0);
        assert_eq!(out.tax_ev.per_year, 500_000.0);
    }

    #[test]
    fn rejects_bad_input() {
        let cases: Vec<fn(&mut EvComparisonInput)> = vec![
            |i| i.fuel_km_per_liter = 0.0,
            |i| i.price_ev = -1.0,
            |i| i.ev_kwh_per_100km = 0.0,
            |i| i.fuel_price_per_liter = 0.0,
            |i| i.tax_ev_per_year = Some(f64::NAN),
            |i| i.pkb_rate_pct = 11.0,
            |i| i.ev_pkb_discount_pct = 101.0,
            |i| i.bobot_ice = 0.5,
            |i| i.njkb_ev = Some(-5.0),
            |i| i.battery_kwh = -1.0,
            |i| i.own_years = 0.0,
            |i| i.own_years = 16.0,
            |i| i.own_years = 2.5,
            |i| i.resale_ev = Some(-1.0),
            |i| i.charging_loss_pct = 60.0,
            |i| i.public_share_pct = 20.0, // without a public price
        ];
        for mutate in cases {
            let mut input = typical();
            mutate(&mut input);
            assert!(ev_comparison(&input).is_err());
        }
    }
}
