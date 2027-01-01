use axum::body::Body;
use axum::http::{Request, StatusCode};
use tower::ServiceExt;

async fn response_body_json(response: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

async fn response_body_bytes(response: axum::response::Response) -> Vec<u8> {
    axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap()
        .to_vec()
}

#[tokio::test]
async fn health_returns_ok() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response_body_json(response).await["status"], "ok");
}

#[tokio::test]
async fn static_serves_index_and_guards_api() {
    let app = beruang_gateway::routes::create_router();

    // Root serves the embedded SPA.
    let response = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers()["content-type"]
        .to_str()
        .unwrap()
        .contains("text/html"));

    // Unknown SPA path falls back to index.html.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/kalkulator/reksa-dana")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    // Unknown /api path must NOT fall back to index.html.
    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v9/nope")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn dev_version_endpoint_is_prod_404() {
    // Without BERUANG_DEV the live-reload poller exposes no surface,
    // and the prod shell carries no dev script tag.
    let app = beruang_gateway::routes::create_router();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/__dev_version")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);

    let response = app
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    let body = response_body_bytes(response).await;
    assert!(!String::from_utf8_lossy(&body).contains("dev-reload.js"));
}

#[tokio::test]
async fn static_index_injects_version_and_caches() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()["cache-control"],
        "no-cache",
        "shell must revalidate so ?v= URLs stay fresh"
    );
    let body = String::from_utf8(response_body_bytes(response).await).unwrap();
    assert!(
        !body.contains("{{APP_VERSION}}"),
        "version placeholder must be injected at serve time"
    );
    assert!(
        body.contains("/js/app.js?v="),
        "asset URLs must carry the cache-busting version"
    );

    // Immutable tier: versioned JS ships a long cache + ETag.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/js/app.js?v=abc123")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response.headers()["cache-control"],
        "public, max-age=31536000, immutable"
    );
    assert!(response.headers()["content-type"]
        .to_str()
        .unwrap()
        .contains("charset=utf-8"));
    let etag = response.headers()["etag"].to_str().unwrap().to_string();

    // Conditional request short-circuits to 304 with no body.
    let response = app
        .oneshot(
            Request::builder()
                .uri("/js/app.js")
                .header("if-none-match", etag)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
    assert!(response_body_bytes(response).await.is_empty());
}

#[tokio::test]
async fn static_responses_carry_security_headers_and_compression() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.headers()["x-content-type-options"], "nosniff");
    assert_eq!(response.headers()["x-frame-options"], "SAMEORIGIN");
    assert!(response.headers()["content-security-policy"]
        .to_str()
        .unwrap()
        .contains("script-src 'self'"));

    // gzip is negotiated when the client offers it.
    let response = app
        .oneshot(
            Request::builder()
                .uri("/js/app.js")
                .header("accept-encoding", "gzip")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["content-encoding"], "gzip");
}

/// Native `*/returns`: oracle vectors served in-process, 422 shape preserved.
#[tokio::test]
async fn native_returns_match_oracle() {
    let app = beruang_gateway::routes::create_router();

    // Mutual funds: oracle xirr for the static-defaults vector.
    let payload = serde_json::json!({"entries": [
        {"date": "2026-05-31", "installment_amount": 1100, "current_value": 6500},
        {"date": "2026-06-30", "installment_amount": 1100, "current_value": 7700},
    ]})
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/mutual-funds/returns")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    let xirr = body["summary"]["xirr"].as_f64().unwrap();
    assert!(
        ((xirr - 2934315985.171605) / 2934315985.171605).abs() < 1e-9,
        "xirr={xirr}"
    );
    assert_eq!(body["ledger"][0]["mom_return"], serde_json::Value::Null);

    // Stocks: summary ROI + null first-row MoM.
    let payload = serde_json::json!({"entries": [
        {"date": "2026-05-31", "installment_amount": 700, "new_share_purchases": 300,
         "dividends": 0, "current_value": 1000},
        {"date": "2026-06-30", "installment_amount": 700, "new_share_purchases": 200,
         "dividends": 10, "current_value": 1950},
    ]})
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/stocks/returns")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert!((body["summary"]["roi"].as_f64().unwrap() - 0.02631578947368421).abs() < 1e-12);

    // Term deposits: maturity fields present (dates depend on today, so
    // assert shape, not values — values are pinned by calc_parity).
    let payload = serde_json::json!({"apy": 0.06, "entries": [
        {"date": "2026-05-31", "installment_amount": 1000, "current_value": 1000,
         "term_months": 12, "maturity_date": "2027-05-31"},
        {"date": "2026-06-30", "installment_amount": 1000, "current_value": 2005,
         "term_months": 12, "maturity_date": "2027-06-30"},
    ]})
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/term-deposits/returns")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert_eq!(body["summary"]["apy"].as_f64().unwrap(), 0.06);
    assert!(body["summary"]["next_maturity_date"].is_string());
    assert!(body["ledger"][0]["days_to_maturity"].is_number());

    // Empty ledger keeps the 422 `{"detail": ...}` shape.
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/mutual-funds/returns")
                .header("content-type", "application/json")
                .body(Body::from(r#"{"entries": []}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("At least one ledger row"));
}

/// Unknown API paths stay JSON 404 (never the SPA fallback, no proxy).
#[tokio::test]
async fn unknown_api_routes_return_json_404() {
    let app = beruang_gateway::routes::create_router();
    for uri in ["/api/v9/nope", "/api/v1/market-data/nope"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{uri}");
        assert_eq!(response_body_json(response).await["detail"], "Not found.");
    }
}

/// Market validation rejects shape without touching the network.
#[tokio::test]
async fn market_validation_rejects_without_network() {
    let app = beruang_gateway::routes::create_router();
    // Missing symbol.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/market-data/quote")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    // Bad period (no Yahoo call: validation runs first).
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/market-data/index/history?symbol=%5EJKSE&period=9y")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    // Out-of-range limit.
    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/v1/market-data/idx/dividend-yields?limit=99")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

async fn response_body_text(response: axum::response::Response) -> String {
    String::from_utf8(response_body_bytes(response).await).unwrap()
}

/// Calculator routes carry Indonesian-first share metadata.
#[tokio::test]
async fn seo_meta_per_route() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/kalkulator/saham")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(
        body.contains("<title>Kalkulator Saham dan Dividen · Beruang</title>"),
        "title"
    );
    assert!(
        body.contains("<link rel=\"canonical\" href=\"http://localhost:8000/kalkulator/saham\">"),
        "canonical"
    );
    assert!(
        body.contains("hreflang=\"en\" href=\"http://localhost:8000/calculators/stocks\""),
        "hreflang"
    );
    assert!(
        body.contains("property=\"og:image\" content=\"http://localhost:8000/og-saham.png\""),
        "og:image"
    );
    assert!(
        body.contains("name=\"twitter:card\" content=\"summary_large_image\""),
        "twitter card"
    );
    assert!(body.contains("application/ld+json"), "json-ld");
    assert!(body.contains("<noscript>"), "noscript");
    for leftover in [
        "{{TITLE}}",
        "{{DESCRIPTION}}",
        "{{CANONICAL}}",
        "{{LANG}}",
        "{{OG_LOCALE}}",
        "{{OG_LOCALE_ALT}}",
        "{{OG_IMAGE}}",
        "{{JSON_LD}}",
        "{{NOSCRIPT}}",
        "{{HREFLANG}}",
        "{{BASE_URL}}",
        "{{APP_VERSION}}",
    ] {
        assert!(!body.contains(leftover), "unreplaced {leftover}");
    }
}

/// English aliases are their own canonical; unknown paths are a noindex 404.
#[tokio::test]
async fn seo_alias_and_fallback() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/calculators/stocks")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(
        body.contains("<link rel=\"canonical\" href=\"http://localhost:8000/calculators/stocks\">")
    );

    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/some-unknown-page")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    // A real 404 (no soft 404), still rendered by the app shell.
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>Halaman tidak ditemukan · Beruang</title>"));
    assert!(body.contains("<meta name=\"robots\" content=\"noindex\">"));
    assert!(
        body.contains("<script type=\"module\""),
        "shell still boots"
    );

    // Known pages never carry noindex.
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/kalkulator/saham")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert!(!response_body_text(response).await.contains("noindex"));

    // Missing assets are a plain 404, never the HTML shell.
    for uri in ["/js/missing.js", "/favicon.ico"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{uri}");
        assert!(
            !response_body_text(response).await.contains("<html"),
            "{uri}"
        );
    }
}

/// Crawl infrastructure is served, never the SPA shell.
#[tokio::test]
async fn robots_and_sitemap_served() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/robots.txt")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response.headers()["content-type"]
        .to_str()
        .unwrap()
        .contains("text/plain"));
    let body = response_body_text(response).await;
    assert!(body.contains("Sitemap: http://localhost:8000/sitemap.xml"));

    let response = app
        .oneshot(
            Request::builder()
                .uri("/sitemap.xml")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<urlset"));
    assert!(
        body.contains("http://localhost:8000/kalkulator/saham"),
        "sitemap lists ID canonical"
    );
    assert!(
        body.contains("http://localhost:8000/portofolio"),
        "sitemap lists portfolio"
    );
    // English pages are self-canonical, so they are listed too.
    assert!(
        body.contains("<loc>http://localhost:8000/calculators/stocks</loc>"),
        "sitemap lists English alias"
    );
}

/// Portfolio dashboard: canonical ID path, /overview alias shares it.
#[tokio::test]
async fn portfolio_canonical_and_alias() {
    let app = beruang_gateway::routes::create_router();
    for uri in ["/portofolio"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        let body = response_body_text(response).await;
        assert!(
            body.contains("<title>Portofolio Saya · Beruang</title>"),
            "{uri}"
        );
        assert!(
            body.contains("<link rel=\"canonical\" href=\"http://localhost:8000/portofolio\">"),
            "{uri}"
        );
    }
}

/// Bank-style deposit interest: simple, per-deposit rate, after tax.
#[tokio::test]
async fn deposit_interest_matches_model() {
    let post = |payload: serde_json::Value| {
        beruang_gateway::routes::create_router().oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/term-deposits/interest")
                .header("content-type", "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
    };
    let response = post(serde_json::json!({
        "as_of": "2026-08-01", "tax_free_limit": 7500000.0,
        "deposits": [
            {"date": "2026-01-31", "amount": 100000000.0, "annual_rate": 0.04, "term_months": 1},
            {"date": "2026-07-15", "amount": 100000000.0, "annual_rate": 0.03, "term_months": 3},
        ],
    }))
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert_eq!(body["deposits"][0]["maturity_date"], "2026-02-28");
    assert_eq!(body["deposits"][0]["status"], "matured");
    let net = 100000000.0 * 0.03 * 92.0 / 365.0 * 0.8;
    assert!((body["deposits"][1]["interest_net"].as_f64().unwrap() - net).abs() < 1e-3);
    assert_eq!(body["summary"]["next_maturity_date"], "2026-10-15");
    assert_eq!(body["summary"]["tax_free"], false);

    let bad = post(serde_json::json!({"deposits": []})).await.unwrap();
    assert_eq!(bad.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(bad).await["detail"].is_string());
}

/// Holdings: two stocks combine, and bad input keeps the 422 shape.
#[tokio::test]
async fn holdings_returns_combine_holdings() {
    let post = |payload: serde_json::Value| {
        beruang_gateway::routes::create_router().oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/holdings/returns")
                .header("content-type", "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
    };
    let response = post(serde_json::json!({"entries": [
        {"name": "BBCA", "date": "2026-01-01", "installment_amount": 1e7, "current_value": 1e7},
        {"name": "TLKM", "date": "2026-01-01", "installment_amount": 5e7, "current_value": 5e7},
        {"name": "BBCA", "date": "2027-01-01", "current_value": 1.1e7},
        {"name": "TLKM", "date": "2027-01-01", "withdrawal": 5.5e7, "current_value": 0.0},
    ]}))
    .await
    .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert!((body["summary"]["xirr"].as_f64().unwrap() - 0.1).abs() < 1e-7);
    assert_eq!(body["summary"]["ending_value"], 1.1e7);
    assert_eq!(body["holdings"].as_array().unwrap().len(), 2);

    let bad = post(serde_json::json!({"entries": []})).await.unwrap();
    assert_eq!(bad.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(bad).await["detail"].is_string());
}

/// EV comparison: typical ID inputs break even; bad input keeps 422 shape.
#[tokio::test]
async fn ev_comparison_matches_model() {
    let app = beruang_gateway::routes::create_router();
    let payload = serde_json::json!({
        "price_ice": 250000000.0, "price_ev": 300000000.0,
        "km_per_month": 1500.0, "fuel_price_per_liter": 10000.0,
        "fuel_km_per_liter": 12.0, "electricity_price_per_kwh": 1444.0,
        "ev_kwh_per_100km": 15.0,
        "service_ice_per_month": 500000.0, "service_ev_per_month": 200000.0,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ev/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert_eq!(body["upfront_delta"].as_f64().unwrap(), 50_000_000.0);
    assert_eq!(body["break_even_months"].as_u64().unwrap(), 41);
    assert!(body["monthly_saving"].as_f64().unwrap() > 0.0);
    assert_eq!(body["outcome"], "ev_pays_back");
    assert_eq!(body["horizon_months"].as_u64().unwrap(), 180);
    assert_eq!(body["cumulative"].as_array().unwrap().len(), 16);
    assert_eq!(body["breakdown_ice"]["total"], body["total_ice"]);
    assert_eq!(body["tax_ice"]["estimated"], true);
    assert!(body["range_km"].is_null());
    assert_eq!(body["net_ev"], body["total_ev"]);

    // Sold after 5 years with estimated resale values.
    let sold = serde_json::json!({
        "price_ice": 250000000.0, "price_ev": 300000000.0,
        "km_per_month": 1500.0, "fuel_price_per_liter": 15950.0,
        "fuel_km_per_liter": 12.0, "electricity_price_per_kwh": 1699.53,
        "ev_kwh_per_100km": 15.0,
        "service_ice_per_month": 250000.0, "service_ev_per_month": 150000.0,
        "own_years": 5, "estimate_resale": true, "resale_ice": null,
        "charging_loss_pct": 12, "public_share_pct": 20, "public_price_per_kwh": 2466.78,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ev/comparison")
                .header("content-type", "application/json")
                .body(Body::from(sold))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert_eq!(body["horizon_months"].as_u64().unwrap(), 60);
    assert_eq!(body["resale_ev"]["estimated"], true);
    assert!((body["resale_ice"]["value"].as_f64().unwrap() - 166_750_000.0).abs() < 1.0);

    // Cheaper-to-buy EV with higher running + tax cost: petrol catches up.
    let taxed = serde_json::json!({
        "price_ice": 250000000.0, "price_ev": 240000000.0,
        "km_per_month": 0.0, "fuel_price_per_liter": 10000.0,
        "fuel_km_per_liter": 12.0, "electricity_price_per_kwh": 1444.0,
        "ev_kwh_per_100km": 15.0,
        "service_ice_per_month": 0.0, "service_ev_per_month": 500000.0,
        "tax_ice_per_year": 0.0, "tax_ev_per_year": 0.0,
        "five_year_fee_ice": 300000.0, "five_year_fee_ev": 300000.0,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ev/comparison")
                .header("content-type", "application/json")
                .body(Body::from(taxed))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert_eq!(body["outcome"], "ice_catches_up");
    assert_eq!(body["break_even_months"].as_u64().unwrap(), 21);

    let bad = r#"{"price_ice": 1, "price_ev": 2, "km_per_month": 1,
        "fuel_price_per_liter": 1, "fuel_km_per_liter": 0,
        "electricity_price_per_kwh": 1, "ev_kwh_per_100km": 1,
        "service_ice_per_month": 0, "service_ev_per_month": 0}"#;
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/ev/comparison")
                .header("content-type", "application/json")
                .body(Body::from(bad))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("fuel_km_per_liter"));
}

/// EV page shares the Indonesian canonical like the other calculators.
#[tokio::test]
async fn ev_page_meta() {
    let app = beruang_gateway::routes::create_router();
    for uri in ["/kalkulator/mobil-listrik"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        let body = response_body_text(response).await;
        assert!(
            body.contains("<title>Kalkulator Mobil Listrik vs Bensin · Beruang</title>"),
            "{uri}"
        );
        assert!(
            body.contains(
                "<link rel=\"canonical\" href=\"http://localhost:8000/kalkulator/mobil-listrik\">"
            ),
            "{uri}"
        );
    }
}

/// English aliases serve English copy under their own canonical.
#[tokio::test]
async fn english_alias_serves_english_meta() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/calculators/stocks")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>Stock and Dividend Calculator · Beruang</title>"));
    assert!(
        body.contains("<link rel=\"canonical\" href=\"http://localhost:8000/calculators/stocks\">")
    );
}

/// English EV alias serves English copy under its own canonical.
#[tokio::test]
async fn ev_english_alias_meta() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/calculators/ev")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>EV vs Petrol Cost Calculator · Beruang</title>"));
    assert!(body.contains("<link rel=\"canonical\" href=\"http://localhost:8000/calculators/ev\">"));
}

/// Rent-vs-buy comparison: typical ID inputs cost less cash renting;
/// bad input keeps 422 shape; schedule anchors the crossover chart.
#[tokio::test]
async fn rent_buy_comparison_matches_model() {
    let app = beruang_gateway::routes::create_router();
    let payload = serde_json::json!({
        "house_price": 800000000.0, "down_payment": 160000000.0,
        "mortgage_rate_annual": 0.07, "tenor_years": 20.0,
        "rent_per_month": 3000000.0, "other_buy_costs_per_month": 500000.0,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/rent-vs-buy/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert_eq!(body["upfront_buy"].as_f64().unwrap(), 160_000_000.0);
    assert!(body["break_even_months"].is_null());
    assert!(body["monthly_buy"].as_f64().unwrap() > body["monthly_rent"].as_f64().unwrap());
    let schedule = body["schedule"].as_array().unwrap();
    assert_eq!(schedule.len(), 21);
    assert_eq!(schedule[0]["cum_buy"].as_f64().unwrap(), 160_000_000.0);
    assert_eq!(schedule[0]["cum_rent"].as_f64().unwrap(), 0.0);
    assert_eq!(
        schedule[20]["cum_rent"].as_f64().unwrap(),
        body["total_rent"].as_f64().unwrap()
    );

    let bad = r#"{"house_price": 800000000, "down_payment": 900000000,
        "mortgage_rate_annual": 0.07, "tenor_years": 20,
        "rent_per_month": 3000000, "other_buy_costs_per_month": 500000}"#;
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/rent-vs-buy/comparison")
                .header("content-type", "application/json")
                .body(Body::from(bad))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("down_payment"));
}

/// Rent-vs-buy net-worth layer: old 6-field payloads gain documented
/// defaults (4/3/8/5%), explicit wealth inputs are honored, and bad new
/// input keeps the 422 shape.
#[tokio::test]
async fn rent_buy_net_worth_layer() {
    let app = beruang_gateway::routes::create_router();
    let payload = serde_json::json!({
        "house_price": 800000000.0, "down_payment": 160000000.0,
        "mortgage_rate_annual": 0.07, "tenor_years": 20.0,
        "rent_per_month": 3000000.0, "other_buy_costs_per_month": 500000.0,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/rent-vs-buy/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    // Typical defaults: honest close race, renter ahead at 4% vs 8%.
    assert!(body["net_worth_break_even_year"].is_null());
    assert!(body["total_interest_paid"].as_f64().unwrap() > 0.0);
    assert!(
        body["end_renter_net_worth"].as_f64().unwrap()
            > body["end_buyer_net_worth"].as_f64().unwrap()
    );
    assert_eq!(body["sensitivity"].as_array().unwrap().len(), 6);
    assert!(body["net_advantage_today"].is_null());
    let schedule = body["schedule"].as_array().unwrap();
    assert_eq!(schedule[0]["home_value"].as_f64().unwrap(), 800_000_000.0);
    assert_eq!(schedule[0]["loan_balance"].as_f64().unwrap(), 640_000_000.0);
    assert_eq!(schedule[0]["equity"].as_f64().unwrap(), 160_000_000.0);

    // Explicit 6% appreciation flips the verdict early.
    let payload = serde_json::json!({
        "house_price": 800000000.0, "down_payment": 160000000.0,
        "mortgage_rate_annual": 0.07, "tenor_years": 20.0,
        "rent_per_month": 3000000.0, "other_buy_costs_per_month": 500000.0,
        "home_appreciation_annual": 0.06, "rent_growth_annual": 0.03,
        "other_growth_annual": 0.03, "invest_return_annual": 0.08,
        "closing_costs": 0.0, "selling_cost_rate": 0.05,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/rent-vs-buy/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert!(body["net_worth_break_even_year"].as_u64().unwrap() <= 20);
    assert!(body["net_advantage_buy_minus_rent"].as_f64().unwrap() > 0.0);

    let bad = r#"{"house_price": 800000000, "down_payment": 160000000,
        "mortgage_rate_annual": 0.07, "tenor_years": 20,
        "rent_per_month": 3000000, "other_buy_costs_per_month": 500000,
        "home_appreciation_annual": 1.5}"#;
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/rent-vs-buy/comparison")
                .header("content-type", "application/json")
                .body(Body::from(bad))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("home_appreciation_annual"));
}
/// Rent-vs-buy signals: ratios, implied thresholds, wait comparison, and
/// affordability ride the same route with the same 422 shape.
#[tokio::test]
async fn rent_buy_signals() {
    let app = beruang_gateway::routes::create_router();
    let base = serde_json::json!({
        "house_price": 800000000.0, "down_payment": 160000000.0,
        "mortgage_rate_annual": 0.07, "tenor_years": 20.0,
        "rent_per_month": 3000000.0, "other_buy_costs_per_month": 500000.0,
    });
    let payload = base.to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/rent-vs-buy/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert!((body["price_to_rent"].as_f64().unwrap() - 22.2222).abs() < 0.01);
    assert!(body["payment_to_rent"].as_f64().unwrap() > 1.0);
    let req = body["required_appreciation"].as_f64().unwrap();
    assert!((0.04..0.05).contains(&req), "{req}");
    assert!(body["max_invest_return"].as_f64().unwrap() < 0.08);
    assert!(body["wait_advantage_vs_buy_now"].is_null());
    assert!(body["installment_share"].is_null());

    // Waiting 5 years and earning 20M/month: advantage is a number, share
    // sits in the comfortable band.
    let mut full = base.as_object().unwrap().clone();
    full.insert("wait_years".to_string(), serde_json::json!(5.0));
    full.insert(
        "gross_monthly_income".to_string(),
        serde_json::json!(20000000.0),
    );
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/rent-vs-buy/comparison")
                .header("content-type", "application/json")
                .body(Body::from(serde_json::Value::Object(full).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert!(body["wait_advantage_vs_buy_now"].as_f64().is_some());
    assert!(body["installment_share"].as_f64().unwrap() < 0.30);

    // Waiting past the tenor is rejected like any other bad input.
    let mut bad = base.as_object().unwrap().clone();
    bad.insert("wait_years".to_string(), serde_json::json!(99.0));
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/rent-vs-buy/comparison")
                .header("content-type", "application/json")
                .body(Body::from(serde_json::Value::Object(bad).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("wait_years"));
}
/// Rent-vs-buy page shares the Indonesian canonical like the calculators.
#[tokio::test]
async fn rent_buy_page_meta() {
    let app = beruang_gateway::routes::create_router();
    for uri in ["/kalkulator/sewa-vs-beli"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        let body = response_body_text(response).await;
        assert!(
            body.contains("<title>Kalkulator Sewa vs Beli Rumah · Beruang</title>"),
            "{uri}"
        );
        assert!(
            body.contains(
                "<link rel=\"canonical\" href=\"http://localhost:8000/kalkulator/sewa-vs-beli\">"
            ),
            "{uri}"
        );
    }
}

/// English rent-vs-buy alias serves English copy under its own canonical.
#[tokio::test]
async fn rent_buy_english_alias_meta() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/calculators/rent-vs-buy")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>Rent vs Buy House Calculator · Beruang</title>"));
    assert!(body.contains(
        "<link rel=\"canonical\" href=\"http://localhost:8000/calculators/rent-vs-buy\">"
    ));
}

/// Flat-loan true cost: the dealer quote reveals ~2x the effective rate;
/// bad input keeps 422 shape; schedule amortizes the burn-down chart.
#[tokio::test]
async fn flat_loan_comparison_matches_model() {
    let app = beruang_gateway::routes::create_router();
    let payload = serde_json::json!({
        "price": 150000000.0, "down_payment": 30000000.0,
        "flat_rate_annual": 0.05, "tenor_months": 35.0,
        "upfront_fees": 1500000.0,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/flat-loan/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert_eq!(body["principal"].as_f64().unwrap(), 120_000_000.0);
    // 5% flat on a 35-month quote hides a ~9% effective rate.
    let nominal = body["effective_annual_nominal"].as_f64().unwrap();
    assert!((0.08..0.11).contains(&nominal), "{nominal}");
    assert!(body["effective_annual_rate"].as_f64().unwrap() > nominal);
    assert!(body["true_cost_multiple"].as_f64().unwrap() > 1.1);
    let schedule = body["schedule"].as_array().unwrap();
    assert_eq!(schedule.len(), 35);
    assert!(schedule[34]["balance"].as_f64().unwrap().abs() < 1.0);
    assert_eq!(
        schedule[34]["cum_interest"].as_f64().unwrap().round(),
        body["total_interest"].as_f64().unwrap().round()
    );

    let bad = r#"{"price": 150000000, "down_payment": 200000000,
        "flat_rate_annual": 0.05, "tenor_months": 35}"#;
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/flat-loan/comparison")
                .header("content-type", "application/json")
                .body(Body::from(bad))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("down_payment"));
}

/// Flat-loan page shares the Indonesian canonical like the calculators.
#[tokio::test]
async fn flat_loan_page_meta() {
    let app = beruang_gateway::routes::create_router();
    for uri in ["/kalkulator/bunga-flat"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        let body = response_body_text(response).await;
        assert!(
            body.contains("<title>Kalkulator Bunga Flat vs Efektif · Beruang</title>"),
            "{uri}"
        );
        assert!(
            body.contains(
                "<link rel=\"canonical\" href=\"http://localhost:8000/kalkulator/bunga-flat\">"
            ),
            "{uri}"
        );
    }
}

/// English flat-loan alias serves English copy under its own canonical.
#[tokio::test]
async fn flat_loan_english_alias_meta() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/calculators/flat-rate-loan")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>Flat-Rate vs Effective Loan Calculator · Beruang</title>"));
    assert!(body.contains(
        "<link rel=\"canonical\" href=\"http://localhost:8000/calculators/flat-rate-loan\">"
    ));
}

/// Bonds: ORI-style retail series at par pays 51.750/mo net; bad input
/// keeps 422 shape; the schedule cumulates to the totals.
#[tokio::test]
async fn bonds_comparison_matches_model() {
    let app = beruang_gateway::routes::create_router();
    let payload = serde_json::json!({
        "nominal": 10000000.0, "coupon_annual": 0.069,
        "tenor_months": 36.0, "price_pct": 100.0, "tax_rate": 0.10,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/bonds/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert_eq!(body["purchase_cost"].as_f64().unwrap(), 10_000_000.0);
    // 10M x 6.9% / 12 x 0.9 net, to the rupiah.
    assert_eq!(body["monthly_coupon_net"].as_f64().unwrap(), 51_750.0);
    assert!((body["ytm_net_nominal"].as_f64().unwrap() - 0.0621).abs() < 1e-9);
    assert_eq!(body["discount_tax"].as_f64().unwrap(), 0.0);
    // Net YTM lands just above the 6.21% nominal (compounding).
    let ytm = body["ytm_net_annual"].as_f64().unwrap();
    assert!((0.06..0.07).contains(&ytm), "{ytm}");
    assert!(body["ytm_gross_annual"].as_f64().unwrap() > ytm);
    assert_eq!(body["capital_gain"].as_f64().unwrap(), 0.0);
    let schedule = body["schedule"].as_array().unwrap();
    assert_eq!(schedule.len(), 36);
    assert_eq!(
        schedule[35]["cum_net"].as_f64().unwrap().round(),
        body["total_coupon_net"].as_f64().unwrap().round()
    );

    let bad = r#"{"nominal": 0, "coupon_annual": 0.069, "tenor_months": 36}"#;
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/bonds/comparison")
                .header("content-type", "application/json")
                .body(Body::from(bad))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("nominal"));
}

/// Bonds page shares the Indonesian canonical like the calculators.
#[tokio::test]
async fn bonds_page_meta() {
    let app = beruang_gateway::routes::create_router();
    for uri in ["/kalkulator/obligasi"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        let body = response_body_text(response).await;
        assert!(
            body.contains("<title>Kalkulator Obligasi Ritel (SBN) · Beruang</title>"),
            "{uri}"
        );
        assert!(
            body.contains(
                "<link rel=\"canonical\" href=\"http://localhost:8000/kalkulator/obligasi\">"
            ),
            "{uri}"
        );
    }
}

/// English bonds alias serves English copy under its own canonical.
#[tokio::test]
async fn bonds_english_alias_meta() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/calculators/government-bonds")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>Retail Government Bond Calculator · Beruang</title>"));
    assert!(body.contains(
        "<link rel=\"canonical\" href=\"http://localhost:8000/calculators/government-bonds\">"
    ));
}

/// Debt payoff: avalanche beats snowball on the sample debts; bad input
/// keeps 422 shape; both schedules amortize to zero.
#[tokio::test]
async fn debt_payoff_comparison_matches_model() {
    let app = beruang_gateway::routes::create_router();
    let payload = serde_json::json!({
        "extra_payment": 1000000.0,
        "debts": [
            {"name": "Paylater", "balance": 12000000.0, "annual_rate": 0.36,
             "rate_kind": "effective", "tenor_months": 0.0, "min_payment": 1000000.0},
            {"name": "Motor", "balance": 20000000.0, "annual_rate": 0.08,
             "rate_kind": "flat", "tenor_months": 24.0, "min_payment": 0.0},
            {"name": "Mobil", "balance": 50000000.0, "rate_kind": "installment",
             "tenor_months": 30, "min_payment": 2000000.0, "accepts_extra": false},
        ],
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/debt-payoff/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert!(body["interest_saved_avalanche"].as_f64().unwrap() >= 0.0);
    assert_eq!(body["minimum_only"]["total_months"], 30);
    for plan in ["avalanche", "snowball"] {
        assert_eq!(body[plan]["debts"].as_array().unwrap().len(), 3);
        assert_eq!(body[plan]["focus_order"], serde_json::json!([0, 1]));
        assert_eq!(body[plan]["debts"][2]["payoff_month"], 30);
        let sched = body[plan]["schedule"].as_array().unwrap();
        assert!(sched.last().unwrap().as_f64().unwrap().abs() < 0.01);
    }

    let bad = r#"{"extra_payment": 0, "debts": [
        {"name": "Paylater", "balance": 12000000, "annual_rate": 0.36,
         "rate_kind": "effective", "tenor_months": 0, "min_payment": 100000}]}"#;
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/debt-payoff/comparison")
                .header("content-type", "application/json")
                .body(Body::from(bad))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("min_payment"));
}

/// Debt-payoff page shares the Indonesian canonical like the calculators.
#[tokio::test]
async fn debt_payoff_page_meta() {
    let app = beruang_gateway::routes::create_router();
    for uri in ["/kalkulator/lunas-utang"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        let body = response_body_text(response).await;
        assert!(
            body.contains(
                "<title>Perencana Pelunasan Utang: Avalanche vs Snowball · Beruang</title>"
            ),
            "{uri}"
        );
        assert!(
            body.contains(
                "<link rel=\"canonical\" href=\"http://localhost:8000/kalkulator/lunas-utang\">"
            ),
            "{uri}"
        );
    }
}

/// English debt-payoff alias serves English copy under its own canonical.
#[tokio::test]
async fn debt_payoff_english_alias_meta() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/calculators/debt-payoff")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>Debt Payoff Planner: Avalanche vs Snowball · Beruang</title>"));
    assert!(body.contains(
        "<link rel=\"canonical\" href=\"http://localhost:8000/calculators/debt-payoff\">"
    ));
}

/// Retirement plan: the typical case needs ~Rp11M/mo for a ~Rp6.6B fund;
/// bad input keeps 422 shape; schedule tracks to the target.
#[tokio::test]
async fn retirement_comparison_matches_model() {
    let app = beruang_gateway::routes::create_router();
    let payload = serde_json::json!({
        "years_to_retire": 20.0, "monthly_need_today": 10000000.0,
        "inflation_annual": 0.04, "invest_return_annual": 0.08,
        "current_savings": 100000000.0, "withdrawal_rate": 0.04,
        "current_monthly_invest": 2000000.0,
    })
    .to_string();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/retirement/comparison")
                .header("content-type", "application/json")
                .body(Body::from(payload))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_json(response).await;
    assert!(body["target_fund"].as_f64().unwrap() > 6_000_000_000.0);
    assert!(body["required_monthly"].as_f64().unwrap() > 10_000_000.0);
    assert!(body["funded_ratio"].as_f64().unwrap() < 1.0);
    assert_eq!(body["on_track"], false);
    assert!(body["additional_monthly"].as_f64().unwrap() > 8_000_000.0);
    assert!(body["required_lasts_months"].is_null());
    assert!(body["current_lasts_months"].as_u64().unwrap() < 120);
    assert_eq!(body["sensitivity"].as_array().unwrap().len(), 5);
    let schedule = body["schedule"].as_array().unwrap();
    assert_eq!(schedule.len(), 21);
    assert_eq!(schedule[0]["fund_value"].as_f64().unwrap(), 100_000_000.0);

    let bad = r#"{"years_to_retire": 20, "monthly_need_today": 10000000,
        "inflation_annual": 0.04, "invest_return_annual": 0.08,
        "current_savings": 100000000, "withdrawal_rate": 0.0}"#;
    let response = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/v1/retirement/comparison")
                .header("content-type", "application/json")
                .body(Body::from(bad))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert!(response_body_json(response).await["detail"]
        .as_str()
        .unwrap()
        .contains("withdrawal_rate"));
}

/// Retirement page shares the Indonesian canonical like the calculators.
#[tokio::test]
async fn retirement_page_meta() {
    let app = beruang_gateway::routes::create_router();
    for uri in ["/kalkulator/dana-pensiun"] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{uri}");
        let body = response_body_text(response).await;
        assert!(
            body.contains("<title>Kalkulator Target Dana Pensiun · Beruang</title>"),
            "{uri}"
        );
        assert!(
            body.contains(
                "<link rel=\"canonical\" href=\"http://localhost:8000/kalkulator/dana-pensiun\">"
            ),
            "{uri}"
        );
    }
}

/// English retirement alias serves English copy under its own canonical.
#[tokio::test]
async fn retirement_english_alias_meta() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/calculators/retirement")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>Retirement Target Calculator · Beruang</title>"));
    assert!(body.contains(
        "<link rel=\"canonical\" href=\"http://localhost:8000/calculators/retirement\">"
    ));
}

/// Legacy short URLs 301 to their Indonesian-first canonicals, keeping
/// query strings (share links) across the redirect.
#[tokio::test]
async fn legacy_short_urls_redirect_to_canonical() {
    let app = beruang_gateway::routes::create_router();
    for (short, canonical) in [
        ("/flat-loan", "/kalkulator/bunga-flat"),
        ("/bonds", "/kalkulator/obligasi"),
        ("/debt-payoff", "/kalkulator/lunas-utang"),
        ("/retirement", "/kalkulator/dana-pensiun"),
        ("/rent-vs-buy", "/kalkulator/sewa-vs-beli"),
        ("/ev", "/kalkulator/mobil-listrik"),
        ("/overview", "/portofolio"),
    ] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(short).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::MOVED_PERMANENTLY, "{short}");
        assert_eq!(
            response.headers()["location"].to_str().unwrap(),
            canonical,
            "{short}"
        );
    }
    let response = app
        .oneshot(
            Request::builder()
                .uri("/flat-loan?s=abc123")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::MOVED_PERMANENTLY);
    assert_eq!(
        response.headers()["location"].to_str().unwrap(),
        "/kalkulator/bunga-flat?s=abc123"
    );
}

/// Trailing slashes serve the same route meta as the clean path.
#[tokio::test]
async fn trailing_slash_serves_route_meta() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .oneshot(
            Request::builder()
                .uri("/kalkulator/saham/")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<title>Kalkulator Saham dan Dividen · Beruang</title>"));
    assert!(
        body.contains("<link rel=\"canonical\" href=\"http://localhost:8000/kalkulator/saham\">")
    );
}

/// English aliases label the document locale as English.
#[tokio::test]
async fn english_alias_labels_english_locale() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/calculators/flat-rate-loan")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<html lang=\"en\">"), "lang");
    assert!(
        body.contains("property=\"og:locale\" content=\"en_US\""),
        "og:locale"
    );

    let response = app
        .oneshot(
            Request::builder()
                .uri("/kalkulator/bunga-flat")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let body = response_body_text(response).await;
    assert!(body.contains("<html lang=\"id\">"), "lang id");
    assert!(
        body.contains("property=\"og:locale\" content=\"id_ID\""),
        "og:locale id"
    );
}

/// Share-link snapshots stay out of the crawl budget; the sitemap lists
/// canonicals only.
#[tokio::test]
async fn robots_and_sitemap_consolidate_crawl() {
    let app = beruang_gateway::routes::create_router();
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/robots.txt")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(response_body_text(response)
        .await
        .contains("Disallow: /*?s="));

    let response = app
        .oneshot(
            Request::builder()
                .uri("/sitemap.xml")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("<loc>http://localhost:8000/kalkulator/dana-pensiun</loc>"));
    for short in [
        "<loc>http://localhost:8000/flat-loan</loc>",
        "<loc>http://localhost:8000/debt-payoff</loc>",
        "<loc>http://localhost:8000/retirement</loc>",
        "<loc>http://localhost:8000/rent-vs-buy</loc>",
    ] {
        assert!(!body.contains(short), "short listed: {short}");
    }
}

/// Every calculator serves its own share image; root and the 404 page
/// keep the generic fallback.
#[tokio::test]
async fn per_route_og_images() {
    let app = beruang_gateway::routes::create_router();
    for (uri, image) in [
        ("/kalkulator/saham", "og-saham.png"),
        ("/kalkulator/reksa-dana", "og-reksadana.png"),
        ("/kalkulator/deposito", "og-deposito.png"),
        ("/kalkulator/mobil-listrik", "og-mobil-listrik.png"),
        ("/kalkulator/sewa-vs-beli", "og-sewa-vs-beli.png"),
        ("/kalkulator/bunga-flat", "og-bunga-flat.png"),
        ("/kalkulator/lunas-utang", "og-lunas-utang.png"),
        ("/kalkulator/dana-pensiun", "og-dana-pensiun.png"),
        ("/kalkulator/obligasi", "og-obligasi.png"),
        ("/calculators/debt-payoff", "og-lunas-utang.png"),
        ("/", "og-image.png"),
        ("/some-unknown-page", "og-image.png"),
    ] {
        let response = app
            .clone()
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let expected = if uri == "/some-unknown-page" {
            StatusCode::NOT_FOUND
        } else {
            StatusCode::OK
        };
        assert_eq!(response.status(), expected, "{uri}");
        let body = response_body_text(response).await;
        assert!(
            body.contains(&format!(
                "property=\"og:image\" content=\"http://localhost:8000/{image}\""
            )),
            "{uri} -> {image}"
        );
        // The advertised image itself resolves with immutable caching.
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/{image}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{image}");
        assert!(
            response.headers()["cache-control"]
                .to_str()
                .unwrap()
                .contains("immutable"),
            "{image}"
        );
    }
}

static METRICS_INIT: std::sync::Once = std::sync::Once::new();

/// tonggeret's engine is process-global (`OnceLock`); init once for the
/// metrics tests, ignore the already-initialized case.
fn ensure_metrics() {
    METRICS_INIT.call_once(|| {
        let _ = tonggeret::init(tonggeret::Config::default_light());
    });
}

#[tokio::test]
async fn metrics_endpoint_exposes_request_series() {
    ensure_metrics();
    let app = beruang_gateway::routes::create_router();
    // Exercise one route first so the request series exist.
    let probe = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(probe.status(), StatusCode::OK);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/metrics")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        response.headers()["content-type"]
            .to_str()
            .unwrap()
            .contains("text/plain"),
        "scrape must use the Prometheus exposition content type"
    );
    let body = response_body_text(response).await;
    assert!(body.contains("http_requests_total"));
    assert!(body.contains("http_request_duration_ms"));
}

#[tokio::test]
async fn calc_error_increments_calc_counter() {
    ensure_metrics();
    let app = beruang_gateway::routes::create_router();
    // Malformed body → 422 through the calc error path.
    let bad = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/ev/comparison")
                .method("POST")
                .body(Body::from("not json"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad.status(), StatusCode::UNPROCESSABLE_ENTITY);

    let response = app
        .oneshot(
            Request::builder()
                .uri("/metrics")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    assert!(body.contains("beruang_calc_total"));
}

/// Read one `metric{region="XX"} value` sample from Prometheus exposition.
/// `None` when the series is absent (e.g. filtered paths never create it).
fn exposition_region_sample(body: &str, metric: &str, region: &str) -> Option<f64> {
    let needle = format!("region=\"{region}\"");
    body.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let head = parts.next()?;
        let value = parts.next()?;
        if !head.starts_with(metric) || !head.contains(needle.as_str()) {
            return None;
        }
        value.parse::<f64>().ok()
    })
}

async fn scrape_metrics(app: &axum::Router, region: &str) -> (String, Option<f64>, Option<f64>) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/metrics")
                .header("CF-IPCountry", region)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body = response_body_text(response).await;
    let total = exposition_region_sample(&body, "visitors_total", region);
    let uniques = exposition_region_sample(&body, "unique_visitors_estimate", region);
    (body, total, uniques)
}

/// Visitor counter: page + API visits count (even error outcomes — the
/// observation happens before the handler runs), while infra endpoints
/// (`/health`, `/metrics`, `/__dev_version`) never create a series.
///
/// Each test uses a dedicated synthetic region (`XV`, …) so parallel
/// tests sharing the process-global tracker cannot shift its baseline.
#[tokio::test]
async fn visitor_counter_counts_visits_but_skips_infra() {
    ensure_metrics();
    const REGION: &str = "XV";
    let app = beruang_gateway::routes::create_router();

    // Baseline: no other test uses this region, so the series starts absent.
    let (_, before, _) = scrape_metrics(&app, REGION).await;
    assert_eq!(before, None);

    // 1. SPA page view counts.
    let page = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/")
                .header("CF-IPCountry", REGION)
                .header("X-Forwarded-For", "203.0.113.7")
                .header("User-Agent", "visitor-test/1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(page.status(), StatusCode::OK);

    // 2. API visit counts even on the 422 error path (no network involved).
    let api = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/ev/comparison")
                .method("POST")
                .header("CF-IPCountry", REGION)
                .header("X-Forwarded-For", "203.0.113.8")
                .header("User-Agent", "visitor-test/1")
                .body(Body::from("not json"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(api.status(), StatusCode::UNPROCESSABLE_ENTITY);

    // 3. Infra probes must not count, even when carrying the same region.
    for uri in ["/health", "/metrics", "/__dev_version"] {
        let probe = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(uri)
                    .header("CF-IPCountry", REGION)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            probe.status() == StatusCode::OK || probe.status() == StatusCode::NOT_FOUND,
            "{uri} unexpected status {}",
            probe.status()
        );
    }

    let (body, after, _) = scrape_metrics(&app, REGION).await;
    assert!(
        body.contains("visitors_total"),
        "visitor series must be exposed"
    );
    assert_eq!(after, Some(2.0), "exactly the page + API visits");
}

/// Unique-visitor gauge: distinct `X-Forwarded-For` identities fold into the
/// per-region HyperLogLog sketch; duplicates don't move the estimate. The
/// gauge only refreshes on snapshot (background 15 s task in prod, manual
/// here since `ensure_metrics` bypasses `metrics::init` and its task).
#[tokio::test]
async fn visitor_uniques_estimate_tracks_distinct_identities() {
    ensure_metrics();
    const REGION: &str = "XU";
    let app = beruang_gateway::routes::create_router();

    for ip in ["198.51.100.1", "198.51.100.2", "198.51.100.3"] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/")
                    .header("CF-IPCountry", REGION)
                    .header("X-Forwarded-For", ip)
                    .header("User-Agent", "uniques-test/1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }
    // One duplicate visit from an already-seen identity.
    let dup = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/")
                .header("CF-IPCountry", REGION)
                .header("X-Forwarded-For", "198.51.100.1")
                .header("User-Agent", "uniques-test/1")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(dup.status(), StatusCode::OK);

    // Manual snapshot: the test harness owns no background snapshot task.
    let _ = tonggeret::visitors::snapshot_visitors();

    let (_, total, uniques) = scrape_metrics(&app, REGION).await;
    assert_eq!(total, Some(4.0), "3 distinct + 1 duplicate visit");
    let uniques = uniques.expect("gauge must exist after snapshot");
    assert!(
        (1.0..=4.0).contains(&uniques),
        "HLL estimate {uniques} for 3 distinct visitors"
    );
}

/// Rent-vs-buy: estimated closing costs, PPN and stepped rates over the wire;
/// unordered steps or an unknown region are a 422.
#[tokio::test]
async fn rent_buy_estimate_and_floating_rate() {
    let app = beruang_gateway::routes::create_router();
    let base = serde_json::json!({
        "house_price": 800000000.0, "down_payment": 160000000.0,
        "mortgage_rate_annual": 0.05, "tenor_years": 20.0,
        "rent_per_month": 3000000.0, "other_buy_costs_per_month": 500000.0,
        "closing_cost_estimate": "id", "new_home_vat": "full",
        "rate_steps": [{"from_year": 4, "rate_annual": 0.0799}, {"from_year": 7, "rate_annual": 0.11}],
    });
    let mut unordered = base.clone();
    unordered["rate_steps"][1]["from_year"] = 4.into();
    let mut region = base.clone();
    region["closing_cost_estimate"] = "mars".into();
    for (payload, status) in [
        (base, StatusCode::OK),
        (unordered, StatusCode::UNPROCESSABLE_ENTITY),
        (region, StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/v1/rent-vs-buy/comparison")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), status);
        let body = response_body_json(response).await;
        if status == StatusCode::OK {
            assert_eq!(
                body["closing_costs"].as_f64().unwrap().round(),
                56_800_000.0
            );
            assert_eq!(body["vat_due"].as_f64().unwrap().round(), 88_000_000.0);
            assert_eq!(body["rate_periods"][1]["from_year"], 7);
        } else {
            assert!(body["detail"].is_string());
        }
    }
}
