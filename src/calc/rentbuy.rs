use serde::{Deserialize, Serialize};

use super::error::CalcError;

fn default_appreciation() -> f64 {
    0.04
}
fn default_rent_growth() -> f64 {
    0.03
}
fn default_other_growth() -> f64 {
    0.03
}
fn default_invest_return() -> f64 {
    0.08
}
fn default_closing() -> f64 {
    0.0
}
fn default_zero() -> f64 {
    0.0
}
fn default_selling_rate() -> f64 {
    0.05
}

/// Whose typical closing costs to estimate.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClosingRegion {
    /// Indonesia, amounts in rupiah.
    Id,
    /// United States, amounts in dollars.
    Us,
}

/// BPHTB (buyer's transfer tax): 5% above the tax-free amount. Rp80M is the
/// statutory minimum (UU 1/2022) and what most cities use; Jakarta grants
/// Rp250M on a first purchase.
const BPHTB_RATE: f64 = 0.05;
const BPHTB_FREE: f64 = 80_000_000.0;
/// Notary/PPAT deeds and title transfer, share of price.
const NOTARY_RATE: f64 = 0.01;
/// Bank provision (1%) plus admin, appraisal and insurance (~1%), share of loan.
const BANK_FEE_RATE: f64 = 0.02;
/// Typical US buyer closing costs, share of price.
const US_CLOSING_RATE: f64 = 0.03;

/// PPN on a new home from a developer (rupiah prices, before PPN).
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NewHomeVat {
    /// The buyer pays all of it.
    Full,
    /// PPN DTP: the government pays it on the first Rp2B of homes priced up
    /// to Rp5B (PMK 90/2025; extension to 2027 announced).
    Relief,
}

/// Effective PPN: 12% on 11/12 of the price (PMK 131/2024).
const VAT_RATE: f64 = 0.11;
/// Luxury homes pay 12% on the full price (their PPnBM is not modeled).
const VAT_LUXURY_RATE: f64 = 0.12;
const VAT_LUXURY_PRICE: f64 = 30_000_000_000.0;
const VAT_RELIEF_PORTION: f64 = 2_000_000_000.0;
const VAT_RELIEF_MAX_PRICE: f64 = 5_000_000_000.0;

/// (paid by the buyer, borne by the government)
fn vat(kind: Option<NewHomeVat>, price: f64) -> (f64, f64) {
    let Some(kind) = kind else { return (0.0, 0.0) };
    let rate = if price >= VAT_LUXURY_PRICE {
        VAT_LUXURY_RATE
    } else {
        VAT_RATE
    };
    let borne = if kind == NewHomeVat::Relief && price <= VAT_RELIEF_MAX_PRICE {
        rate * price.min(VAT_RELIEF_PORTION)
    } else {
        0.0
    };
    (rate * price - borne, borne)
}

/// The mortgage rate from the start of `from_year` (1-based) onwards.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct RateStep {
    pub from_year: u32,
    pub rate_annual: f64,
}

/// Parts of the Indonesian closing-cost estimate.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct ClosingBreakdown {
    pub transfer_tax: f64,
    pub notary: f64,
    pub bank: f64,
}

/// One-off purchase costs: a given amount, or an estimate that follows the
/// price and loan (so a delayed, dearer purchase also costs more to close).
#[derive(Debug, Clone, Copy)]
enum Closing {
    Amount(f64),
    Estimate(ClosingRegion),
}

impl Closing {
    /// Part that does not depend on the loan.
    fn on_price(self, price: f64) -> f64 {
        match self {
            Closing::Amount(a) => a,
            Closing::Estimate(ClosingRegion::Id) => {
                BPHTB_RATE * (price - BPHTB_FREE).max(0.0) + NOTARY_RATE * price
            }
            Closing::Estimate(ClosingRegion::Us) => US_CLOSING_RATE * price,
        }
    }

    /// Share of the loan charged on top.
    fn loan_rate(self) -> f64 {
        match self {
            Closing::Estimate(ClosingRegion::Id) => BANK_FEE_RATE,
            _ => 0.0,
        }
    }

    fn total(self, price: f64, loan: f64) -> f64 {
        self.on_price(price) + self.loan_rate() * loan
    }

    fn breakdown(self, price: f64, loan: f64) -> Option<ClosingBreakdown> {
        matches!(self, Closing::Estimate(ClosingRegion::Id)).then(|| ClosingBreakdown {
            transfer_tax: BPHTB_RATE * (price - BPHTB_FREE).max(0.0),
            notary: NOTARY_RATE * price,
            bank: BANK_FEE_RATE * loan,
        })
    }
}

/// Inputs for the rent-vs-buy comparison. The first six fields drive the
/// flat first-month cash view (unchanged semantics); the `#[serde(default)]`
/// growth/wealth fields drive the net-worth simulation, so payloads and
/// share links saved before they existed keep working.
/// All money figures share one currency (e.g. IDR); rates are annual
/// fractions (0.07 = 7%).
#[derive(Debug, Clone, Deserialize)]
pub struct RentBuyInput {
    pub house_price: f64,
    pub down_payment: f64,
    pub mortgage_rate_annual: f64,
    pub tenor_years: f64,
    pub rent_per_month: f64,
    pub other_buy_costs_per_month: f64,
    #[serde(default = "default_appreciation")]
    pub home_appreciation_annual: f64,
    #[serde(default = "default_rent_growth")]
    pub rent_growth_annual: f64,
    #[serde(default = "default_other_growth")]
    pub other_growth_annual: f64,
    #[serde(default = "default_invest_return")]
    pub invest_return_annual: f64,
    #[serde(default = "default_closing")]
    pub closing_costs: f64,
    /// When set, `closing_costs` is ignored and estimated instead.
    #[serde(default)]
    pub closing_cost_estimate: Option<ClosingRegion>,
    /// PPN added on top of the closing costs; absent for existing homes.
    #[serde(default)]
    pub new_home_vat: Option<NewHomeVat>,
    /// Rates that replace `mortgage_rate_annual` later on (stepped offers,
    /// then floating), by ascending `from_year`. The balance is re-amortized
    /// at each step; steps beyond the tenor are ignored.
    #[serde(default)]
    pub rate_steps: Vec<RateStep>,
    #[serde(default = "default_selling_rate")]
    pub selling_cost_rate: f64,
    /// Whole years to wait before buying (0 = buy now, feature off).
    #[serde(default = "default_zero")]
    pub wait_years: f64,
    /// Gross monthly income for the affordability gauge (0 = hidden).
    #[serde(default = "default_zero")]
    pub gross_monthly_income: f64,
    /// Whole years until the home is sold (or the comparison ends); absent
    /// means until the loan is repaid. May be shorter or longer than that.
    #[serde(default)]
    pub stay_years: Option<f64>,
    /// When given, the result is also stated in today's money.
    #[serde(default)]
    pub inflation_annual: Option<f64>,
}

/// One point of the yearly series backing both charts (`year` 0..=stay).
/// `cum_buy`/`cum_rent` are the cash actually paid, rent and other costs
/// rising once a year (plus down payment and closing costs on the buy side);
/// the net-worth fields add home growth, investing, and amortization.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RentBuyYearPoint {
    pub year: u32,
    pub cum_buy: f64,
    pub cum_rent: f64,
    pub home_value: f64,
    pub loan_balance: f64,
    pub equity: f64,
    pub buyer_net_worth: f64,
    pub renter_net_worth: f64,
}

/// Net-worth crossover year at one appreciation assumption (`None` when
/// buying never catches up — e.g. zero appreciation with high friction).
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SensitivityPoint {
    pub appreciation: f64,
    pub break_even_year: Option<u32>,
}

/// Years in which the buyer is ahead although the renter ends ahead
/// (as-if-sold wealth, both ends inclusive).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct TemporaryLead {
    pub from_year: u32,
    pub to_year: u32,
}

/// First month at a changed mortgage rate, at that month's prices.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct RatePeriod {
    pub from_year: u32,
    pub rate_annual: f64,
    pub installment: f64,
    pub monthly_buy: f64,
    pub monthly_rent: f64,
    /// Installment ÷ today's income (`None` when income is 0/absent).
    pub installment_share: Option<f64>,
}

/// Cash-basis comparison plus the net-worth layer, over the years of the
/// stay. `break_even_months` is when the cash paid for buying (upfront
/// included) drops to what renting cost by then; `None` unless that is
/// reached, and kept, within the stay.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct RentBuyComparison {
    /// Down payment plus closing costs plus PPN.
    pub upfront_buy: f64,
    /// Closing costs used, given or estimated.
    pub closing_costs: f64,
    pub closing_breakdown: Option<ClosingBreakdown>,
    /// PPN paid by the buyer, and the part borne by the government.
    pub vat_due: f64,
    pub vat_borne: f64,
    /// One entry per later rate; empty when one rate applies throughout.
    pub rate_periods: Vec<RatePeriod>,
    pub monthly_buy: f64,
    pub monthly_rent: f64,
    pub monthly_saving: f64,
    pub break_even_months: Option<u32>,
    pub total_buy: f64,
    pub total_rent: f64,
    pub total_interest_paid: f64,
    pub end_buyer_net_worth: f64,
    pub end_renter_net_worth: f64,
    pub net_advantage_buy_minus_rent: f64,
    /// The same in today's money (`None` without `inflation_annual`).
    pub net_advantage_today: Option<f64>,
    /// First year from which the buyer stays ahead through the horizon.
    /// `None` whenever the renter ends ahead, so it never contradicts
    /// `net_advantage_buy_minus_rent`.
    pub net_worth_break_even_year: Option<u32>,
    /// Set only when the renter ends ahead but the buyer led for a while.
    pub temporary_buyer_lead: Option<TemporaryLead>,
    pub sensitivity: Vec<SensitivityPoint>,
    /// Buy signals: price ÷ annual rent (`None` when rent is zero) and
    /// first-month buy ÷ rent (`None` when rent is zero).
    pub price_to_rent: Option<f64>,
    pub payment_to_rent: Option<f64>,
    /// Appreciation at which buying breaks even by horizon (`Some(0.0)` =
    /// wins at any appreciation, `None` = cannot win below 30%/yr).
    pub required_appreciation: Option<f64>,
    /// Invest return below which buying wins (`None` = renting wins even
    /// at 0% returns).
    pub max_invest_return: Option<f64>,
    /// Waiter end wealth minus buy-now end wealth (`None` when
    /// `wait_years` is 0).
    pub wait_advantage_vs_buy_now: Option<f64>,
    /// Mortgage installment ÷ income (`None` when income is 0/absent).
    pub installment_share: Option<f64>,
    pub schedule: Vec<RentBuyYearPoint>,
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
            "{field} must be between 0 and 1 (0.07 = 7%)."
        )));
    }
    Ok(v)
}

/// Standard amortizing-loan payment: `P*r/(1-(1+r)^-n)`, `P/n` at 0% rate.
pub fn monthly_payment(principal: f64, annual_rate: f64, months: u32) -> f64 {
    if months == 0 {
        return 0.0;
    }
    let r = annual_rate / 12.0;
    if r == 0.0 {
        principal / months as f64
    } else {
        principal * r / (1.0 - (1.0 + r).powf(-(months as f64)))
    }
}

/// Rent and other costs in month `m` (1-based): they rise once a year, as
/// rental contracts do.
fn yearly_raise(first: f64, annual: f64, m: u32) -> f64 {
    first * (1.0 + annual).powf(((m - 1) / 12) as f64)
}

/// Convert an effective annual rate to its monthly compounding equivalent.
fn monthly_factor(annual: f64) -> f64 {
    (1.0 + annual).powf(1.0 / 12.0) - 1.0
}

/// One loan month: what is paid, the interest in it, and what is still owed.
struct LoanMonth {
    payment: f64,
    interest: f64,
    balance: f64,
}

/// Month-by-month loan. At each rate step the remaining balance is
/// re-amortized over the remaining months at the new rate. Covers the whole
/// stay: months after the loan is repaid cost nothing.
fn amortize(p: &Resolved, principal: f64) -> Vec<LoanMonth> {
    let months = p.years * 12;
    let mut rate = p.rate;
    let mut payment = monthly_payment(principal, rate, months);
    let mut balance = principal;
    (1..=months)
        .map(|m| {
            if let Some(step) = p.steps.iter().find(|s| (s.from_year - 1) * 12 + 1 == m) {
                rate = step.rate_annual;
                payment = monthly_payment(balance, rate, months + 1 - m);
            }
            let interest = balance * rate / 12.0;
            balance = (balance + interest - payment).max(0.0);
            LoanMonth {
                payment,
                interest,
                balance,
            }
        })
        .chain((months..p.stay * 12).map(|_| LoanMonth {
            payment: 0.0,
            interest: 0.0,
            balance: 0.0,
        }))
        .collect()
}

/// Validated, simulation-ready parameters.
struct Resolved<'a> {
    price: f64,
    dp: f64,
    rate: f64,
    /// Loan tenor.
    years: u32,
    /// Years compared.
    stay: u32,
    rent0: f64,
    other0: f64,
    apprec: f64,
    rent_g: f64,
    other_g: f64,
    invest: f64,
    closing: Closing,
    sell: f64,
    vat: Option<NewHomeVat>,
    /// Ascending, all within the tenor.
    steps: &'a [RateStep],
}

impl Resolved<'_> {
    /// Closing costs plus PPN for a purchase at `price` with `loan`.
    fn purchase_costs(&self, price: f64, loan: f64) -> f64 {
        self.closing.total(price, loan) + vat(self.vat, price).0
    }

    fn rent_at(&self, m: u32) -> f64 {
        yearly_raise(self.rent0, self.rent_g, m)
    }

    fn other_at(&self, m: u32) -> f64 {
        yearly_raise(self.other0, self.other_g, m)
    }

    fn upfront(&self) -> f64 {
        self.dp + self.purchase_costs(self.price, self.price - self.dp)
    }
}

/// Dynamic month-loop state captured at each yearly snapshot.
struct YearState {
    year: u32,
    balance: f64,
    renter_pf: f64,
    buyer_pf: f64,
    cum_buy: f64,
    cum_rent: f64,
}

fn snapshot(p: &Resolved, s: &YearState) -> RentBuyYearPoint {
    let home_value = p.price * (1.0 + p.apprec).powf(s.year as f64);
    let equity = home_value - s.balance;
    RentBuyYearPoint {
        year: s.year,
        cum_buy: s.cum_buy,
        cum_rent: s.cum_rent,
        home_value,
        loan_balance: s.balance,
        equity,
        // As-if-sold: equity net of selling friction, plus invested surplus.
        buyer_net_worth: equity - p.sell * home_value + s.buyer_pf,
        renter_net_worth: s.renter_pf,
    }
}

/// Monthly wealth simulation with yearly snapshots. Surplus investing is
/// symmetric: whoever spends less on housing that month invests the
/// difference at the invest return.
fn simulate(p: &Resolved) -> (Vec<RentBuyYearPoint>, f64) {
    let months = p.stay * 12;
    let principal = p.price - p.dp;
    let loan = amortize(p, principal);
    let inv_f = monthly_factor(p.invest);

    let mut schedule = Vec::with_capacity(p.stay as usize + 1);
    let mut renter_pf = p.upfront();
    let mut buyer_pf = 0.0;
    let mut total_interest = 0.0;
    let mut cum_buy = p.upfront();
    let mut cum_rent = 0.0;
    schedule.push(snapshot(
        p,
        &YearState {
            year: 0,
            balance: principal,
            renter_pf,
            buyer_pf,
            cum_buy,
            cum_rent,
        },
    ));

    for (m, lm) in (1..=months).zip(&loan) {
        let rent_m = p.rent_at(m);
        let buy_m = lm.payment + p.other_at(m);
        if buy_m >= rent_m {
            renter_pf = renter_pf * (1.0 + inv_f) + (buy_m - rent_m);
            buyer_pf *= 1.0 + inv_f;
        } else {
            buyer_pf = buyer_pf * (1.0 + inv_f) + (rent_m - buy_m);
            renter_pf *= 1.0 + inv_f;
        }
        total_interest += lm.interest;
        cum_buy += buy_m;
        cum_rent += rent_m;
        if m % 12 == 0 {
            schedule.push(snapshot(
                p,
                &YearState {
                    year: m / 12,
                    balance: lm.balance,
                    renter_pf,
                    buyer_pf,
                    cum_buy,
                    cum_rent,
                },
            ));
        }
    }
    (schedule, total_interest)
}

/// Buyer strictly ahead by more than rounding noise. A tie is not a lead:
/// with no selling cost both sides start equal in year 0.
fn buyer_ahead(pt: &RentBuyYearPoint) -> bool {
    pt.buyer_net_worth - pt.renter_net_worth > 1e-9 * pt.home_value.max(1.0)
}

/// First year from which the buyer stays ahead until the end.
fn crossover_year(schedule: &[RentBuyYearPoint]) -> Option<u32> {
    schedule
        .iter()
        .rev()
        .take_while(|pt| buyer_ahead(pt))
        .last()
        .map(|pt| pt.year)
}

/// The buyer's first run of leading years, when it does not last.
fn temporary_lead(schedule: &[RentBuyYearPoint]) -> Option<TemporaryLead> {
    if schedule.last().is_some_and(buyer_ahead) {
        return None;
    }
    let mut run = schedule
        .iter()
        .skip_while(|pt| !buyer_ahead(pt))
        .take_while(|pt| buyer_ahead(pt))
        .map(|pt| pt.year);
    let from_year = run.next()?;
    Some(TemporaryLead {
        from_year,
        to_year: run.last().unwrap_or(from_year),
    })
}

/// End-horizon buyer-minus-renter wealth with appreciation and invest
/// return overridden. Buyer wealth rises strictly with `apprec` and falls
/// strictly with `invest`, so both bisections below always converge.
fn advantage_at(p: &Resolved, apprec: f64, invest: f64) -> f64 {
    let q = Resolved {
        apprec,
        invest,
        ..*p
    };
    let (sched, _) = simulate(&q);
    let last = sched.last().expect("schedule always has year 0");
    last.buyer_net_worth - last.renter_net_worth
}

fn round4(x: f64) -> f64 {
    (x * 10_000.0).round() / 10_000.0
}

/// Bisection root of `f` on `[lo, hi]`; `increasing` selects the branch.
fn bisect(f: impl Fn(f64) -> f64, mut lo: f64, mut hi: f64, increasing: bool) -> f64 {
    for _ in 0..40 {
        let mid = 0.5 * (lo + hi);
        if (f(mid) > 0.0) == increasing {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    round4(0.5 * (lo + hi))
}

/// Minimum appreciation for buying to win by horizon. `Some(0.0)` wins at
/// any appreciation; `None` cannot win below 30%/yr.
fn required_appreciation(p: &Resolved) -> Option<f64> {
    if advantage_at(p, 0.0, p.invest) > 0.0 {
        return Some(0.0);
    }
    if advantage_at(p, 0.30, p.invest) < 0.0 {
        return None;
    }
    Some(bisect(|g| advantage_at(p, g, p.invest), 0.0, 0.30, true))
}

/// Maximum invest return at which buying still wins. `None` means renting
/// wins even if investments return nothing.
fn max_invest_return(p: &Resolved) -> Option<f64> {
    if advantage_at(p, p.apprec, 0.0) < 0.0 {
        return None;
    }
    if advantage_at(p, p.apprec, 1.0) >= 0.0 {
        return Some(1.0);
    }
    Some(bisect(|i| advantage_at(p, p.apprec, i), 0.0, 1.0, false))
}

/// Buy-now-vs-wait: rent and invest for `w` years, then deploy the
/// accumulated portfolio as the down payment (net of a fresh round of
/// closing costs) on the appreciated house with a new loan on the same
/// terms (rate steps start over, same PPN rules). Returns end-horizon wealth for the waiter.
///
/// Both sides get the same monthly budget, `max(rent, buy-now cost)`, which
/// is what `simulate` gives the buy-now buyer. The waiter invests whatever
/// their own housing leaves over, including after the purchase; a dearer
/// installment than buy-now is charged to the portfolio the same way.
fn wait_net_worth(p: &Resolved, w: u32) -> f64 {
    let months_total = p.stay * 12;
    let buy_now = amortize(p, p.price - p.dp);
    let inv_f = monthly_factor(p.invest);
    let budget_at = |m: u32| {
        p.rent_at(m)
            .max(buy_now[m as usize - 1].payment + p.other_at(m))
    };

    // Phase 1: rent and invest the rest of the budget.
    let mut pf = p.upfront();
    let w_m = w * 12;
    for m in 1..=w_m {
        pf = pf * (1.0 + inv_f) + budget_at(m) - p.rent_at(m);
    }
    // Purchase at year w: cash beyond the full price stays invested.
    let price_w = p.price * (1.0 + p.apprec).powf(w as f64);
    // Bank fees shrink as the down payment grows, hence the division.
    let fee = p.closing.loan_rate();
    let dp_w = ((pf - p.purchase_costs(price_w, price_w)) / (1.0 - fee)).clamp(0.0, price_w);
    let loan_w = price_w - dp_w;
    pf -= p.purchase_costs(price_w, loan_w) + dp_w;
    let loan = amortize(p, loan_w);

    // Phase 2: own for the remaining months, same budget.
    let mut balance = loan_w;
    for (m, lm) in ((w_m + 1)..=months_total).zip(&loan) {
        pf = pf * (1.0 + inv_f) + budget_at(m) - lm.payment - p.other_at(m);
        balance = lm.balance;
    }
    let home_end = p.price * (1.0 + p.apprec).powf(p.stay as f64);
    home_end * (1.0 - p.sell) - balance + pf
}

/// Crossover at appreciation 3 points lower to 2 higher. Rates clamp at zero, and
/// clamped duplicates are dropped.
fn sensitivity(p: &Resolved) -> Vec<SensitivityPoint> {
    let mut rates: Vec<f64> = [-0.03, -0.02, -0.01, 0.0, 0.01, 0.02]
        .into_iter()
        .map(|d| round4((p.apprec + d).max(0.0)))
        .collect();
    rates.dedup();
    rates
        .into_iter()
        .map(|apprec| SensitivityPoint {
            appreciation: apprec,
            break_even_year: crossover_year(&simulate(&Resolved { apprec, ..*p }).0),
        })
        .collect()
}

/// First month from which cumulative buying cash stays at or below
/// cumulative rent, on the same basis as the charted cash series.
fn cash_payback(p: &Resolved) -> Option<u32> {
    let mut gap = p.upfront();
    let mut since = (gap <= 0.0).then_some(0);
    for (m, lm) in (1..=p.stay * 12).zip(&amortize(p, p.price - p.dp)) {
        gap += lm.payment + p.other_at(m) - p.rent_at(m);
        since = if gap <= 0.0 { since.or(Some(m)) } else { None };
    }
    since
}

/// Monthly costs at the start of each later rate.
fn rate_periods(p: &Resolved, income: f64) -> Vec<RatePeriod> {
    let loan = amortize(p, p.price - p.dp);
    p.steps
        .iter()
        .filter(|step| step.from_year <= p.stay)
        .map(|step| {
            let m = (step.from_year - 1) * 12 + 1;
            let installment = loan[m as usize - 1].payment;
            RatePeriod {
                from_year: step.from_year,
                rate_annual: step.rate_annual,
                installment,
                monthly_buy: installment + p.other_at(m),
                monthly_rent: p.rent_at(m),
                installment_share: (income > 0.0).then_some(installment / income),
            }
        })
        .collect()
}

pub fn rent_buy_comparison(input: &RentBuyInput) -> Result<RentBuyComparison, CalcError> {
    let price = require_amount(input.house_price, "house_price")?;
    let dp = require_amount(input.down_payment, "down_payment")?;
    let rate = require_rate(input.mortgage_rate_annual, "mortgage_rate_annual")?;
    let tenor = require_amount(input.tenor_years, "tenor_years")?;
    let rent = require_amount(input.rent_per_month, "rent_per_month")?;
    let other = require_amount(input.other_buy_costs_per_month, "other_buy_costs_per_month")?;
    let apprec = require_rate(input.home_appreciation_annual, "home_appreciation_annual")?;
    let rent_g = require_rate(input.rent_growth_annual, "rent_growth_annual")?;
    let other_g = require_rate(input.other_growth_annual, "other_growth_annual")?;
    let invest = require_rate(input.invest_return_annual, "invest_return_annual")?;
    let closing = match input.closing_cost_estimate {
        Some(region) => Closing::Estimate(region),
        None => Closing::Amount(require_amount(input.closing_costs, "closing_costs")?),
    };
    let sell = require_rate(input.selling_cost_rate, "selling_cost_rate")?;
    let wait = require_amount(input.wait_years, "wait_years")?;
    let income = require_amount(input.gross_monthly_income, "gross_monthly_income")?;

    if price <= 0.0 {
        return Err(CalcError::validation(
            "house_price must be greater than zero.",
        ));
    }
    if dp > price {
        return Err(CalcError::validation(
            "down_payment must not exceed house_price.",
        ));
    }
    if !(1.0..=30.0).contains(&tenor) || (tenor.round() - tenor).abs() > 1e-9 {
        return Err(CalcError::validation(
            "tenor_years must be a whole number of years between 1 and 30.",
        ));
    }
    if (wait.round() - wait).abs() > 1e-9 || !(0.0..=10.0).contains(&wait) {
        return Err(CalcError::validation(
            "wait_years must be a whole number of years between 0 and 10.",
        ));
    }

    let years = tenor.round() as u32;
    let wait_y = wait.round() as u32;
    let stay = require_amount(input.stay_years.unwrap_or(tenor), "stay_years")?;
    if !(1.0..=30.0).contains(&stay) || (stay.round() - stay).abs() > 1e-9 {
        return Err(CalcError::validation(
            "stay_years must be a whole number of years between 1 and 30.",
        ));
    }
    let stay = stay.round() as u32;
    let inflation = input
        .inflation_annual
        .map(|i| require_rate(i, "inflation_annual"))
        .transpose()?;
    if wait_y >= stay {
        return Err(CalcError::validation(
            "wait_years must be less than stay_years (or tenor_years).",
        ));
    }
    let mut previous = 1;
    for step in &input.rate_steps {
        require_rate(step.rate_annual, "rate_steps.rate_annual")?;
        if step.from_year <= previous || step.from_year > 30 {
            return Err(CalcError::validation(
                "rate_steps.from_year must be ascending, between 2 and 30.",
            ));
        }
        previous = step.from_year;
    }
    let steps: &[RateStep] = if dp < price {
        let within = input.rate_steps.partition_point(|s| s.from_year <= years);
        &input.rate_steps[..within]
    } else {
        &[] // no loan, no rates
    };
    let months = years * 12;
    let principal = price - dp;
    let pmt = monthly_payment(principal, rate, months);
    // First-month cash figures (unchanged semantics).
    let monthly_buy = pmt + other;
    let monthly_saving = rent - monthly_buy;
    let p = Resolved {
        price,
        dp,
        rate,
        years,
        stay,
        rent0: rent,
        other0: other,
        apprec,
        rent_g,
        other_g,
        invest,
        closing,
        sell,
        vat: input.new_home_vat,
        steps,
    };
    let upfront = p.upfront();
    let (schedule, total_interest) = simulate(&p);
    let nw_break_even = crossover_year(&schedule);
    let last = schedule.last().expect("schedule always has year 0");
    let end_buyer = last.buyer_net_worth;
    let end_renter = last.renter_net_worth;

    Ok(RentBuyComparison {
        upfront_buy: upfront,
        closing_costs: closing.total(price, principal),
        closing_breakdown: closing.breakdown(price, principal),
        vat_due: vat(p.vat, price).0,
        vat_borne: vat(p.vat, price).1,
        rate_periods: rate_periods(&p, income),
        monthly_buy,
        monthly_rent: rent,
        monthly_saving,
        break_even_months: cash_payback(&p),
        total_buy: last.cum_buy,
        total_rent: last.cum_rent,
        total_interest_paid: total_interest,
        end_buyer_net_worth: end_buyer,
        end_renter_net_worth: end_renter,
        net_advantage_buy_minus_rent: end_buyer - end_renter,
        net_advantage_today: inflation
            .map(|i| (end_buyer - end_renter) / (1.0 + i).powf(stay as f64)),
        net_worth_break_even_year: nw_break_even,
        temporary_buyer_lead: temporary_lead(&schedule),
        sensitivity: sensitivity(&p),
        price_to_rent: (rent > 0.0).then_some(price / (12.0 * rent)),
        payment_to_rent: (rent > 0.0).then_some(monthly_buy / rent),
        required_appreciation: required_appreciation(&p),
        max_invest_return: max_invest_return(&p),
        wait_advantage_vs_buy_now: (wait_y > 0).then(|| wait_net_worth(&p, wait_y) - end_buyer),
        installment_share: (income > 0.0).then_some(pmt / income),
        schedule,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        monthly_payment, rent_buy_comparison, ClosingRegion, NewHomeVat, RateStep, RentBuyInput,
    };

    fn typical() -> RentBuyInput {
        // Realistic Jakarta case: Rp800M house, 20% DP, 7% for 20 years,
        // Rp3M/month rent, Rp500k/month other buying costs.
        // (New wealth fields take serde defaults via JSON below; struct
        // literals spell them out.)
        RentBuyInput {
            house_price: 800_000_000.0,
            down_payment: 160_000_000.0,
            mortgage_rate_annual: 0.07,
            tenor_years: 20.0,
            rent_per_month: 3_000_000.0,
            other_buy_costs_per_month: 500_000.0,
            home_appreciation_annual: 0.04,
            rent_growth_annual: 0.03,
            other_growth_annual: 0.03,
            invest_return_annual: 0.08,
            closing_costs: 0.0,
            closing_cost_estimate: None,
            new_home_vat: None,
            rate_steps: vec![],
            selling_cost_rate: 0.05,
            wait_years: 0.0,
            gross_monthly_income: 0.0,
            stay_years: None,
            inflation_annual: None,
        }
    }

    /// Rent and other costs that never rise, for closed-form cash checks.
    fn flat() -> RentBuyInput {
        RentBuyInput {
            rent_growth_annual: 0.0,
            other_growth_annual: 0.0,
            ..typical()
        }
    }

    #[test]
    fn typical_id_case_rent_wins_on_cash() {
        let out = rent_buy_comparison(&flat()).unwrap();
        assert_eq!(out.upfront_buy, 160_000_000.0);
        let expected_pmt = monthly_payment(640_000_000.0, 0.07, 240);
        assert!((out.monthly_buy - (expected_pmt + 500_000.0)).abs() < 1e-6);
        assert_eq!(out.monthly_rent, 3_000_000.0);
        // Buying costs more per month, so cash never breaks even.
        assert!(out.monthly_saving < 0.0);
        assert_eq!(out.break_even_months, None);
        assert!((out.total_buy - (160_000_000.0 + out.monthly_buy * 240.0)).abs() < 1.0);
        assert_eq!(out.total_rent, 3_000_000.0 * 240.0);
    }

    #[test]
    fn old_payloads_get_documented_defaults() {
        let input: RentBuyInput = serde_json::from_str(
            r#"{"house_price": 800000000, "down_payment": 160000000,
                "mortgage_rate_annual": 0.07, "tenor_years": 20,
                "rent_per_month": 3000000, "other_buy_costs_per_month": 500000}"#,
        )
        .unwrap();
        assert_eq!(input.home_appreciation_annual, 0.04);
        assert_eq!(input.rent_growth_annual, 0.03);
        assert_eq!(input.other_growth_annual, 0.03);
        assert_eq!(input.invest_return_annual, 0.08);
        assert_eq!(input.closing_costs, 0.0);
        assert_eq!(input.selling_cost_rate, 0.05);
    }

    #[test]
    fn schedule_anchors_and_grows_monotonically() {
        let out = rent_buy_comparison(&typical()).unwrap();
        assert_eq!(out.schedule.len(), 21);
        assert_eq!(out.schedule[0].year, 0);
        assert_eq!(out.schedule[0].cum_buy, 160_000_000.0);
        assert_eq!(out.schedule[0].cum_rent, 0.0);
        for w in out.schedule.windows(2) {
            assert!(w[1].cum_buy >= w[0].cum_buy);
            assert!(w[1].cum_rent >= w[0].cum_rent);
        }
        let last = out.schedule.last().unwrap();
        assert!((last.cum_buy - out.total_buy).abs() < 1.0);
        assert!((last.cum_rent - out.total_rent).abs() < 1.0);
    }

    #[test]
    fn cheap_rent_pays_back() {
        let mut input = flat();
        input.rent_per_month = 8_000_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert!(out.monthly_saving > 0.0);
        let expected = (160_000_000.0_f64 / out.monthly_saving).ceil() as u32;
        assert_eq!(out.break_even_months, Some(expected));
        // Crossover sits inside the charted schedule.
        let cross = out.schedule.iter().position(|p| p.cum_buy <= p.cum_rent);
        assert_eq!(cross, Some((expected.div_ceil(12)) as usize));
    }

    #[test]
    fn zero_down_payment_wins_immediately() {
        let mut input = typical();
        input.down_payment = 0.0;
        input.rent_per_month = 8_000_000.0;
        assert_eq!(
            rent_buy_comparison(&input).unwrap().break_even_months,
            Some(0)
        );
    }

    /// Regression: no down payment but dearer monthly buying must not be
    /// reported as "buying is cheaper from day one".
    #[test]
    fn zero_down_payment_dearer_monthly_never_pays_back() {
        let mut input = typical();
        input.down_payment = 0.0;
        input.rent_per_month = 1_000_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert!(out.monthly_saving < 0.0);
        assert_eq!(out.break_even_months, None);
    }

    #[test]
    fn zero_rate_uses_straight_division() {
        assert_eq!(monthly_payment(120_000_000.0, 0.0, 120), 1_000_000.0);
        let mut input = typical();
        input.mortgage_rate_annual = 0.0;
        let out = rent_buy_comparison(&input).unwrap();
        let expected = 640_000_000.0 / 240.0 + 500_000.0;
        assert!((out.monthly_buy - expected).abs() < 1e-6);
    }

    #[test]
    fn typical_defaults_is_a_close_race_renter_wins() {
        let out = rent_buy_comparison(&typical()).unwrap();
        // Honest math: 8% market returns on the DP + monthly surplus beat
        // 4% appreciation against a 7% mortgage — but only just.
        assert_eq!(out.break_even_months, None);
        assert_eq!(out.net_worth_break_even_year, None);
        assert!(out.end_buyer_net_worth > 1_000_000_000.0);
        assert!(out.end_renter_net_worth > out.end_buyer_net_worth);
        assert!(out.net_advantage_buy_minus_rent < 0.0);
        // ...while one point more appreciation flips the verdict early.
        assert_eq!(out.sensitivity[3].appreciation, 0.04);
        assert_eq!(out.sensitivity[3].break_even_year, None);
        assert!(out.sensitivity[4].break_even_year.is_some());
        assert!(out.sensitivity[5].break_even_year.is_some());
    }

    #[test]
    fn higher_appreciation_crosses_over_early() {
        let mut input = typical();
        input.home_appreciation_annual = 0.06;
        let out = rent_buy_comparison(&input).unwrap();
        // Leverage cuts both ways: 6% on the whole house accrues to the
        // 20% equity stake, so buying pulls ahead within a few years.
        let year = out.net_worth_break_even_year.expect("must cross over");
        assert!((1..=20).contains(&year));
        assert!(out.end_buyer_net_worth > out.end_renter_net_worth);
        assert!(out.net_advantage_buy_minus_rent > 0.0);
        assert!(
            (out.net_advantage_buy_minus_rent
                - (out.end_buyer_net_worth - out.end_renter_net_worth))
                .abs()
                < 1.0
        );
    }

    #[test]
    fn net_worth_anchors_match_model() {
        let out = rent_buy_comparison(&typical()).unwrap();
        let first = &out.schedule[0];
        assert_eq!(first.home_value, 800_000_000.0);
        assert_eq!(first.loan_balance, 640_000_000.0);
        assert_eq!(first.equity, 160_000_000.0);
        // As-if-sold at year 0: equity minus 5% selling friction.
        assert_eq!(first.buyer_net_worth, 120_000_000.0);
        assert_eq!(first.renter_net_worth, 160_000_000.0);
        let last = out.schedule.last().unwrap();
        assert_eq!(last.year, 20);
        // Loan fully amortized; home compounded 20y at 4%.
        assert!(last.loan_balance.abs() < 1.0);
        assert!((last.home_value - 800_000_000.0 * 1.04_f64.powi(20)).abs() < 1.0);
        assert!((last.equity - last.home_value).abs() < 1.0);
        assert!((out.end_buyer_net_worth - last.buyer_net_worth).abs() < 1e-6);
        assert!((out.end_renter_net_worth - last.renter_net_worth).abs() < 1e-6);
    }

    #[test]
    fn total_interest_matches_amortization() {
        let out = rent_buy_comparison(&typical()).unwrap();
        let pmt = monthly_payment(640_000_000.0, 0.07, 240);
        assert!((out.total_interest_paid - (pmt * 240.0 - 640_000_000.0)).abs() < 1.0);
        assert!(out.total_interest_paid > 0.0);
    }

    #[test]
    fn closing_costs_fold_into_cash_and_wealth_views() {
        let mut input = flat();
        input.closing_costs = 20_000_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert_eq!(out.schedule[0].cum_buy, 180_000_000.0);
        assert!((out.total_buy - (180_000_000.0 + out.monthly_buy * 240.0)).abs() < 1.0);
        // Renter invests the same upfront instead.
        assert_eq!(out.schedule[0].renter_net_worth, 180_000_000.0);
    }

    #[test]
    fn signals_match_typical_case() {
        let out = rent_buy_comparison(&typical()).unwrap();
        // 800M ÷ 36M annual rent sits in rent territory on the 15/20 scale.
        let ptr = out.price_to_rent.expect("rent is nonzero");
        assert!((ptr - 22.2222).abs() < 0.01, "{ptr}");
        let pmt = monthly_payment(640_000_000.0, 0.07, 240);
        let pr = out.payment_to_rent.expect("rent is nonzero");
        assert!((pr - (pmt + 500_000.0) / 3_000_000.0).abs() < 1e-9);
        // End-horizon flips between 4% and 5%: the required rate hides in
        // between, and 8% investing beats buying (max return below it).
        let req = out.required_appreciation.expect("flips in range");
        assert!((0.04..0.05).contains(&req), "{req}");
        let max_i = out.max_invest_return.expect("wins at 0%");
        assert!((0.0..0.08).contains(&max_i), "{max_i}");
        assert_eq!(out.wait_advantage_vs_buy_now, None);
        assert_eq!(out.installment_share, None);
    }

    #[test]
    fn zero_rent_gives_null_ratios() {
        let mut input = typical();
        input.rent_per_month = 0.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert_eq!(out.price_to_rent, None);
        assert_eq!(out.payment_to_rent, None);
    }

    #[test]
    fn income_share_uses_installment_only() {
        let mut input = typical();
        input.gross_monthly_income = 20_000_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        let share = out.installment_share.expect("income given");
        assert!((share - (out.monthly_buy - 500_000.0) / 20_000_000.0).abs() < 1e-12);
        assert!(share < 0.30, "comfortable band: {share}");
    }

    #[test]
    fn wait_zero_matches_buy_now_internally() {
        let input = typical();
        let out = rent_buy_comparison(&input).unwrap();
        // wait_net_worth(0) must reproduce the buy-now end wealth exactly
        // (same purchase, same loan, same horizon).
        let p = super::Resolved {
            price: input.house_price,
            dp: input.down_payment,
            rate: input.mortgage_rate_annual,
            years: 20,
            stay: 20,
            rent0: input.rent_per_month,
            other0: input.other_buy_costs_per_month,
            apprec: input.home_appreciation_annual,
            rent_g: input.rent_growth_annual,
            other_g: input.other_growth_annual,
            invest: input.invest_return_annual,
            closing: super::Closing::Amount(input.closing_costs),
            vat: None,
            steps: &[],
            sell: input.selling_cost_rate,
        };
        assert!((super::wait_net_worth(&p, 0) - out.end_buyer_net_worth).abs() < 1.0);
    }

    /// Regression: the buyer leads years 5+ but the renter ends far ahead,
    /// so the headline year must be empty and the lead reported as temporary.
    #[test]
    fn temporary_lead_is_not_a_win() {
        let mut input = typical();
        input.home_appreciation_annual = 0.06;
        input.invest_return_annual = 0.12;
        input.tenor_years = 30.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert!(out.net_advantage_buy_minus_rent < 0.0);
        assert_eq!(out.net_worth_break_even_year, None);
        let lead = out.temporary_buyer_lead.expect("buyer leads for a while");
        assert_eq!(lead.from_year, 5);
        assert!(lead.to_year > lead.from_year && lead.to_year < 30);
        for pt in &out.schedule {
            let inside = (lead.from_year..=lead.to_year).contains(&pt.year);
            assert_eq!(pt.buyer_net_worth > pt.renter_net_worth, inside);
        }
    }

    /// Regression: with no selling cost both start equal; a tie in year 0
    /// was reported as "buying wins from year 0" at every appreciation.
    #[test]
    fn year_zero_tie_is_not_a_crossover() {
        let mut input = typical();
        input.selling_cost_rate = 0.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert!(out.net_advantage_buy_minus_rent < 0.0);
        assert_eq!(out.net_worth_break_even_year, None);
        assert!(out.sensitivity.iter().all(|s| s.break_even_year != Some(0)));
    }

    #[test]
    fn crossover_always_agrees_with_end_result() {
        for g in [0.0, 0.03, 0.05, 0.07] {
            for i in [0.04, 0.08, 0.12] {
                for rent in [2_000_000.0, 5_000_000.0] {
                    for sell in [0.0, 0.05] {
                        let mut input = typical();
                        input.home_appreciation_annual = g;
                        input.invest_return_annual = i;
                        input.rent_per_month = rent;
                        input.selling_cost_rate = sell;
                        let out = rent_buy_comparison(&input).unwrap();
                        assert_eq!(
                            out.net_worth_break_even_year.is_some(),
                            out.net_advantage_buy_minus_rent > 1.0,
                            "g={g} i={i} rent={rent} sell={sell}"
                        );
                        if out.net_worth_break_even_year.is_some() {
                            assert_eq!(out.temporary_buyer_lead, None);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn cash_payback_includes_closing_costs() {
        let mut input = flat();
        input.rent_per_month = 8_000_000.0;
        input.closing_costs = 60_000_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert_eq!(out.upfront_buy, 220_000_000.0);
        let months = out.break_even_months.unwrap();
        assert_eq!(months, (220_000_000.0 / out.monthly_saving).ceil() as u32);
        // Same place the charted cash lines cross.
        let cross = out.schedule.iter().position(|p| p.cum_buy <= p.cum_rent);
        assert_eq!(cross, Some(months.div_ceil(12) as usize));
        // Closing costs alone also have to be won back.
        input.down_payment = 0.0;
        assert!(rent_buy_comparison(&input).unwrap().break_even_months > Some(0));
    }

    /// Regression: savings after a delayed purchase, and cash beyond the
    /// full price, used to vanish. Expected values come from an independent
    /// equal-budget simulation.
    #[test]
    fn waiting_keeps_the_same_budget() {
        let mut input = typical();
        input.wait_years = 5.0;
        let adv = rent_buy_comparison(&input)
            .unwrap()
            .wait_advantage_vs_buy_now
            .unwrap();
        assert!((adv + 37_080_000.0).abs() < 100_000.0, "{adv}");
        input.wait_years = 10.0;
        input.down_payment = 640_000_000.0;
        let adv = rent_buy_comparison(&input)
            .unwrap()
            .wait_advantage_vs_buy_now
            .unwrap();
        assert!((adv - 38_360_000.0).abs() < 100_000.0, "{adv}");
    }

    #[test]
    fn sensitivity_drops_clamped_duplicates() {
        let mut input = typical();
        input.home_appreciation_annual = 0.01;
        let rates: Vec<f64> = rent_buy_comparison(&input)
            .unwrap()
            .sensitivity
            .iter()
            .map(|s| s.appreciation)
            .collect();
        assert_eq!(rates, [0.0, 0.01, 0.02, 0.03]);
    }

    #[test]
    fn closing_costs_are_estimated_from_price_and_loan() {
        let mut input = typical();
        input.closing_costs = 1.0; // ignored
        input.closing_cost_estimate = Some(ClosingRegion::Id);
        let out = rent_buy_comparison(&input).unwrap();
        let b = out.closing_breakdown.unwrap();
        assert!((b.transfer_tax - 36_000_000.0).abs() < 1e-3); // 5% of 720M
        assert!((b.notary - 8_000_000.0).abs() < 1e-3);
        assert!((b.bank - 12_800_000.0).abs() < 1e-3); // 2% of 640M
        assert!((out.closing_costs - 56_800_000.0).abs() < 1e-3);
        assert!((out.upfront_buy - 216_800_000.0).abs() < 1e-3);
        // Same result as typing the amount in.
        let mut typed = typical();
        typed.closing_costs = out.closing_costs;
        let typed = rent_buy_comparison(&typed).unwrap();
        assert!((typed.end_renter_net_worth - out.end_renter_net_worth).abs() < 1.0);
        // Under the tax-free amount and without a loan only the notary is left.
        input.house_price = 70_000_000.0;
        input.down_payment = 70_000_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert!((out.closing_costs - 700_000.0).abs() < 1e-3);

        input.closing_cost_estimate = Some(ClosingRegion::Us);
        input.house_price = 400_000.0;
        input.down_payment = 80_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert!((out.closing_costs - 12_000.0).abs() < 1e-6);
        assert_eq!(out.closing_breakdown, None);
    }

    fn steps(list: &[(u32, f64)]) -> Vec<RateStep> {
        list.iter()
            .map(|&(from_year, rate_annual)| RateStep {
                from_year,
                rate_annual,
            })
            .collect()
    }

    fn floating() -> RentBuyInput {
        let mut input = flat();
        input.mortgage_rate_annual = 0.05;
        input.rate_steps = steps(&[(4, 0.11)]);
        input.gross_monthly_income = 15_000_000.0;
        input
    }

    #[test]
    fn floating_rate_reamortizes_the_balance() {
        let out = rent_buy_comparison(&floating()).unwrap();
        assert_eq!(out.rate_periods.len(), 1);
        let after = out.rate_periods[0];
        assert_eq!(after.from_year, 4);
        let owed = out.schedule[3].loan_balance;
        assert!((after.installment - monthly_payment(owed, 0.11, 204)).abs() < 1e-3);
        assert!((after.installment_share.unwrap() - after.installment / 15e6).abs() < 1e-12);
        assert!(after.monthly_buy > out.monthly_buy);
        // Fully repaid, and every rupiah paid is principal or interest.
        assert!(out.schedule[20].loan_balance < 1.0);
        let paid = out.total_buy - 160_000_000.0 - 240.0 * 500_000.0;
        assert!((paid - 640_000_000.0 - out.total_interest_paid).abs() < 1.0);
    }

    #[test]
    fn floating_at_the_same_rate_changes_nothing() {
        let plain = rent_buy_comparison(&typical()).unwrap();
        let mut input = typical();
        input.wait_years = 5.0;
        let wait = rent_buy_comparison(&input).unwrap();
        input.rate_steps = steps(&[(4, 0.07)]);
        let same = rent_buy_comparison(&input).unwrap();
        assert!(
            (same.net_advantage_buy_minus_rent - plain.net_advantage_buy_minus_rent).abs() < 1.0
        );
        assert!((same.total_interest_paid - plain.total_interest_paid).abs() < 1.0);
        let (a, b) = (
            same.wait_advantage_vs_buy_now.unwrap(),
            wait.wait_advantage_vs_buy_now.unwrap(),
        );
        assert!((a - b).abs() < 1.0);
        // Nor does it matter without a loan.
        input.down_payment = input.house_price;
        assert!(rent_buy_comparison(&input).unwrap().rate_periods.is_empty());
        input.down_payment = 160_000_000.0;
        // Steps after the loan is repaid do not count.
        input.rate_steps = steps(&[(21, 0.11)]);
        input.wait_years = 0.0;
        assert_eq!(rent_buy_comparison(&input).unwrap(), plain);
    }

    /// A cheap fixed period can win the upfront cash back and the floating
    /// installment lose it again: that is not a payback.
    #[test]
    fn floating_payback_has_to_last() {
        let mut input = floating();
        input.down_payment = 0.0;
        input.rent_per_month = 6_500_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert!(out.monthly_saving > 0.0);
        assert!(out.schedule[3].cum_buy < out.schedule[3].cum_rent);
        assert_eq!(out.break_even_months, None);
        input.rent_per_month = 12_000_000.0;
        input.closing_costs = 60_000_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        let months = out.break_even_months.unwrap();
        let cross = out.schedule.iter().position(|p| p.cum_buy <= p.cum_rent);
        assert_eq!(cross, Some(months.div_ceil(12) as usize));
    }

    #[test]
    fn rate_steps_are_validated() {
        for list in [
            &[(1, 0.11)][..],
            &[(4, 11.0)],
            &[(4, 0.08), (4, 0.09)],
            &[(7, 0.08), (4, 0.09)],
            &[(31, 0.11)],
        ] {
            let mut input = typical();
            input.rate_steps = steps(list);
            assert!(rent_buy_comparison(&input).is_err(), "{list:?}");
        }
    }

    /// A published stepped offer: 4% years 1-3, 7.99% years 4-6, 9.99%
    /// years 7-10, then floating at 11%.
    #[test]
    fn stepped_rates_reamortize_at_every_step() {
        let mut input = flat();
        input.mortgage_rate_annual = 0.04;
        input.rate_steps = steps(&[(4, 0.0799), (7, 0.0999), (11, 0.11)]);
        let out = rent_buy_comparison(&input).unwrap();
        assert_eq!(out.rate_periods.len(), 3);
        for period in &out.rate_periods {
            let done = period.from_year - 1;
            let owed = out.schedule[done as usize].loan_balance;
            let expected = monthly_payment(owed, period.rate_annual, (20 - done) * 12);
            assert!((period.installment - expected).abs() < 1e-3);
        }
        assert!(out.schedule[20].loan_balance < 1.0);
        let paid = out.total_buy - 160_000_000.0 - 240.0 * 500_000.0;
        assert!((paid - 640_000_000.0 - out.total_interest_paid).abs() < 1.0);
    }

    #[test]
    fn new_home_vat_is_an_upfront_cost() {
        let run = |price: f64, kind| {
            let mut input = typical();
            input.house_price = price;
            input.new_home_vat = Some(kind);
            rent_buy_comparison(&input).unwrap()
        };
        let near = |a: f64, b: f64| assert!((a - b).abs() < 1.0, "{a} vs {b}");
        let full = run(800e6, NewHomeVat::Full);
        near(full.vat_due, 88e6);
        near(full.upfront_buy, 248e6);
        let relief = run(800e6, NewHomeVat::Relief);
        near(relief.vat_due, 0.0);
        near(relief.vat_borne, 88e6);
        near(relief.upfront_buy, 160e6);
        // Rp3B: only the first Rp2B is covered. Above Rp5B: nothing is.
        near(run(3e9, NewHomeVat::Relief).vat_due, 110e6);
        near(run(5e9, NewHomeVat::Relief).vat_due, 330e6);
        near(run(6e9, NewHomeVat::Relief).vat_due, 660e6);
        near(run(30e9, NewHomeVat::Full).vat_due, 3.6e9);
        // Costs the buyer exactly what the same closing cost would.
        let mut typed = typical();
        typed.closing_costs = 88e6;
        let typed = rent_buy_comparison(&typed).unwrap();
        near(
            typed.net_advantage_buy_minus_rent,
            full.net_advantage_buy_minus_rent,
        );
    }

    #[test]
    fn sensitivity_is_monotonic_and_centered() {
        let out = rent_buy_comparison(&typical()).unwrap();
        assert_eq!(out.sensitivity.len(), 6);
        assert_eq!(out.sensitivity[3].appreciation, 0.04);
        assert_eq!(
            out.sensitivity[3].break_even_year,
            out.net_worth_break_even_year
        );
        let mut prev: Option<u32> = None;
        let mut first = true;
        for pt in &out.sensitivity {
            if !first {
                // Higher appreciation can only pull the crossover earlier.
                match (prev, pt.break_even_year) {
                    (Some(a), Some(b)) => assert!(b <= a),
                    (None, _) => {}
                    (Some(_), None) => panic!("crossover lost at higher appreciation"),
                }
            }
            first = false;
            prev = pt.break_even_year;
        }
    }

    /// A shorter stay is the same simulation cut off early; a longer one
    /// keeps going without installments.
    #[test]
    fn stay_sets_the_horizon() {
        let full = rent_buy_comparison(&floating()).unwrap();
        let mut input = floating();
        input.stay_years = Some(7.0);
        input.inflation_annual = Some(0.03);
        let short = rent_buy_comparison(&input).unwrap();
        assert_eq!(short.schedule[..], full.schedule[..8]);
        assert!(short.schedule[7].loan_balance > 1e8);
        let today = short.net_advantage_buy_minus_rent / 1.03_f64.powi(7);
        assert!((short.net_advantage_today.unwrap() - today).abs() < 1e-3);
        assert_eq!(full.net_advantage_today, None);
        // Rates that start after the sale are not listed.
        input.stay_years = Some(3.0);
        assert!(rent_buy_comparison(&input).unwrap().rate_periods.is_empty());

        input.stay_years = Some(25.0);
        let long = rent_buy_comparison(&input).unwrap();
        assert_eq!(long.schedule[..21], full.schedule[..]);
        assert_eq!(long.total_interest_paid, full.total_interest_paid);
        let paid = long.schedule[25].cum_buy - long.schedule[20].cum_buy;
        assert!((paid - 60.0 * 500_000.0).abs() < 1.0);

        for (stay, wait) in [(0.0, 0.0), (31.0, 0.0), (5.5, 0.0), (5.0, 5.0)] {
            input.stay_years = Some(stay);
            input.wait_years = wait;
            assert!(rent_buy_comparison(&input).is_err(), "{stay} {wait}");
        }
    }

    /// Rising rent can win the upfront cash back even when renting starts
    /// out cheaper per month.
    #[test]
    fn payback_counts_rent_increases() {
        let mut input = typical();
        input.mortgage_rate_annual = 0.05;
        input.rent_per_month = 4_600_000.0;
        input.closing_costs = 56_800_000.0;
        let out = rent_buy_comparison(&input).unwrap();
        assert!(out.monthly_saving < 0.0);
        let months = out.break_even_months.expect("rent overtakes");
        assert!((196..=210).contains(&months), "{months}");
        assert!((out.schedule[2].cum_rent - 4.6e6 * 12.0 * 2.03).abs() < 1.0);
    }

    #[test]
    fn rejects_bad_input() {
        let mut input = typical();
        input.down_payment = 900_000_000.0;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.tenor_years = 0.0;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.tenor_years = 20.5;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.mortgage_rate_annual = 1.5;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.house_price = -1.0;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.home_appreciation_annual = 1.5;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.invest_return_annual = -0.1;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.selling_cost_rate = 2.0;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.closing_costs = -1.0;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.wait_years = 99.0;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.wait_years = 2.5;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.wait_years = 20.0;
        assert!(rent_buy_comparison(&input).is_err());
        input = typical();
        input.gross_monthly_income = -1.0;
        assert!(rent_buy_comparison(&input).is_err());
    }
}
