use serde::{Deserialize, Serialize};

use super::error::CalcError;
use super::flatloan::effective_monthly_rate;

/// Maximum debts per plan and months per simulation (100 years — a guard
/// validation makes unreachable, see below).
const MAX_DEBTS: usize = 12;
const MAX_MONTHS: u32 = 1200;

/// How a debt's effective monthly rate, used in the simulation, is found:
/// `effective` divides by 12, the others run through the flat-loan solver
/// (same math as `/kalkulator/bunga-flat`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RateKind {
    #[default]
    Effective,
    /// A flat quote on a loan starting now.
    Flat,
    /// A running fixed-installment loan (vehicle, KTA): the rate is solved
    /// from the remaining principal, installment and months left.
    Installment,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DebtInput {
    pub name: String,
    #[serde(default)]
    pub balance: f64,
    #[serde(default)]
    pub annual_rate: f64,
    #[serde(default)]
    pub rate_kind: RateKind,
    /// Full tenor for `flat`, months left for `installment`.
    #[serde(default)]
    pub tenor_months: f64,
    /// Minimum monthly payment (`effective`) or the fixed installment
    /// (`installment`); `flat` derives its own.
    #[serde(default)]
    pub min_payment: f64,
    /// Whether the lender takes extra payments. If not, the debt only gets
    /// its regular installment.
    #[serde(default = "default_true")]
    pub accepts_extra: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize)]
pub struct DebtPayoffInput {
    #[serde(default)]
    pub debts: Vec<DebtInput>,
    #[serde(default)]
    pub extra_payment: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DebtResult {
    pub name: String,
    pub payoff_month: u32,
    pub interest_paid: f64,
    /// Effective rate, monthly × 12.
    pub annual_rate: f64,
    pub accepts_extra: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct PayoffPlan {
    pub strategy: &'static str,
    pub total_months: u32,
    pub total_interest: f64,
    pub first_win_month: u32,
    pub debts: Vec<DebtResult>,
    /// Indices into `debts` in the order extra money goes out; debts that
    /// take no extra are left out.
    pub focus_order: Vec<usize>,
    /// Total remaining balance per month (month 0..=total) for the chart.
    pub schedule: Vec<f64>,
}

/// Avalanche vs snowball on the same debts, plus the verdict deltas.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DebtPayoffComparison {
    pub avalanche: PayoffPlan,
    pub snowball: PayoffPlan,
    /// Paying only the regular installments: no extra, and nothing passed on
    /// from debts already cleared. `None` when that takes over 100 years.
    pub minimum_only: Option<PayoffPlan>,
    pub interest_saved_avalanche: f64,
    pub months_saved_avalanche: i64,
}

fn require_amount(value: f64, field: &str) -> Result<f64, CalcError> {
    if !value.is_finite() || value < 0.0 {
        return Err(CalcError::validation(format!(
            "{field} must be a non-negative number."
        )));
    }
    Ok(value)
}

struct ResolvedDebt {
    name: String,
    balance: f64,
    monthly_rate: f64,
    /// Fixed monthly obligation (flat installment, or min payment).
    obligation: f64,
    accepts_extra: bool,
}

fn resolve(debts: &[DebtInput]) -> Result<Vec<ResolvedDebt>, CalcError> {
    if debts.is_empty() || debts.len() > MAX_DEBTS {
        return Err(CalcError::validation(format!(
            "debts must hold between 1 and {MAX_DEBTS} entries."
        )));
    }
    debts
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let tag = format!("debts[{i}]");
            let name = d.name.trim().to_string();
            if name.is_empty() || name.chars().count() > 64 {
                return Err(CalcError::validation(format!(
                    "{tag}.name must be 1–64 characters."
                )));
            }
            let balance = require_amount(d.balance, &format!("{tag}.balance"))?;
            if balance <= 0.0 {
                return Err(CalcError::validation(format!(
                    "{tag}.balance must be greater than zero."
                )));
            }
            let rate = require_amount(d.annual_rate, &format!("{tag}.annual_rate"))?;
            if rate > 1.0 {
                return Err(CalcError::validation(format!(
                    "{tag}.annual_rate must be between 0 and 1 (0.12 = 12%)."
                )));
            }
            let min = require_amount(d.min_payment, &format!("{tag}.min_payment"))?;
            let (monthly_rate, obligation) = match d.rate_kind {
                RateKind::Effective => {
                    let r = rate / 12.0;
                    if min <= balance * r {
                        return Err(CalcError::validation(format!(
                            "{tag}.min_payment must exceed the first month's interest."
                        )));
                    }
                    (r, min)
                }
                RateKind::Flat => {
                    let tenor = require_amount(d.tenor_months, &format!("{tag}.tenor_months"))?;
                    if !(1.0..=360.0).contains(&tenor) || (tenor.round() - tenor).abs() > 1e-9 {
                        return Err(CalcError::validation(format!(
                            "{tag}.tenor_months must be a whole number of months between 1 and 360."
                        )));
                    }
                    let n = tenor.round() as u32;
                    let installment = balance * (1.0 + rate * n as f64 / 12.0) / n as f64;
                    let r = effective_monthly_rate(balance, installment, n);
                    (r, installment)
                }
                RateKind::Installment => {
                    let left = require_amount(d.tenor_months, &format!("{tag}.tenor_months"))?;
                    if !(1.0..=360.0).contains(&left) || (left.round() - left).abs() > 1e-9 {
                        return Err(CalcError::validation(format!(
                            "{tag}.tenor_months must be a whole number of months between 1 and 360."
                        )));
                    }
                    if min * left < balance {
                        return Err(CalcError::validation(format!(
                            "{tag}.min_payment times the months left must cover the balance."
                        )));
                    }
                    (
                        effective_monthly_rate(balance, min, left.round() as u32),
                        min,
                    )
                }
            };
            Ok(ResolvedDebt {
                name,
                balance,
                monthly_rate,
                obligation,
                accepts_extra: d.accepts_extra,
            })
        })
        .collect()
}

/// Simulate one payoff order (`order` holds debt indices, focus-first).
/// Every debt gets its minimum (or fixed installment); with `budget` set,
/// whatever that leaves of the monthly budget (extra, cleared debts'
/// installments, the unused part of a last installment) goes to the first
/// unpaid debt in order, rolling over within the same month.
fn simulate(
    debts: &[ResolvedDebt],
    order: Vec<usize>,
    budget: Option<f64>,
    strategy: &'static str,
) -> Result<PayoffPlan, CalcError> {
    let mut balances: Vec<f64> = debts.iter().map(|d| d.balance).collect();
    let mut interests = vec![0.0; debts.len()];
    let mut payoff_month: Vec<Option<u32>> = vec![None; debts.len()];
    let mut total_interest = 0.0;
    let mut schedule = Vec::with_capacity(64);
    schedule.push(balances.iter().sum());
    let mut month = 0u32;

    while payoff_month.iter().any(|p| p.is_none()) {
        if month >= MAX_MONTHS {
            return Err(CalcError::validation(
                "debts never amortize at these payments.".to_string(),
            ));
        }
        month += 1;
        let mut paid = 0.0;
        for (idx, debt) in debts.iter().enumerate() {
            if payoff_month[idx].is_some() {
                continue;
            }
            let owed = balances[idx] * debt.monthly_rate;
            let pay = debt.obligation.min(balances[idx] + owed);
            let interest = owed.min(pay);
            balances[idx] = (balances[idx] + owed - pay).max(0.0);
            paid += pay;
            interests[idx] += interest;
            total_interest += interest;
            if balances[idx] < 0.01 {
                balances[idx] = 0.0;
                payoff_month[idx] = Some(month);
            }
        }
        let mut pool = budget.map_or(0.0, |b| b - paid);
        for &idx in &order {
            if pool < 0.01 {
                break;
            }
            if payoff_month[idx].is_some() {
                continue;
            }
            let pay = pool.min(balances[idx]);
            balances[idx] -= pay;
            pool -= pay;
            if balances[idx] < 0.01 {
                balances[idx] = 0.0;
                payoff_month[idx] = Some(month);
            }
        }
        schedule.push(balances.iter().sum());
    }

    let debts_out = debts
        .iter()
        .enumerate()
        .map(|(idx, d)| DebtResult {
            name: d.name.clone(),
            payoff_month: payoff_month[idx].unwrap_or(month),
            interest_paid: interests[idx],
            annual_rate: d.monthly_rate * 12.0,
            accepts_extra: d.accepts_extra,
        })
        .collect();
    let first_win = payoff_month
        .iter()
        .flatten()
        .min()
        .copied()
        .unwrap_or(month);
    Ok(PayoffPlan {
        strategy,
        total_months: month,
        total_interest,
        first_win_month: first_win,
        debts: debts_out,
        focus_order: order,
        schedule,
    })
}

pub fn debt_payoff_comparison(input: &DebtPayoffInput) -> Result<DebtPayoffComparison, CalcError> {
    let extra = require_amount(input.extra_payment, "extra_payment")?;
    let debts = resolve(&input.debts)?;

    let open: Vec<usize> = (0..debts.len())
        .filter(|&i| debts[i].accepts_extra)
        .collect();
    let mut by_rate = open.clone();
    by_rate.sort_by(|&a, &b| {
        debts[b]
            .monthly_rate
            .partial_cmp(&debts[a].monthly_rate)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut by_balance = open;
    by_balance.sort_by(|&a, &b| {
        debts[a]
            .balance
            .partial_cmp(&debts[b].balance)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    // Avalanche (highest effective rate first) vs snowball (lowest
    // balance first) on identical debts and extra.
    let budget = Some(extra + debts.iter().map(|d| d.obligation).sum::<f64>());
    let avalanche = simulate(&debts, by_rate, budget, "avalanche")?;
    let snowball = simulate(&debts, by_balance, budget, "snowball")?;
    let minimum_only = simulate(&debts, vec![], None, "minimum").ok();
    Ok(DebtPayoffComparison {
        interest_saved_avalanche: snowball.total_interest - avalanche.total_interest,
        months_saved_avalanche: snowball.total_months as i64 - avalanche.total_months as i64,
        avalanche,
        snowball,
        minimum_only,
    })
}

#[cfg(test)]
mod tests {
    use super::{debt_payoff_comparison, DebtInput, DebtPayoffInput, RateKind};

    fn typical() -> DebtPayoffInput {
        DebtPayoffInput {
            extra_payment: 1_000_000.0,
            debts: vec![
                DebtInput {
                    name: "Paylater".to_string(),
                    balance: 12_000_000.0,
                    annual_rate: 0.36,
                    rate_kind: RateKind::Effective,
                    tenor_months: 0.0,
                    min_payment: 1_000_000.0,
                    accepts_extra: true,
                },
                DebtInput {
                    name: "Motor".to_string(),
                    balance: 20_000_000.0,
                    annual_rate: 0.08,
                    rate_kind: RateKind::Flat,
                    tenor_months: 24.0,
                    min_payment: 0.0,
                    accepts_extra: true,
                },
            ],
        }
    }

    #[test]
    fn rejects_bad_input() {
        let mut input = typical();
        input.debts = vec![];
        assert!(debt_payoff_comparison(&input).is_err());
        let mut input = typical();
        input.debts[0].name = "   ".to_string();
        assert!(debt_payoff_comparison(&input).is_err());
        let mut input = typical();
        input.debts[0].balance = 0.0;
        assert!(debt_payoff_comparison(&input).is_err());
        let mut input = typical();
        input.debts[0].annual_rate = 1.5;
        assert!(debt_payoff_comparison(&input).is_err());
        // Minimum below first month's interest never amortizes.
        let mut input = typical();
        input.debts[0].min_payment = 100_000.0;
        assert!(debt_payoff_comparison(&input).is_err());
        // Flat quote without a tenor cannot solve a rate.
        let mut input = typical();
        input.debts[1].tenor_months = 0.0;
        assert!(debt_payoff_comparison(&input).is_err());
        let mut input = typical();
        input.extra_payment = -1.0;
        assert!(debt_payoff_comparison(&input).is_err());
        // Thirteen debts exceeds the plan cap.
        let mut input = typical();
        input.debts = (0..13)
            .map(|i| DebtInput {
                name: format!("D{i}"),
                balance: 1_000_000.0,
                annual_rate: 0.12,
                rate_kind: RateKind::Effective,
                tenor_months: 0.0,
                min_payment: 500_000.0,
                accepts_extra: true,
            })
            .collect();
        assert!(debt_payoff_comparison(&input).is_err());
    }

    #[test]
    fn avalanche_beats_snowball_on_interest() {
        let out = debt_payoff_comparison(&typical()).unwrap();
        assert_eq!(out.avalanche.strategy, "avalanche");
        assert_eq!(out.snowball.strategy, "snowball");
        // Highest-rate first (paylater 36%) vs lowest-balance first:
        // avalanche pays less interest over fewer-or-equal months.
        assert!(out.interest_saved_avalanche >= 0.0);
        assert!(out.months_saved_avalanche >= 0);
        assert!(
            (out.interest_saved_avalanche
                - (out.snowball.total_interest - out.avalanche.total_interest))
                .abs()
                < 1.0
        );
        for plan in [&out.avalanche, &out.snowball] {
            assert_eq!(plan.debts.len(), 2);
            assert!(*plan.schedule.last().unwrap() < 0.01);
            assert_eq!(plan.schedule.len() as u32, plan.total_months + 1);
            let first = plan.debts.iter().map(|d| d.payoff_month).min().unwrap();
            assert_eq!(plan.first_win_month, first);
            let interest_sum: f64 = plan.debts.iter().map(|d| d.interest_paid).sum();
            assert!((interest_sum - plan.total_interest).abs() < 1.0);
        }
    }

    #[test]
    fn flat_debt_uses_solved_rate_and_fixed_schedule() {
        // Motor alone, no extra: fixed 24-installment schedule.
        let input = DebtPayoffInput {
            extra_payment: 0.0,
            debts: vec![typical().debts.remove(1)],
        };
        let out = debt_payoff_comparison(&input).unwrap();
        assert_eq!(out.avalanche.total_months, 24);
        assert_eq!(out.snowball.total_months, 24);
        assert_eq!(out.interest_saved_avalanche, 0.0);
        assert_eq!(out.months_saved_avalanche, 0);
        // 20M at 8% flat for 24mo: 3.2M interest, no more, no less.
        assert!((out.avalanche.total_interest - 3_200_000.0).abs() < 1.0);
    }

    #[test]
    fn single_effective_debt_matches_amortization() {
        let input = DebtPayoffInput {
            extra_payment: 0.0,
            debts: vec![DebtInput {
                name: "KPR".to_string(),
                balance: 120_000_000.0,
                annual_rate: 0.12,
                rate_kind: RateKind::Effective,
                tenor_months: 0.0,
                min_payment: 2_000_000.0,
                accepts_extra: true,
            }],
        };
        let out = debt_payoff_comparison(&input).unwrap();
        // Closed form: n = -ln(1 - r·B/A) / ln(1+r), r = 1%/mo.
        let r = 0.01_f64;
        let expected = (-(1.0 - r * 120_000_000.0 / 2_000_000.0).ln() / (1.0 + r).ln()).ceil();
        assert_eq!(out.avalanche.total_months, expected as u32);
        assert_eq!(out.snowball.total_months, expected as u32);
    }

    #[test]
    fn extra_payment_shortens_both_plans() {
        let mut input = typical();
        input.extra_payment = 0.0;
        let plain = debt_payoff_comparison(&input).unwrap();
        let boosted = debt_payoff_comparison(&typical()).unwrap();
        assert!(boosted.avalanche.total_months < plain.avalanche.total_months);
        assert!(boosted.avalanche.total_interest < plain.avalanche.total_interest);
    }

    fn debt(name: &str, balance: f64, rate: f64, min: f64) -> DebtInput {
        DebtInput {
            name: name.to_string(),
            balance,
            annual_rate: rate,
            rate_kind: RateKind::Effective,
            tenor_months: 0.0,
            min_payment: min,
            accepts_extra: true,
        }
    }

    /// Halfway through 20M at 8% flat over 24 months: 10M of principal on
    /// the contract's flat schedule, 12 installments of 966,667 left.
    fn running_motor() -> DebtInput {
        DebtInput {
            rate_kind: RateKind::Installment,
            tenor_months: 12.0,
            ..debt("Motor", 10_000_000.0, 0.0, 20_000_000.0 * 1.16 / 24.0)
        }
    }

    #[test]
    fn running_loan_uses_its_real_installment() {
        let mut input = DebtPayoffInput {
            extra_payment: 0.0,
            debts: vec![running_motor()],
        };
        let out = debt_payoff_comparison(&input).unwrap();
        assert_eq!(out.avalanche.total_months, 12);
        assert!((out.avalanche.total_interest - 1_600_000.0).abs() < 1.0);
        assert!(out.avalanche.debts[0].annual_rate > 0.0);
        // Installments that cannot repay the balance are rejected.
        input.debts[0].min_payment = 800_000.0;
        assert!(debt_payoff_comparison(&input).is_err());
    }

    #[test]
    fn closed_debts_get_no_extra() {
        let mut motor = running_motor();
        motor.accepts_extra = false;
        let input = DebtPayoffInput {
            extra_payment: 1_000_000.0,
            debts: vec![motor, debt("Paylater", 5_000_000.0, 0.36, 500_000.0)],
        };
        let out = debt_payoff_comparison(&input).unwrap();
        for plan in [&out.avalanche, &out.snowball] {
            assert_eq!(plan.focus_order, [1]);
            assert_eq!(plan.debts[0].payoff_month, 12);
            assert!((plan.debts[0].interest_paid - 1_600_000.0).abs() < 1.0);
            assert_eq!(plan.debts[1].payoff_month, 4);
        }
    }

    /// Regression: the unused part of a last installment used to be lost for
    /// a month. The whole budget goes out every month until the last.
    #[test]
    fn whole_budget_is_spent_every_month() {
        let out = debt_payoff_comparison(&typical()).unwrap();
        let budget = 1_000_000.0 + 1_000_000.0 + 20_000_000.0 * 1.16 / 24.0;
        for plan in [&out.avalanche, &out.snowball] {
            let paid = 32_000_000.0 + plan.total_interest;
            assert_eq!(plan.total_months, (paid / budget).ceil() as u32);
        }
    }

    #[test]
    fn minimum_only_is_the_do_nothing_baseline() {
        let out = debt_payoff_comparison(&typical()).unwrap();
        let base = out.minimum_only.unwrap();
        assert_eq!(base.total_months, 24); // the motor loan runs its course
        assert!(base.focus_order.is_empty());
        assert!(base.total_interest > out.avalanche.total_interest);
        // A minimum barely above the interest takes over 100 years.
        let slow = DebtPayoffInput {
            extra_payment: 1_000_000.0,
            debts: vec![debt("Kartu", 10_000_000.0, 0.12, 100_000.01)],
        };
        let out = debt_payoff_comparison(&slow).unwrap();
        assert_eq!(out.minimum_only, None);
        assert!(out.avalanche.total_months < 12);
    }

    #[test]
    fn strategies_differ_in_order_and_interest() {
        let input = DebtPayoffInput {
            extra_payment: 1_000_000.0,
            debts: vec![
                debt("Kartu", 8_000_000.0, 0.21, 400_000.0),
                debt("Paylater", 12_000_000.0, 0.36, 1_000_000.0),
            ],
        };
        let out = debt_payoff_comparison(&input).unwrap();
        assert_eq!(out.avalanche.focus_order, [1, 0]);
        assert_eq!(out.snowball.focus_order, [0, 1]);
        assert!(out.interest_saved_avalanche > 0.0);
    }
}
