//! Native calc core: exact port of `logic.py` + the `backend/services.py`
//! adapters, authorized by the parity harness (`tests/calc_parity.rs`
//! replaying `tests/fixtures/*.json` at 1e-9 relative tolerance).
//! `logic.py` stays the frozen oracle — no new math here.

pub mod bankdeposit;
pub mod bonds;
pub mod debt;
pub mod deposits;
pub mod error;
pub mod ev;
pub mod flatloan;
pub mod holdings;
pub mod mutual;
pub mod rentbuy;
pub mod retire;
pub mod stock;
pub mod xirr;

pub use bankdeposit::{bank_deposits, BankDeposit, BankDepositInput, BankDepositResult};
pub use bonds::{bond_comparison, bond_monthly_ytm, BondComparison, BondInput, BondMonthPoint};
pub use debt::{
    debt_payoff_comparison, DebtInput, DebtPayoffComparison, DebtPayoffInput, DebtResult,
    PayoffPlan, RateKind,
};
pub use deposits::{term_deposit_returns, TermDepositEntry};
pub use error::CalcError;
pub use ev::{ev_comparison, EvComparison, EvComparisonInput, EvOutcome};
pub use flatloan::{
    effective_monthly_rate, flat_loan_comparison, FlatLoanComparison, FlatLoanInput,
    FlatLoanMonthPoint,
};
pub use holdings::{holdings_returns, HoldingEntry, HoldingsReturns};
pub use mutual::{mutual_fund_returns, MutualFundEntry};
pub use rentbuy::{rent_buy_comparison, RentBuyComparison, RentBuyInput, RentBuyYearPoint};
pub use retire::{
    retire_comparison, RetireComparison, RetireInput, RetireSensitivityPoint, RetireYearPoint,
};
pub use stock::{stock_returns, StockEntry};
pub use xirr::calculate_xirr;
