//! Business logic for market data (Yahoo Finance direct). Pure helpers
//! (`normalize_dividend_yield`, search filtering, chart point extraction)
//! are unit-tested against canned payloads.

use std::sync::Arc;
use std::time::Duration;

use chrono::{Local, NaiveDate};

use super::cache::TtlCache;
use super::snapshot::SnapshotFile;
use super::types::{
    DividendYieldItem, DividendYieldsResponse, HistoryPoint, IdxStockItem, IdxStockListResponse,
    IdxStockSearchResponse, IndexHistoryResponse, PriceHistoryResponse, StockQuoteResponse,
};
use super::yahoo::{YahooClient, YahooError};

/// Errors mirror `backend/main.py`: bad input → 422, Yahoo failure → 502.
#[derive(Debug, Clone, PartialEq)]
pub enum MarketError {
    Validation(String),
    Upstream(String),
}

impl MarketError {
    pub fn status(&self) -> u16 {
        match self {
            Self::Validation(_) => 422,
            Self::Upstream(_) => 502,
        }
    }

    pub fn detail(&self) -> &str {
        match self {
            Self::Validation(message) | Self::Upstream(message) => message,
        }
    }
}

impl std::fmt::Display for MarketError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.detail())
    }
}

impl std::error::Error for MarketError {}

impl From<YahooError> for MarketError {
    fn from(err: YahooError) -> Self {
        Self::Upstream(err.to_string())
    }
}

/// Starter universe, copied from `IDX_KOMPAS100_STARTER` in services.py.
pub const KOMPAS100_STARTER: [(&str, &str); 24] = [
    ("ASII.JK", "Astra International Tbk"),
    ("ADRO.JK", "Alamtri Resources Indonesia Tbk"),
    ("AMMN.JK", "Amman Mineral Internasional Tbk"),
    ("ANTM.JK", "Aneka Tambang Tbk"),
    ("BBCA.JK", "Bank Central Asia Tbk"),
    ("BBNI.JK", "Bank Negara Indonesia (Persero) Tbk"),
    ("BBRI.JK", "Bank Rakyat Indonesia (Persero) Tbk"),
    ("BMRI.JK", "Bank Mandiri (Persero) Tbk"),
    ("BRIS.JK", "Bank Syariah Indonesia Tbk"),
    ("CPIN.JK", "Charoen Pokphand Indonesia Tbk"),
    ("GOTO.JK", "GoTo Gojek Tokopedia Tbk"),
    ("ICBP.JK", "Indofood CBP Sukses Makmur Tbk"),
    ("INDF.JK", "Indofood Sukses Makmur Tbk"),
    ("INKP.JK", "Indah Kiat Pulp & Paper Tbk"),
    ("KLBF.JK", "Kalbe Farma Tbk"),
    ("MDKA.JK", "Merdeka Copper Gold Tbk"),
    ("MEDC.JK", "Medco Energi Internasional Tbk"),
    ("PGAS.JK", "Perusahaan Gas Negara Tbk"),
    ("PTBA.JK", "Bukit Asam Tbk"),
    ("SMGR.JK", "Semen Indonesia (Persero) Tbk"),
    ("TLKM.JK", "Telkom Indonesia (Persero) Tbk"),
    ("TOWR.JK", "Sarana Menara Nusantara Tbk"),
    ("UNTR.JK", "United Tractors Tbk"),
    ("UNVR.JK", "Unilever Indonesia Tbk"),
];

/// Saved daily on top of the starter list, for when Yahoo limits the server:
/// the rest of Kompas100 (August 2026 to January 2027) and the nine stocks
/// that left it. Only the daily job reads this; nothing live fans out over it.
pub const SAVED_EXTRA: [&str; 85] = [
    "AADI.JK", "ACES.JK", "ADMR.JK", "AKRA.JK", "AMRT.JK", "ARCI.JK", "ARTO.JK", "BBTN.JK",
    "BBYB.JK", "BFIN.JK", "BIPI.JK", "BKSL.JK", "BNBR.JK", "BREN.JK", "BRMS.JK", "BRPT.JK",
    "BSDE.JK", "BTPS.JK", "BUKA.JK", "BULL.JK", "BUMI.JK", "BUVA.JK", "CBDK.JK", "CMRY.JK",
    "COIN.JK", "CTRA.JK", "CUAN.JK", "DEWA.JK", "DSNG.JK", "DSSA.JK", "ELSA.JK", "EMAS.JK",
    "EMTK.JK", "ENRG.JK", "ERAA.JK", "ESSA.JK", "EXCL.JK", "FILM.JK", "GGRM.JK", "HEAL.JK",
    "HMSP.JK", "HRTA.JK", "HRUM.JK", "IMPC.JK", "INCO.JK", "INDY.JK", "INET.JK", "INTP.JK",
    "ISAT.JK", "ITMG.JK", "JPFA.JK", "JSMR.JK", "KIJA.JK", "KPIG.JK", "LSIP.JK", "MAPA.JK",
    "MAPI.JK", "MBMA.JK", "MIKA.JK", "MINA.JK", "MTEL.JK", "MYOR.JK", "NCKL.JK", "PANI.JK",
    "PGEO.JK", "PNLF.JK", "PSAB.JK", "PTRO.JK", "PWON.JK", "RAJA.JK", "RATU.JK", "RMKE.JK",
    "SCMA.JK", "SGER.JK", "SIDO.JK", "SMIL.JK", "SMRA.JK", "SSIA.JK", "TAPG.JK", "TCPI.JK",
    "TINS.JK", "TOBA.JK", "TPIA.JK", "WIFI.JK", "WIRG.JK",
];

pub const INDEX_OPTIONS: [(&str, &str); 2] =
    [("^JKSE", "IDX Composite (IHSG)"), ("^JKLQ45", "LQ45")];
pub const INDEX_PERIODS: [&str; 6] = ["1mo", "3mo", "6mo", "1y", "2y", "5y"];

/// Port of `_normalize_dividend_yield`: yfinance reports most symbols as a
/// percentage figure (5.58 = 5.58%) but low yields can arrive below 1.0;
/// values >= 0.2 are percentages, below is already a fraction.
pub fn normalize_dividend_yield(raw: Option<f64>) -> Option<f64> {
    let mut value = raw?;
    if !value.is_finite() {
        return None;
    }
    if value >= 0.2 {
        value /= 100.0;
    }
    if value >= 0.0 {
        Some(value)
    } else {
        None
    }
}

fn raw_number(value: &serde_json::Value) -> Option<f64> {
    match value {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::Object(map) => map.get("raw").and_then(raw_number),
        _ => None,
    }
}

fn raw_str(value: &serde_json::Value) -> Option<&str> {
    match value {
        serde_json::Value::String(s) => Some(s.as_str()),
        serde_json::Value::Object(map) => map.get("raw").and_then(raw_str),
        _ => None,
    }
}

/// Keep the newest points inside a Yahoo-style window. The snapshot always
/// holds 1y of dailies; shorter requests slice its tail.
fn filter_points_by_period(points: &[HistoryPoint], period: &str) -> Vec<HistoryPoint> {
    let days: Option<i64> = match period {
        "1mo" => Some(31),
        "3mo" => Some(93),
        "6mo" => Some(186),
        "1y" => Some(366),
        _ => None,
    };
    match days {
        None => points.to_vec(),
        Some(n) => {
            let cutoff = today() - chrono::Duration::days(n);
            points
                .iter()
                .filter(|p| p.date >= cutoff)
                .cloned()
                .collect()
        }
    }
}

/// Snapshot fallback for a single-symbol quote. Returns None when the file
/// has no usable row for the symbol.
fn snapshot_quote(symbol: &str) -> Option<StockQuoteResponse> {
    let file = SnapshotFile::embedded()?;
    let row = file.quote(symbol)?;
    Some(StockQuoteResponse {
        symbol: row.symbol.clone(),
        name: row.name.clone(),
        price: row.price,
        currency: row.currency.clone(),
        dividend_yield: row.dividend_yield,
        delayed: true,
        // The file may be refreshed on a day without trading; the price is
        // from the last close. Rows without a history carry their own date.
        as_of: file
            .histories
            .get(&row.symbol)
            .and_then(|points| points.last())
            .map_or(row.as_of, |p| p.date.min(row.as_of)),
    })
}

pub fn kompas100() -> IdxStockListResponse {
    IdxStockListResponse {
        index_name: "Kompas 100 (Starter)".to_string(),
        items: KOMPAS100_STARTER
            .iter()
            .map(|(symbol, name)| IdxStockItem {
                symbol: symbol.to_string(),
                name: name.to_string(),
            })
            .collect(),
    }
}

/// Filter a raw `v1/search` payload to IDX listings (`.JK` suffix or `JKT`
/// exchange), deduped, capped at `limit` — mirrors `search_idx_stocks`.
pub fn filter_search_results(payload: &serde_json::Value, limit: usize) -> Vec<IdxStockItem> {
    let quotes = payload
        .get("quotes")
        .and_then(|q| q.as_array())
        .cloned()
        .unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let mut items = Vec::new();
    for quote in quotes {
        let symbol = quote.get("symbol").and_then(|s| s.as_str()).unwrap_or("");
        if symbol.is_empty() || !seen.insert(symbol.to_string()) {
            continue;
        }
        let exchange = quote.get("exchange").and_then(|e| e.as_str()).unwrap_or("");
        if !symbol.ends_with(".JK") && exchange != "JKT" {
            continue;
        }
        let name = quote
            .get("shortname")
            .and_then(|s| s.as_str())
            .or_else(|| quote.get("longname").and_then(|s| s.as_str()))
            .unwrap_or(symbol)
            .to_string();
        items.push(IdxStockItem {
            symbol: symbol.to_string(),
            name,
        });
        if items.len() >= limit.max(1) {
            break;
        }
    }
    items
}

/// Extract sorted daily closes from a `v8/chart` payload. Dates are
/// exchange-local (`gmtoffset`), matching yfinance's tz-aware index dates.
/// Adjusted close wins over raw close: yfinance defaults to
/// `auto_adjust=True`, so its `Close` column is dividend/split-adjusted
/// (shadow-diff caught the raw-vs-adjusted gap on BBCA.JK).
pub fn points_from_chart(payload: &serde_json::Value) -> Result<Vec<HistoryPoint>, MarketError> {
    let result = payload
        .get("chart")
        .and_then(|c| c.get("result"))
        .and_then(|r| r.as_array())
        .and_then(|a| a.first())
        .ok_or_else(|| MarketError::Upstream("No historical data available.".to_string()))?;
    let offset = result
        .get("meta")
        .and_then(|m| m.get("gmtoffset"))
        .and_then(|o| o.as_i64())
        .unwrap_or(0);
    let timestamps: Vec<i64> = result
        .get("timestamp")
        .and_then(|t| t.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_i64()).collect())
        .unwrap_or_default();
    let closes: Vec<Option<f64>> = result
        .get("indicators")
        .and_then(|i| i.get("adjclose"))
        .and_then(|a| a.as_array())
        .and_then(|a| a.first())
        .and_then(|q| q.get("adjclose"))
        .and_then(|c| c.as_array())
        .map(|arr| arr.iter().map(|v| v.as_f64()).collect())
        .unwrap_or_default();
    let raw: Vec<Option<f64>> = result
        .get("indicators")
        .and_then(|i| i.get("quote"))
        .and_then(|q| q.as_array())
        .and_then(|a| a.first())
        .and_then(|q| q.get("close"))
        .and_then(|c| c.as_array())
        .map(|arr| arr.iter().map(|v| v.as_f64()).collect())
        .unwrap_or_default();

    let mut points = Vec::new();
    for (i, ts) in timestamps.iter().enumerate() {
        let close = closes
            .get(i)
            .copied()
            .flatten()
            .or_else(|| raw.get(i).copied().flatten());
        let Some(close) = close else { continue };
        if !close.is_finite() {
            continue;
        }
        let Some(date) = chrono::DateTime::from_timestamp(ts + offset, 0) else {
            continue;
        };
        points.push(HistoryPoint {
            date: date.date_naive(),
            close,
        });
    }
    if points.is_empty() {
        return Err(MarketError::Upstream(
            "No historical data available.".to_string(),
        ));
    }
    points.sort_by_key(|a| a.date);
    Ok(points)
}

fn chart_meta(payload: &serde_json::Value) -> serde_json::Value {
    payload
        .get("chart")
        .and_then(|c| c.get("result"))
        .and_then(|r| r.as_array())
        .and_then(|a| a.first())
        .and_then(|r| r.get("meta"))
        .cloned()
        .unwrap_or(serde_json::Value::Null)
}

fn summary_result(payload: &serde_json::Value) -> serde_json::Value {
    payload
        .get("quoteSummary")
        .and_then(|q| q.get("result"))
        .and_then(|r| r.as_array())
        .and_then(|a| a.first())
        .cloned()
        .unwrap_or(serde_json::Value::Null)
}

pub async fn search_idx_stocks(
    client: &YahooClient,
    query: &str,
    limit: usize,
) -> Result<IdxStockSearchResponse, MarketError> {
    let normalized = query.trim();
    if normalized.is_empty() {
        return Err(MarketError::Validation("Query is required.".to_string()));
    }
    let limit = limit.clamp(1, 50);
    let items = match client.search(normalized, limit * 4).await {
        Ok(payload) => filter_search_results(&payload, limit),
        // Degraded tier: look through the saved stocks. No match there says
        // nothing about the rest of the exchange, so it stays an error.
        Err(error) => {
            let saved = SnapshotFile::embedded()
                .map(|file| search_saved(file, normalized, limit))
                .unwrap_or_default();
            if saved.is_empty() {
                return Err(error.into());
            }
            saved
        }
    };
    Ok(IdxStockSearchResponse {
        query: normalized.to_string(),
        items,
    })
}

/// Saved stocks whose code or name contains `query`, code matches first.
fn search_saved(file: &SnapshotFile, query: &str, limit: usize) -> Vec<IdxStockItem> {
    let query = query.to_lowercase();
    let mut hits: Vec<(bool, &StockQuoteResponse)> = file
        .quotes
        .values()
        .filter_map(|q| {
            let by_code = q.symbol.to_lowercase().starts_with(&query);
            (by_code || q.name.to_lowercase().contains(&query)).then_some((!by_code, q))
        })
        .collect();
    hits.sort_by(|a, b| (a.0, &a.1.symbol).cmp(&(b.0, &b.1.symbol)));
    hits.into_iter()
        .take(limit)
        .map(|(_, q)| IdxStockItem {
            symbol: q.symbol.clone(),
            name: q.name.clone(),
        })
        .collect()
}

/// Trading day of a chart's price, in the exchange's own timezone.
fn price_date(meta: &serde_json::Value) -> Option<NaiveDate> {
    let time = meta.get("regularMarketTime")?.as_i64()?;
    let offset = meta.get("gmtoffset").and_then(|o| o.as_i64()).unwrap_or(0);
    chrono::DateTime::from_timestamp(time + offset, 0).map(|t| t.date_naive())
}

struct Snapshot {
    as_of: Option<NaiveDate>,
    name: String,
    price: Option<f64>,
    currency: String,
    dividend_yield: Option<f64>,
}

async fn snapshot(client: &YahooClient, symbol: &str) -> Result<Snapshot, MarketError> {
    // Cheap leg first (price/currency, anonymous), summary second (name/yield).
    // Concurrent: independent legs, halves wall time under retry budgets.
    let (chart, summary) = tokio::join!(
        client.chart(symbol, "5d"),
        client.quote_summary(symbol, "price,summaryDetail")
    );
    // A rate-limited chart leg must surface its actionable message rather
    // than degrading into the generic "unable to fetch" error below.
    if let Err(YahooError::RateLimited) = &chart {
        return Err(MarketError::Upstream(YahooError::RateLimited.to_string()));
    }

    let meta = chart
        .as_ref()
        .map(chart_meta)
        .unwrap_or(serde_json::Value::Null);
    let mut price = meta.get("regularMarketPrice").and_then(raw_number);
    let mut currency = meta
        .get("currency")
        .and_then(|c| c.as_str())
        .unwrap_or("IDR")
        .to_string();
    let mut name = symbol.to_string();
    let mut dividend_yield = None;

    if let Ok(payload) = &summary {
        let result = summary_result(payload);
        let price_node = result
            .get("price")
            .cloned()
            .unwrap_or(serde_json::Value::Null);
        if let Some(n) = price_node
            .get("shortName")
            .and_then(raw_str)
            .or_else(|| price_node.get("longName").and_then(raw_str))
        {
            name = n.to_string();
        }
        if let Some(c) = price_node.get("currency").and_then(|c| c.as_str()) {
            currency = c.to_string();
        }
        dividend_yield = normalize_dividend_yield(
            result
                .get("summaryDetail")
                .and_then(|s| s.get("dividendYield"))
                .and_then(raw_number),
        );
    }

    if price.is_none() {
        // `history` fallback: last close of a short window (mirrors yfinance
        // `ticker.history(period="1d")` when `fast_info` has no price).
        if let Ok(payload) = &chart {
            if let Ok(points) = points_from_chart(payload) {
                price = points.last().map(|p| p.close);
            }
        }
    }
    // A failed summary degrades name/currency/yield but must not fail the
    // snapshot when the chart leg succeeded — except callers that require a
    // price decide below.
    let _ = summary;
    Ok(Snapshot {
        as_of: price_date(&meta),
        name,
        price,
        currency,
        dividend_yield,
    })
}

pub async fn latest_quote(
    client: &YahooClient,
    cache: &QuoteCache,
    symbol: &str,
) -> Result<StockQuoteResponse, MarketError> {
    let normalized = symbol.trim().to_uppercase();
    if normalized.is_empty() {
        return Err(MarketError::Validation("Symbol is required.".to_string()));
    }
    if let Some(cached) = cache.get(&normalized) {
        return Ok(cached);
    }
    let snap = match snapshot(client, &normalized).await {
        Ok(snap) => snap,
        Err(_) => {
            // Degraded tier first: the snapshot row beats any live error.
            if let Some(quote) = snapshot_quote(&normalized) {
                cache.put(normalized, quote.clone());
                return Ok(quote);
            }
            return Err(MarketError::Upstream(format!(
                "Unable to fetch latest market price for symbol '{normalized}'."
            )));
        }
    };
    let Some(price) = snap.price else {
        // Degraded tier: yesterday's (or older) snapshot row beats an error.
        if let Some(quote) = snapshot_quote(&normalized) {
            cache.put(normalized, quote.clone());
            return Ok(quote);
        }
        return Err(MarketError::Upstream(format!(
            "Unable to fetch latest market price for symbol '{normalized}'."
        )));
    };
    let quote = StockQuoteResponse {
        symbol: normalized.clone(),
        name: snap.name,
        price,
        currency: snap.currency,
        dividend_yield: snap.dividend_yield,
        delayed: false,
        as_of: snap.as_of.unwrap_or_else(today),
    };
    cache.put(normalized, quote.clone());
    Ok(quote)
}

fn check_period(period: &str) -> Result<(), MarketError> {
    if INDEX_PERIODS.contains(&period) {
        Ok(())
    } else {
        Err(MarketError::Validation(format!(
            "Unsupported period '{period}'. Choose from {}.",
            INDEX_PERIODS.join(", ")
        )))
    }
}

pub async fn index_history(
    client: &YahooClient,
    symbol: &str,
    period: &str,
) -> Result<IndexHistoryResponse, MarketError> {
    let normalized = symbol.trim().to_uppercase();
    let name = INDEX_OPTIONS
        .iter()
        .find(|(s, _)| *s == normalized)
        .map(|(_, n)| n.to_string())
        .ok_or_else(|| {
            MarketError::Validation(format!(
                "Unsupported index '{symbol}'. Choose from {}.",
                INDEX_OPTIONS
                    .iter()
                    .map(|(s, _)| *s)
                    .collect::<Vec<_>>()
                    .join(", ")
            ))
        })?;
    check_period(period)?;
    let payload = match client.chart(&normalized, period).await {
        Ok(payload) => payload,
        Err(_) => return snapshot_index_history(&normalized, name, period),
    };
    Ok(IndexHistoryResponse {
        symbol: normalized,
        name,
        period: period.to_string(),
        points: points_from_chart(&payload)?,
        delayed: false,
        as_of: today(),
    })
}

/// Snapshot fallback for `^JKSE` / `^JKLQ45` histories.
fn snapshot_index_history(
    symbol: &str,
    name: String,
    period: &str,
) -> Result<IndexHistoryResponse, MarketError> {
    let file = SnapshotFile::embedded().ok_or_else(|| {
        MarketError::Upstream(format!("Unable to fetch index history for '{symbol}'."))
    })?;
    let points = file.index(symbol).ok_or_else(|| {
        MarketError::Upstream(format!("Unable to fetch index history for '{symbol}'."))
    })?;
    Ok(IndexHistoryResponse {
        symbol: symbol.to_string(),
        name,
        period: period.to_string(),
        points: filter_points_by_period(points, period),
        delayed: true,
        as_of: file.as_of,
    })
}

pub async fn price_history(
    client: &YahooClient,
    symbol: &str,
    period: &str,
) -> Result<PriceHistoryResponse, MarketError> {
    let normalized = symbol.trim().to_uppercase();
    if normalized.is_empty() {
        return Err(MarketError::Validation("Symbol is required.".to_string()));
    }
    check_period(period)?;
    let payload = match client.chart(&normalized, period).await {
        Ok(payload) => payload,
        Err(_) => return snapshot_price_history(&normalized, period),
    };
    let points = points_from_chart(&payload)?;
    // Name/currency/yield enrich the response; a summary outage degrades to
    // defaults rather than failing the history the chart already provided.
    let mut name = normalized.clone();
    let mut currency = "IDR".to_string();
    let mut dividend_yield = None;
    if let Ok(summary) = client
        .quote_summary(&normalized, "price,summaryDetail")
        .await
    {
        let result = summary_result(&summary);
        let price_node = result
            .get("price")
            .cloned()
            .unwrap_or(serde_json::Value::Null);
        if let Some(n) = price_node
            .get("shortName")
            .and_then(raw_str)
            .or_else(|| price_node.get("longName").and_then(raw_str))
        {
            name = n.to_string();
        }
        if let Some(c) = price_node.get("currency").and_then(|c| c.as_str()) {
            currency = c.to_string();
        }
        dividend_yield = normalize_dividend_yield(
            result
                .get("summaryDetail")
                .and_then(|s| s.get("dividendYield"))
                .and_then(raw_number),
        );
    }
    Ok(PriceHistoryResponse {
        symbol: normalized,
        name,
        period: period.to_string(),
        currency,
        dividend_yield,
        points,
        delayed: false,
        as_of: today(),
    })
}

/// Snapshot fallback for per-symbol histories (meta degrades to the
/// snapshot quote row when present).
fn snapshot_price_history(symbol: &str, period: &str) -> Result<PriceHistoryResponse, MarketError> {
    let file = SnapshotFile::embedded().ok_or_else(|| {
        MarketError::Upstream(format!("Unable to fetch price history for '{symbol}'."))
    })?;
    let points = file.history(symbol).ok_or_else(|| {
        MarketError::Upstream(format!("Unable to fetch price history for '{symbol}'."))
    })?;
    let (mut name, mut currency, mut dividend_yield) =
        (symbol.to_string(), "IDR".to_string(), None);
    if let Some(row) = file.quote(symbol) {
        name = row.name.clone();
        currency = row.currency.clone();
        dividend_yield = row.dividend_yield;
    }
    Ok(PriceHistoryResponse {
        symbol: symbol.to_string(),
        name,
        period: period.to_string(),
        currency,
        dividend_yield,
        points: filter_points_by_period(points, period),
        delayed: true,
        as_of: file.as_of,
    })
}

/// Shared yields cache (6h TTL, like `_ttl_cache(ttl_seconds=21600)`).
pub type YieldsCache = Arc<TtlCache<DividendYieldsResponse>>;

pub fn yields_cache() -> YieldsCache {
    Arc::new(TtlCache::new(Duration::from_secs(6 * 3600)))
}

/// Short quote cache (90s): collapses repeat fetches, double-clicks and
/// "sync all" bursts into one Yahoo round-trip per symbol. Prices move
/// intraday, so the TTL stays short on purpose.
pub type QuoteCache = Arc<TtlCache<StockQuoteResponse>>;

pub fn quote_cache() -> QuoteCache {
    Arc::new(TtlCache::new(Duration::from_secs(90)))
}

async fn yield_snapshot(client: &YahooClient, symbol: &str) -> Option<DividendYieldItem> {
    let snap = snapshot(client, symbol).await.ok()?;
    let (Some(price), Some(yield_value)) = (snap.price, snap.dividend_yield) else {
        return None;
    };
    if yield_value <= 0.0 {
        return None;
    }
    Some(DividendYieldItem {
        symbol: symbol.to_string(),
        name: snap.name,
        price,
        currency: snap.currency,
        dividend_yield: yield_value,
    })
}

pub async fn top_dividend_yields(
    client: &YahooClient,
    cache: &YieldsCache,
    limit: usize,
) -> Result<DividendYieldsResponse, MarketError> {
    let limit = limit.clamp(1, 30);
    let key = format!("yields:{limit}");
    if let Some(cached) = cache.get(&key) {
        return Ok(cached);
    }
    let mut set = tokio::task::JoinSet::new();
    for (symbol, _name) in KOMPAS100_STARTER {
        let client = client.clone();
        let symbol = symbol.to_string();
        set.spawn(async move { yield_snapshot(&client, &symbol).await });
    }
    let mut results = Vec::new();
    while let Some(item) = set.join_next().await {
        if let Ok(Some(entry)) = item {
            results.push(entry);
        }
    }
    results.sort_by(|a, b| {
        b.dividend_yield
            .partial_cmp(&a.dividend_yield)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    results.truncate(limit);
    if results.is_empty() {
        // Degraded tier: yesterday's top yields beat an empty table.
        if let Some(fallback) = snapshot_yields(limit) {
            return Ok(fallback);
        }
    }
    let response = DividendYieldsResponse {
        as_of: Local::now().date_naive(),
        items: results,
        delayed: false,
    };
    cache.put(key, response.clone());
    Ok(response)
}

/// Snapshot fallback for the yields board: positive-yield rows only,
/// ranked and truncated exactly like the live path.
fn snapshot_yields(limit: usize) -> Option<DividendYieldsResponse> {
    let file = SnapshotFile::embedded()?;
    let mut items: Vec<DividendYieldItem> = file
        .quotes
        .values()
        // Same stocks as the live board, which does not cover the extra ones.
        .filter(|q| KOMPAS100_STARTER.iter().any(|(s, _)| *s == q.symbol))
        .filter(|q| q.dividend_yield.unwrap_or(0.0) > 0.0)
        .map(|q| DividendYieldItem {
            symbol: q.symbol.clone(),
            name: q.name.clone(),
            price: q.price,
            currency: q.currency.clone(),
            dividend_yield: q.dividend_yield.unwrap_or(0.0),
        })
        .collect();
    if items.is_empty() {
        return None;
    }
    items.sort_by(|a, b| {
        b.dividend_yield
            .partial_cmp(&a.dividend_yield)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    items.truncate(limit);
    Some(DividendYieldsResponse {
        as_of: file.as_of,
        items,
        delayed: true,
    })
}

pub fn today() -> NaiveDate {
    Local::now().date_naive()
}

#[cfg(test)]
mod tests {
    use super::{
        filter_points_by_period, filter_search_results, normalize_dividend_yield,
        points_from_chart, snapshot_price_history, snapshot_quote, snapshot_yields, today,
        INDEX_PERIODS,
    };
    use super::{search_saved, SnapshotFile, KOMPAS100_STARTER, SAVED_EXTRA};

    #[test]
    fn yield_normalization_matches_oracle() {
        // Percentage-style values divide by 100; sub-0.2 stays fractional.
        assert_eq!(normalize_dividend_yield(Some(5.58)), Some(0.0558));
        assert_eq!(normalize_dividend_yield(Some(0.0602)), Some(0.0602));
        assert_eq!(normalize_dividend_yield(Some(0.2)), Some(0.002));
        assert_eq!(normalize_dividend_yield(Some(0.0)), Some(0.0));
        assert_eq!(normalize_dividend_yield(None), None);
        assert_eq!(normalize_dividend_yield(Some(-1.0)), None);
        assert_eq!(normalize_dividend_yield(Some(f64::NAN)), None);
    }

    #[test]
    fn saved_search_matches_code_then_name() {
        let row = |symbol: &str, name: &str| {
            serde_json::json!({"symbol": symbol, "name": name, "price": 1.0, "currency": "IDR",
                "dividend_yield": null, "delayed": false, "as_of": "2026-12-30"})
        };
        let text = serde_json::json!({"version": 1, "as_of": "2026-12-30", "quotes": {
            "BBRI.JK": row("BBRI.JK", "Bank Rakyat Indonesia"),
            "BANK.JK": row("BANK.JK", "Aladin Syariah"),
            "GOTO.JK": row("GOTO.JK", "GoTo Gojek Tokopedia"),
        }})
        .to_string();
        let file = SnapshotFile::parse(&text).unwrap();
        let find = |q: &str, n| -> Vec<String> {
            search_saved(&file, q, n)
                .into_iter()
                .map(|i| i.symbol)
                .collect()
        };
        assert_eq!(find("bank", 5), ["BANK.JK", "BBRI.JK"]);
        assert_eq!(find("bank", 1), ["BANK.JK"]);
        assert_eq!(find("gojek", 5), ["GOTO.JK"]);
        assert!(find("zzzz", 5).is_empty());
    }

    #[test]
    fn saved_extra_has_no_duplicates() {
        let mut all: Vec<&str> = KOMPAS100_STARTER.iter().map(|(s, _)| *s).collect();
        all.extend(SAVED_EXTRA);
        let unique: std::collections::HashSet<_> = all.iter().collect();
        assert_eq!(unique.len(), all.len());
        assert!(all.iter().all(|s| s.ends_with(".JK")));
    }

    #[test]
    fn search_filter_keeps_idx_only() {
        let payload = serde_json::json!({
            "quotes": [
                {"symbol": "BAC", "exchange": "NYQ", "shortname": "Bank of America"},
                {"symbol": "BBCA.JK", "exchange": "JKT", "shortname": "Bank Central Asia Tbk"},
                {"symbol": "BBCA.JK", "exchange": "JKT", "shortname": "dup"},
                {"symbol": "FOO", "exchange": "JKT", "longname": "Foo JKT"},
                {"symbol": "", "exchange": "JKT"},
            ]
        });
        let items = filter_search_results(&payload, 10);
        let symbols: Vec<_> = items.iter().map(|i| i.symbol.as_str()).collect();
        assert_eq!(symbols, vec!["BBCA.JK", "FOO"]);
        assert_eq!(items[0].name, "Bank Central Asia Tbk");
        assert_eq!(items[1].name, "Foo JKT");
    }

    #[test]
    fn chart_points_skip_nulls_and_use_exchange_date() {
        let payload = serde_json::json!({
            "chart": {"result": [{
                "meta": {"gmtoffset": 25200, "currency": "IDR"},
                "timestamp": [1789000000, 1789086400, 1789172800],
                "indicators": {
                    "quote": [{"close": [6300.0, null, 6325.0]}],
                    "adjclose": [{"adjclose": [6300.0, 6310.0, 6325.0]}]
                }
            }]}
        });
        let points = points_from_chart(&payload).unwrap();
        // Null close falls back to adjclose; dates are WIB-local.
        assert_eq!(points.len(), 3);
        assert_eq!(points[1].close, 6310.0);
        assert!(points.windows(2).all(|w| w[0].date <= w[1].date));
        assert!(INDEX_PERIODS.contains(&"1y"));
    }

    #[test]
    fn chart_prefers_adjusted_close() {
        // yfinance auto_adjust=True: adjusted (fractional) wins over raw.
        let payload = serde_json::json!({
            "chart": {"result": [{
                "meta": {"gmtoffset": 25200},
                "timestamp": [1789000000],
                "indicators": {
                    "quote": [{"close": [6300.0]}],
                    "adjclose": [{"adjclose": [6275.67578125]}]
                }
            }]}
        });
        let points = points_from_chart(&payload).unwrap();
        assert_eq!(points.len(), 1);
        assert_eq!(points[0].close, 6275.67578125);
    }

    #[test]
    fn chart_without_data_is_upstream() {
        let payload = serde_json::json!({"chart": {"result": null}});
        assert!(points_from_chart(&payload).is_err());
    }

    #[test]
    fn price_date_uses_the_exchange_timezone() {
        // 2026-12-29 18:30 UTC is already 30 December in Jakarta.
        let meta = serde_json::json!({"regularMarketTime": 1798569000, "gmtoffset": 25200});
        assert_eq!(super::price_date(&meta).unwrap().to_string(), "2026-12-30");
        assert!(super::price_date(&serde_json::json!({})).is_none());
    }

    #[test]
    fn snapshot_fallback_serves_embedded_rows_as_delayed() {
        // Reads the real baked-in snapshot (committed by `make snapshot`).
        let quote = snapshot_quote("BBCA.JK").expect("snapshot has BBCA.JK");
        assert!(quote.delayed);
        assert!(quote.price > 0.0);
        assert!(snapshot_quote("NOPE.JK").is_none());
        // Dated by the last trading day, not by when the file was made.
        let file = super::SnapshotFile::embedded().unwrap();
        assert_eq!(quote.as_of, file.histories["BBCA.JK"].last().unwrap().date);

        let history = snapshot_price_history("BBCA.JK", "1mo").expect("history");
        assert!(history.delayed);
        assert!(!history.points.is_empty());
        // 1y window holds more than the 1mo slice.
        let full = snapshot_price_history("BBCA.JK", "5y").expect("history");
        assert!(full.points.len() >= history.points.len());
        assert!(snapshot_price_history("NOPE.JK", "1mo").is_err());

        let yields = snapshot_yields(10).expect("yields fallback");
        assert!(yields.delayed);
        assert_eq!(yields.items.len(), 10);
        assert!(yields
            .items
            .windows(2)
            .all(|w| w[0].dividend_yield >= w[1].dividend_yield));
    }

    #[test]
    fn period_filter_keeps_tail_only() {
        use crate::market::HistoryPoint;
        let points: Vec<HistoryPoint> = (0..400)
            .map(|i| HistoryPoint {
                date: today() - chrono::Duration::days(i),
                close: 100.0,
            })
            .collect();
        let month = filter_points_by_period(&points, "1mo");
        assert!(!month.is_empty() && month.len() < points.len());
        let all = filter_points_by_period(&points, "5y");
        assert_eq!(all.len(), points.len());
    }
}
