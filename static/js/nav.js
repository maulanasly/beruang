// One calculator list for the header dropdown, mobile menu, footer and the
// not-found page, in the homepage's grouping order (investing, credit,
// comparisons), so every place lists the tools the same way.
export const CALC_LINKS = [
    { to: '/kalkulator/reksa-dana', key: 'mutual-funds', labelKey: 'nav.mutualFunds', descKey: 'home.calcMfDesc' },
    { to: '/kalkulator/saham', key: 'stocks', labelKey: 'nav.stocks', descKey: 'home.calcStocksDesc' },
    { to: '/kalkulator/deposito', key: 'term-deposits', labelKey: 'nav.termDeposits', descKey: 'home.calcTdDesc' },
    { to: '/kalkulator/obligasi', key: 'bonds', labelKey: 'nav.bonds', descKey: 'home.calcBondsDesc' },
    { to: '/kalkulator/bunga-flat', key: 'flat-loan', labelKey: 'nav.flatLoan', descKey: 'home.flatDesc' },
    { to: '/kalkulator/lunas-utang', key: 'debt-payoff', labelKey: 'nav.debtPayoff', descKey: 'home.debtDesc' },
    { to: '/kalkulator/mobil-listrik', key: 'ev', labelKey: 'nav.ev', descKey: 'home.evDesc' },
    { to: '/kalkulator/sewa-vs-beli', key: 'rent-buy', labelKey: 'nav.rentBuy', descKey: 'home.rentBuyDesc' },
    { to: '/kalkulator/dana-pensiun', key: 'retire', labelKey: 'nav.retire', descKey: 'home.retireDesc' },
];
