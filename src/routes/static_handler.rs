use axum::body::Body;
use axum::extract::OriginalUri;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use rust_embed::Embed;
use sha2::{Digest, Sha256};

#[derive(Embed)]
#[folder = "static/"]
struct Assets;

const INDEX: &str = "index.html";
const VERSION_PLACEHOLDER: &str = "{{APP_VERSION}}";

/// Dev hot-reload mode (`BERUANG_DEV=1`, set by `make dev`).
/// Serves `static/` from disk per request (no rebuild for UI edits),
/// disables the long-lived cache, and injects the live-reload poller.
/// Prod (embedded `rust-embed` bytes + tiered cache) is untouched.
fn dev_mode() -> bool {
    matches!(
        std::env::var("BERUANG_DEV").as_deref(),
        Ok("1") | Ok("true") | Ok("yes")
    )
}

fn dev_static_root() -> Option<std::path::PathBuf> {
    if !dev_mode() {
        return None;
    }
    [
        std::path::PathBuf::from("static"),
        std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/static")),
    ]
    .into_iter()
    .find(|candidate| candidate.is_dir())
}

/// Load an asset: disk first in dev (hot reload without recompile),
/// otherwise the embedded bytes. `..` never escapes the asset root.
fn load_bytes(path: &str) -> Option<Vec<u8>> {
    if path.contains("..") {
        return None;
    }
    if let Some(root) = dev_static_root() {
        let disk = root.join(path);
        if disk.is_file() {
            if let Ok(bytes) = std::fs::read(&disk) {
                return Some(bytes);
            }
        }
    }
    Assets::get(path).map(|f| f.data.to_vec())
}

/// Asset version baked at compile time by `build.rs` (git SHA, dirty- and
/// content-aware so `?v=` URLs bust without requiring a commit).
fn app_version() -> &'static str {
    option_env!("APP_VERSION").unwrap_or(env!("CARGO_PKG_VERSION"))
}

/// Public origin for absolute share URLs (`og:url`, canonical, sitemap).
/// Indonesian-first canonicals; scrapers need absolute URLs.
fn public_base_url() -> String {
    std::env::var("PUBLIC_BASE_URL")
        .unwrap_or_else(|_| "http://localhost:8000".to_string())
        .trim_end_matches('/')
        .to_string()
}

/// Per-route share metadata. Canonical paths are Indonesian-first;
/// `hreflang_en` is the English alias (client router serves both).
struct PageMeta {
    title_id: &'static str,
    title_en: &'static str,
    desc_id: &'static str,
    desc_en: &'static str,
    canonical: &'static str,
    hreflang_en: Option<&'static str>,
    noscript: &'static str,
    og_image: &'static str,
}

/// `None` for paths the app has no page for (served as a real 404).
fn page_meta(path: &str) -> Option<PageMeta> {
    Some(match path {
        "" => PageMeta {
            title_id: "Beruang: Kalkulator Return Investasi, Kredit & Pensiun",
            title_en: "Beruang: Free Investment Return & Finance Calculators",
            desc_id: "Hitung hasil reksa dana, saham, dan deposito. Bandingkan biaya kredit, rencanakan pelunasan utang, dan cek target pensiun. Gratis, tanpa akun; catatan tersimpan di browser.",
            desc_en: "Track returns from mutual funds, stocks, and deposits. Compare loan costs, plan debt payoff, and check your retirement target. Free, no account; records stay in your browser.",
            canonical: "/",
            hreflang_en: None,
            og_image: "og-image.png",
            noscript: "Beruang adalah kalkulator keuangan gratis: return reksa dana, saham, dan deposito, plus kredit, sewa-vs-beli, dan pensiun. Aktifkan JavaScript untuk memakai kalkulator interaktif.",
        },
        "portofolio" | "overview" => PageMeta {
            title_id: "Portofolio Saya · Beruang",
            title_en: "My Portfolio · Beruang",
            desc_id: "Ringkasan portofolio: total setor, nilai kini, laba-rugi, XIRR tertimbang, dan TWR.",
            desc_en: "Portfolio at a glance: contributions, current value, profit and loss, weighted XIRR, and TWR.",
            canonical: "/portofolio",
            hreflang_en: None,
            og_image: "og-image.png",
            noscript: "Dasbor portofolio Beruang: total setoran, nilai saat ini, laba-rugi, XIRR, dan TWR. Aktifkan JavaScript untuk memuat datamu.",
        },
        "mutual-funds" | "kalkulator/reksa-dana" | "calculators/mutual-funds" => PageMeta {
            title_id: "Kalkulator XIRR Reksa Dana · Beruang",
            title_en: "Mutual Fund XIRR Calculator · Beruang",
            desc_id: "Hitung XIRR dan return bulanan (MoM) reksa dana dari setoran rutin. Tempel data CSV atau isi manual.",
            desc_en: "Compute mutual-fund XIRR and month-over-month returns from installment entries. Paste CSV or type manually.",
            canonical: "/kalkulator/reksa-dana",
            hreflang_en: Some("/calculators/mutual-funds"),
            og_image: "og-reksadana.png",
            noscript: "Kalkulator XIRR reksa dana: masukkan tanggal, setoran, dan nilai saat ini tiap bulan untuk melihat return bulanan dan XIRR. Aktifkan JavaScript untuk menghitung.",
        },
        "stocks" | "kalkulator/saham" | "calculators/stocks" => PageMeta {
            title_id: "Kalkulator Saham dan Dividen · Beruang",
            title_en: "Stock and Dividend Calculator · Beruang",
            desc_id: "Hitung return saham, ROI, XIRR, dan estimasi dividen dengan harga live IDX dan riwayat harga.",
            desc_en: "Compute stock returns, ROI, XIRR, and estimated dividends with live IDX quotes and price history.",
            canonical: "/kalkulator/saham",
            hreflang_en: Some("/calculators/stocks"),
            og_image: "og-saham.png",
            noscript: "Kalkulator saham dan dividen: catat pembelian saham dan dividen, sinkronkan harga live IDX, lalu hitung ROI dan XIRR. Aktifkan JavaScript untuk menghitung.",
        },
        "term-deposits" | "kalkulator/deposito" | "calculators/term-deposits" => PageMeta {
            title_id: "Kalkulator Deposito Berjangka · Beruang",
            title_en: "Term Deposit Calculator · Beruang",
            desc_id: "Hitung bunga deposito setelah pajak, tanggal jatuh tempo, dan hasil jika diperpanjang.",
            desc_en: "Work out term deposit interest after tax, maturity dates, and what renewing would earn.",
            canonical: "/kalkulator/deposito",
            hreflang_en: Some("/calculators/term-deposits"),
            og_image: "og-deposito.png",
            noscript: "Kalkulator deposito berjangka: masukkan jumlah, bunga, dan tenor untuk melihat bunga bersih, tanggal jatuh tempo, dan hasil jika diperpanjang. Aktifkan JavaScript untuk menghitung.",
        },
        "ev" | "kalkulator/mobil-listrik" | "calculators/ev" => PageMeta {
            title_id: "Kalkulator Mobil Listrik vs Bensin · Beruang",
            title_en: "EV vs Petrol Cost Calculator · Beruang",
            desc_id: "Bandingkan total biaya mobil listrik vs bensin per pos biaya, termasuk estimasi PKB per provinsi, dan temukan bulan impas.",
            desc_en: "Compare the total cost of an electric car vs a petrol car item by item, including estimated PKB by province, and find the break-even month.",
            canonical: "/kalkulator/mobil-listrik",
            hreflang_en: Some("/calculators/ev"),
            og_image: "og-mobil-listrik.png",
            noscript: "Kalkulator mobil listrik vs bensin: isi data tiap mobil (harga, energi, servis, baterai) dan provinsi untuk melihat rincian biaya, estimasi PKB, dan titik impas. Aktifkan JavaScript untuk menghitung.",
        },
        "rent-vs-buy" | "kalkulator/sewa-vs-beli" | "calculators/rent-vs-buy" => PageMeta {
            title_id: "Kalkulator Sewa vs Beli Rumah · Beruang",
            title_en: "Rent vs Buy House Calculator · Beruang",
            desc_id: "Beli rumah atau sewa dan investasikan selisihnya? Bandingkan kekayaan akhirnya sesuai lama tinggal, bunga KPR, dan kenaikan harga rumah.",
            desc_en: "Buy a home, or rent and invest the difference? Compare where each leaves you for your length of stay, mortgage rate, and home price growth.",
            canonical: "/kalkulator/sewa-vs-beli",
            hreflang_en: Some("/calculators/rent-vs-buy"),
            og_image: "og-sewa-vs-beli.png",
            noscript: "Kalkulator sewa vs beli rumah: isi harga, DP, bunga KPR, tenor, dan sewa bulanan untuk melihat putusan, total bulanan, dan grafik kumulatif. Aktifkan JavaScript untuk menghitung.",
        },
        "flat-loan" | "kalkulator/bunga-flat" | "calculators/flat-rate-loan" => PageMeta {
            title_id: "Kalkulator Bunga Flat vs Efektif · Beruang",
            title_en: "Flat-Rate vs Effective Loan Calculator · Beruang",
            desc_id: "Bunga flat 5% bisa setara sekitar 9% efektif. Ungkap tarif asli di balik penawaran bunga flat dealer beserta cicilan dan totalnya.",
            desc_en: "A 5% flat quote can mean about 9% effective. Reveal the true rate behind dealer flat quotes with installments and totals.",
            canonical: "/kalkulator/bunga-flat",
            hreflang_en: Some("/calculators/flat-rate-loan"),
            og_image: "og-bunga-flat.png",
            noscript: "Kalkulator bunga flat: isi harga OTR, uang muka, flat yang ditawarkan, dan tenor bulan untuk melihat tarif efektif, cicilan, dan grafik saldo. Aktifkan JavaScript untuk menghitung.",
        },
        "debt-payoff" | "kalkulator/lunas-utang" | "calculators/debt-payoff" => PageMeta {
            title_id: "Perencana Pelunasan Utang: Avalanche vs Snowball · Beruang",
            title_en: "Debt Payoff Planner: Avalanche vs Snowball · Beruang",
            desc_id: "Bandingkan strategi avalanche vs snowball untuk melunasi paylater, kredit motor, dan KPR beserta extra payment.",
            desc_en: "Compare avalanche vs snowball strategies to pay off paylater, vehicle loans, and mortgages with extra payments.",
            canonical: "/kalkulator/lunas-utang",
            hreflang_en: Some("/calculators/debt-payoff"),
            og_image: "og-lunas-utang.png",
            noscript: "Perencana pelunasan utang: daftarkan tiap utang, bunga, dan cicilan minimum untuk melihat strategi tercepat dan termurah. Aktifkan JavaScript untuk menghitung.",
        },
        "retirement" | "kalkulator/dana-pensiun" | "calculators/retirement" => PageMeta {
            title_id: "Kalkulator Target Dana Pensiun · Beruang",
            title_en: "Retirement Target Calculator · Beruang",
            desc_id: "Ubah kebutuhan bulanan menjadi target dana pensiun dan setoran investasi bulanan.",
            desc_en: "Turn a monthly retirement need into a target fund and monthly invest plan.",
            canonical: "/kalkulator/dana-pensiun",
            hreflang_en: Some("/calculators/retirement"),
            og_image: "og-dana-pensiun.png",
            noscript: "Kalkulator dana pensiun: isi tahun, kebutuhan bulanan, inflasi, imbal, dan tabungan untuk melihat target dana dan grafik trayek. Aktifkan JavaScript untuk menghitung.",
        },
        "bonds" | "kalkulator/obligasi" | "calculators/government-bonds" => PageMeta {
            title_id: "Kalkulator Obligasi Ritel (SBN) · Beruang",
            title_en: "Retail Government Bond Calculator · Beruang",
            desc_id: "Hitung kupon bersih bulanan dan YTM obligasi ritel kupon tetap (ORI/SR) setelah pajak final 10%.",
            desc_en: "Compute net monthly coupons and YTM for fixed-coupon retail government bonds after the 10% final tax.",
            canonical: "/kalkulator/obligasi",
            hreflang_en: Some("/calculators/government-bonds"),
            og_image: "og-obligasi.png",
            noscript: "Kalkulator obligasi ritel: isi nominal, kupon, tenor, harga beli, dan pajak untuk melihat kupon bersih dan YTM. Aktifkan JavaScript untuk menghitung.",
        },
        _ => return None,
    })
}

/// Unknown paths: the app shell still renders a helpful not-found page, but
/// the response is a 404 with `noindex` so crawlers never index it as a
/// duplicate of the homepage (soft 404).
fn not_found_meta() -> PageMeta {
    PageMeta {
        title_id: "Halaman tidak ditemukan · Beruang",
        title_en: "Page not found · Beruang",
        desc_id: "Halaman ini tidak ada. Buka beranda Beruang untuk daftar lengkap kalkulator keuangan.",
        desc_en: "This page does not exist. Open the Beruang home page for the full list of finance calculators.",
        canonical: "/",
        hreflang_en: None,
        og_image: "og-image.png",
        noscript: "Halaman ini tidak ada. Buka beranda Beruang untuk daftar lengkap kalkulator. Aktifkan JavaScript untuk memakai kalkulator interaktif.",
    }
}

fn hreflang_links(base: &str, meta: &PageMeta) -> String {
    let canonical = format!("{base}{}", meta.canonical);
    let mut out = format!(
        "<link rel=\"alternate\" hreflang=\"id\" href=\"{canonical}\">\n    <link rel=\"alternate\" hreflang=\"x-default\" href=\"{canonical}\">"
    );
    if let Some(en) = meta.hreflang_en {
        out.push_str(&format!(
            "\n    <link rel=\"alternate\" hreflang=\"en\" href=\"{base}{en}\">"
        ));
    }
    out
}

fn json_ld_for(title: &str, description: &str, canonical: &str, is_home: bool) -> String {
    let app = serde_json::json!({
        "@context": "https://schema.org",
        "@type": "WebApplication",
        "name": title,
        "url": canonical,
        "description": description,
        "applicationCategory": "FinanceApplication",
        "operatingSystem": "Web",
        "offers": { "@type": "Offer", "price": "0", "priceCurrency": "IDR" },
        "inLanguage": ["id-ID", "en-US"],
    });
    if is_home {
        let faq = serde_json::json!({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            "mainEntity": [
                {
                    "@type": "Question",
                    "name": "Apakah angkaku dikirim ke server?",
                    "acceptedAnswer": { "@type": "Answer", "text": "Catatan portofoliomu tersimpan di browser. Saat menghitung, angka dikirim ke server. Tautan berbagi memuat angkamu dalam URL yang dikodekan, bukan dienkripsi; bagikan hanya kepada orang yang kamu percaya." }
                },
                {
                    "@type": "Question",
                    "name": "Apa itu XIRR?",
                    "acceptedAnswer": { "@type": "Answer", "text": "XIRR adalah return per tahun yang memperhitungkan kapan tiap setoran masuk. Rupiah yang masuk lebih awal bekerja lebih lama, jadi bobotnya lebih besar." }
                },
                {
                    "@type": "Question",
                    "name": "Dari mana harga saham berasal?",
                    "acceptedAnswer": { "@type": "Answer", "text": "Harga live IDX beserta riwayatnya diambil dari Yahoo Finance saat kamu menekan tombol kuotasi. Data bisa tertunda." }
                },
                {
                    "@type": "Question",
                    "name": "Apakah ini nasihat keuangan?",
                    "acceptedAnswer": { "@type": "Answer", "text": "Bukan. Beruang adalah sarana edukasi. Data pasar bersifat indikatif dan bisa tertunda." }
                },
                {
                    "@type": "Question",
                    "name": "Mulai dari kalkulator mana?",
                    "acceptedAnswer": { "@type": "Answer", "text": "Buka contoh siap pakai dari daftar kalkulator di atas, atau mulai dari formulir kosong." }
                }
            ]
        });
        return serde_json::json!([app, faq]).to_string();
    }
    let breadcrumb = serde_json::json!({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        "itemListElement": [
            {
                "@type": "ListItem",
                "position": 1,
                "name": "Beruang",
                "item": public_base_url(),
            },
            {
                "@type": "ListItem",
                "position": 2,
                "name": title,
                "item": canonical,
            },
        ],
    });
    serde_json::json!([app, breadcrumb]).to_string()
}

fn etag_for(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("\"{:x}\"", hasher.finalize())
}

/// Long-lived immutable tier: content-hashed-by-release (`?v=` URLs).
/// Query strings never reach here (`OriginalUri::path` excludes them), so
/// `/js/app.js?v=abc` resolves to the same embedded bytes as `/js/app.js`.
fn is_immutable(path: &str) -> bool {
    path.starts_with("js/")
        || path.starts_with("css/")
        || path == "favicon.svg"
        || path == "og-image.png"
        || path.starts_with("og-")
        || path == "apple-touch-icon.png"
        || path == "manifest.webmanifest"
}

fn cache_control(path: &str) -> &'static str {
    if path == INDEX {
        "no-cache"
    } else if is_immutable(path) {
        "public, max-age=31536000, immutable"
    } else {
        "public, max-age=3600"
    }
}

/// Dev serves everything `no-store`: with disk reads per request there is
/// no benefit to caching, and stale dev bytes are the bug being fixed.
fn effective_cache_control(path: &str, dev: bool) -> &'static str {
    if dev {
        "no-store"
    } else {
        cache_control(path)
    }
}

fn content_type_for(path: &str) -> String {
    let mime = mime_guess::from_path(path)
        .first_or_octet_stream()
        .to_string();
    if mime.starts_with("text/") || mime == "application/javascript" || mime == "application/xml" {
        format!("{mime}; charset=utf-8")
    } else {
        mime
    }
}

fn etag_matches(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(',')
                .any(|tag| tag.trim() == etag || tag.trim() == "*")
        })
}

fn serve_bytes(path: &str, bytes: Vec<u8>, headers: &HeaderMap, dev: bool) -> Response {
    let etag = etag_for(&bytes);
    let cache = effective_cache_control(path, dev);
    if etag_matches(headers, &etag) {
        return Response::builder()
            .status(StatusCode::NOT_MODIFIED)
            .header(header::ETAG, etag)
            .header(header::CACHE_CONTROL, cache)
            .body(Body::empty())
            .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    let content_type = content_type_for(path);
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, cache);
    if let Ok(value) = HeaderValue::from_str(&etag) {
        builder = builder.header(header::ETAG, value);
    }
    builder
        .body(Body::from(bytes))
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

/// `{{BASE_URL}}`-injected text files (robots/sitemap need absolute URLs).
fn serve_template(name: &str, headers: &HeaderMap) -> Response {
    match load_bytes(name) {
        Some(data) => {
            let base = public_base_url();
            let body = String::from_utf8_lossy(&data).replace("{{BASE_URL}}", &base);
            serve_bytes(name, body.into_bytes(), headers, dev_mode())
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// Dev-only live-reload poller, same-origin so the strict
/// `script-src 'self'` / `connect-src 'self'` CSP still holds.
const DEV_RELOAD_TAG: &str = "<script type=\"module\" src=\"/js/dev-reload.js?v=dev\"></script>";

fn inject_dev_script(html: &str) -> String {
    match html.find("</body>") {
        Some(i) => format!("{}{DEV_RELOAD_TAG}{}", &html[..i], &html[i..]),
        None => format!("{html}{DEV_RELOAD_TAG}"),
    }
}

/// Fingerprint of the on-disk `static/` tree for the dev poller.
/// Falls back to the baked version when no dev tree is present.
fn dev_tree_fingerprint() -> String {
    let Some(root) = dev_static_root() else {
        return app_version().to_string();
    };
    let mut files: Vec<std::path::PathBuf> = Vec::new();
    collect_static_files(&root, &root, &mut files);
    files.sort();
    let mut hasher = Sha256::new();
    for path in &files {
        hasher.update(path.to_string_lossy().as_bytes());
        hasher.update([0]);
        // `files` holds root-relative paths; join back for content reads
        // (a bare relative read would miss when CWD != static root parent).
        if let Ok(bytes) = std::fs::read(root.join(path)) {
            hasher.update(&bytes);
        }
        hasher.update([0]);
    }
    format!("{:x}", hasher.finalize())
}

fn collect_static_files(
    root: &std::path::Path,
    dir: &std::path::Path,
    out: &mut Vec<std::path::PathBuf>,
) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_static_files(root, &path, out);
        } else if path.is_file() {
            out.push(path.strip_prefix(root).unwrap_or(&path).to_path_buf());
        }
    }
}

/// Dev poller endpoint: the injected script reloads the page when this
/// value changes. 404 outside dev mode (no extra prod surface).
pub async fn dev_version() -> Response {
    if !dev_mode() {
        return StatusCode::NOT_FOUND.into_response();
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(dev_tree_fingerprint()))
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn serve_index(route: &str, headers: &HeaderMap) -> Response {
    match load_bytes(INDEX) {
        Some(data) => {
            let dev = dev_mode();
            let base = public_base_url();
            let found = page_meta(route);
            let missing = found.is_none();
            let meta = found.unwrap_or_else(not_found_meta);
            // English aliases serve English copy; Indonesian paths serve
            // Indonesian. URL-keyed, so caches and scrapers stay consistent.
            let english = route.starts_with("calculators/");
            let title = if english {
                meta.title_en
            } else {
                meta.title_id
            };
            let description = if english { meta.desc_en } else { meta.desc_id };
            let (lang, og_locale, og_locale_alt) = if english {
                ("en", "en_US", "id_ID")
            } else {
                ("id", "id_ID", "en_US")
            };
            // Each language version is its own canonical; hreflang links the
            // pair. Pointing the English page at the Indonesian one would tell
            // search engines to drop it, and hreflang to a non-canonical URL
            // is ignored.
            let canonical_path = if english {
                meta.hreflang_en.unwrap_or(meta.canonical)
            } else {
                meta.canonical
            };
            let canonical = format!("{base}{canonical_path}");
            let robots = if missing {
                "<meta name=\"robots\" content=\"noindex\">"
            } else {
                ""
            };
            let html = String::from_utf8_lossy(&data)
                .replace(VERSION_PLACEHOLDER, app_version())
                .replace("{{TITLE}}", title)
                .replace("{{DESCRIPTION}}", description)
                .replace("{{CANONICAL}}", &canonical)
                .replace("{{ROBOTS}}", robots)
                .replace("{{LANG}}", lang)
                .replace("{{OG_LOCALE}}", og_locale)
                .replace("{{OG_LOCALE_ALT}}", og_locale_alt)
                .replace("{{OG_IMAGE}}", &format!("{base}/{}", meta.og_image))
                .replace("{{HREFLANG}}", &hreflang_links(&base, &meta))
                .replace(
                    "{{JSON_LD}}",
                    &json_ld_for(title, description, &canonical, route.is_empty()),
                )
                .replace("{{NOSCRIPT}}", meta.noscript);
            let html = if dev { inject_dev_script(&html) } else { html };
            let mut response = serve_bytes(INDEX, html.into_bytes(), headers, dev);
            if missing && response.status() == StatusCode::OK {
                *response.status_mut() = StatusCode::NOT_FOUND;
            }
            response
        }
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

pub async fn handler(uri: OriginalUri, headers: HeaderMap) -> Result<Response, StatusCode> {
    let path = uri.path().trim_start_matches('/');
    // Client router strips trailing slashes; scrapers must see the same
    // meta as the app, so normalize before lookup.
    let route = path.trim_end_matches('/');
    if route.is_empty() {
        return Ok(serve_index("", &headers));
    }
    // Don't hijack API routes - let them 404 via routing layer
    if route.starts_with("api/") {
        return Err(StatusCode::NOT_FOUND);
    }
    // Crawl infrastructure must never fall through to the SPA shell.
    if route == "robots.txt" || route == "sitemap.xml" {
        return Ok(serve_template(route, &headers));
    }
    // Legacy short URLs consolidate onto canonicals (ranking + cards).
    // Query strings (e.g. share links) survive the redirect.
    if let Some(to) = canonical_redirect(route) {
        let location = match uri.query() {
            Some(q) => format!("{to}?{q}"),
            None => to.to_string(),
        };
        return Response::builder()
            .status(StatusCode::MOVED_PERMANENTLY)
            .header(header::LOCATION, location)
            .header(header::CACHE_CONTROL, "public, max-age=3600")
            .body(Body::empty())
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR);
    }
    match load_bytes(path) {
        Some(data) => Ok(serve_bytes(path, data, &headers, dev_mode())),
        // A missing file (`/js/old.js`, `/favicon.ico`) is a plain 404:
        // an HTML shell under a script or image URL only hides the miss.
        None if route.rsplit('/').next().is_some_and(|s| s.contains('.')) => {
            Err(StatusCode::NOT_FOUND)
        }
        // SPA fallback serves the route-aware shell (404 for unknown pages),
        // never an API route.
        None => Ok(serve_index(route, &headers)),
    }
}

/// Legacy short URLs (bookmarks, old shares) and the portfolio alias;
/// every other path is served by the SPA shell or a real asset.
fn canonical_redirect(path: &str) -> Option<&'static str> {
    Some(match path {
        "mutual-funds" => "/kalkulator/reksa-dana",
        "stocks" => "/kalkulator/saham",
        "term-deposits" => "/kalkulator/deposito",
        "ev" => "/kalkulator/mobil-listrik",
        "rent-vs-buy" => "/kalkulator/sewa-vs-beli",
        "flat-loan" => "/kalkulator/bunga-flat",
        "debt-payoff" => "/kalkulator/lunas-utang",
        "retirement" => "/kalkulator/dana-pensiun",
        "bonds" => "/kalkulator/obligasi",
        "overview" => "/portofolio",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::{
        app_version, cache_control, content_type_for, effective_cache_control, etag_for,
        inject_dev_script, is_immutable, json_ld_for, load_bytes, not_found_meta, page_meta,
        public_base_url, DEV_RELOAD_TAG,
    };

    #[test]
    fn cache_tiers_match_spec() {
        assert_eq!(cache_control("index.html"), "no-cache");
        assert_eq!(
            cache_control("js/app.js"),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(
            cache_control("css/styles.css"),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(
            cache_control("favicon.svg"),
            "public, max-age=31536000, immutable"
        );
        assert_eq!(
            cache_control("og-image.png"),
            "public, max-age=31536000, immutable"
        );
        assert!(is_immutable("og-saham.png"));
        assert_eq!(cache_control("robots.txt"), "public, max-age=3600");
        assert!(!is_immutable("index.html"));
    }

    #[test]
    fn text_types_carry_charset() {
        assert!(content_type_for("index.html").contains("charset=utf-8"));
        assert!(content_type_for("js/app.js").contains("charset=utf-8"));
        assert!(content_type_for("favicon.svg").contains("svg"));
        assert!(content_type_for("sitemap.xml").contains("charset=utf-8"));
        assert!(!app_version().is_empty());
    }

    #[test]
    fn home_faq_json_ld_matches_visible_locale() {
        // Structured data must never drift from what the homepage shows.
        let locale = include_str!("../../static/js/locales/id-ID.js");
        let meta = page_meta("").unwrap();
        let out = json_ld_for(meta.title_id, meta.desc_id, "http://localhost:8000", true);
        let parsed: serde_json::Value = serde_json::from_str(&out).unwrap();
        let faq = parsed
            .as_array()
            .and_then(|arr| arr.iter().find(|x| x["@type"] == "FAQPage"))
            .expect("home page emits an FAQPage block");
        let items = faq["mainEntity"]
            .as_array()
            .expect("mainEntity is an array");
        assert_eq!(items.len(), 5);
        for item in items {
            let question = item["name"].as_str().unwrap();
            let answer = item["acceptedAnswer"]["text"].as_str().unwrap();
            assert!(
                locale.contains(question),
                "FAQ question missing from id-ID locale: {question}"
            );
            assert!(
                locale.contains(answer),
                "FAQ answer missing from id-ID locale: {answer}"
            );
        }
    }

    #[test]
    fn etag_is_stable_and_quoted() {
        assert_eq!(etag_for(b"abc"), etag_for(b"abc"));
        assert_ne!(etag_for(b"abc"), etag_for(b"abd"));
        assert!(etag_for(b"abc").starts_with('"'));
    }

    #[test]
    fn breadcrumb_json_ld_names_home_and_tool() {
        let meta = page_meta("kalkulator/saham").unwrap();
        let out = json_ld_for(
            meta.title_id,
            meta.desc_id,
            "http://localhost:8000/kalkulator/saham",
            false,
        );
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let crumbs = &v[1];
        assert_eq!(crumbs["@type"], "BreadcrumbList");
        assert_eq!(crumbs["itemListElement"][0]["name"], "Beruang");
        assert_eq!(
            crumbs["itemListElement"][1]["item"],
            "http://localhost:8000/kalkulator/saham"
        );
        // Root keeps app + FAQ only.
        let root = page_meta("").unwrap();
        let out = json_ld_for(root.title_id, root.desc_id, "http://localhost:8000", true);
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v[1]["@type"], "FAQPage");
    }

    #[test]
    fn route_meta_is_indonesian_first() {
        let mf = page_meta("kalkulator/saham").unwrap();
        assert_eq!(mf.canonical, "/kalkulator/saham");
        assert_eq!(mf.hreflang_en, Some("/calculators/stocks"));
        assert!(mf.title_id.contains("Saham"));
        assert_eq!(page_meta("stocks").unwrap().canonical, "/kalkulator/saham");
        assert_eq!(
            page_meta("calculators/stocks").unwrap().canonical,
            "/kalkulator/saham"
        );
        assert!(page_meta("nope-unknown").is_none());
        assert!(!public_base_url().ends_with('/'));
    }

    /// Every route path the client router knows, Indonesian and English.
    const ROUTE_PATHS: [&str; 20] = [
        "",
        "portofolio",
        "kalkulator/reksa-dana",
        "calculators/mutual-funds",
        "kalkulator/saham",
        "calculators/stocks",
        "kalkulator/deposito",
        "calculators/term-deposits",
        "kalkulator/mobil-listrik",
        "calculators/ev",
        "kalkulator/sewa-vs-beli",
        "calculators/rent-vs-buy",
        "kalkulator/bunga-flat",
        "calculators/flat-rate-loan",
        "kalkulator/lunas-utang",
        "calculators/debt-payoff",
        "kalkulator/dana-pensiun",
        "calculators/retirement",
        "kalkulator/obligasi",
        "calculators/government-bonds",
    ];

    #[test]
    fn titles_match_client_and_skip_em_dash() {
        // The client sets document.title on in-app navigation; it must say
        // the same thing the server sent, in both locales.
        let id = include_str!("../../static/js/locales/id-ID.js");
        let en = include_str!("../../static/js/locales/en-US.js");
        let mut metas: Vec<_> = ROUTE_PATHS
            .iter()
            .map(|p| page_meta(p).unwrap_or_else(|| panic!("no meta for {p}")))
            .collect();
        metas.push(not_found_meta());
        for m in metas {
            assert!(
                id.contains(m.title_id),
                "id-ID missing title {}",
                m.title_id
            );
            assert!(
                en.contains(m.title_en),
                "en-US missing title {}",
                m.title_en
            );
            for text in [m.title_id, m.title_en, m.desc_id, m.desc_en, m.noscript] {
                assert!(!text.contains('\u{2014}'), "em dash in {text}");
            }
        }
    }

    #[test]
    fn dev_disables_all_caching() {
        for path in ["index.html", "js/app.js", "css/styles.css", "robots.txt"] {
            assert_eq!(effective_cache_control(path, true), "no-store");
            assert_eq!(effective_cache_control(path, false), cache_control(path));
        }
    }

    #[test]
    fn dev_script_injected_before_body_close() {
        let html = inject_dev_script("<html><body><div></div></body></html>");
        assert!(html.contains(DEV_RELOAD_TAG));
        assert!(html.find(DEV_RELOAD_TAG).unwrap() < html.find("</body>").unwrap());
        // Prod shell carries no dev poller.
        let embedded = load_bytes("index.html").expect("index.html is embedded");
        assert!(!String::from_utf8_lossy(&embedded).contains(DEV_RELOAD_TAG));
    }

    #[test]
    fn traversal_never_escapes_asset_root() {
        assert!(load_bytes("../Cargo.toml").is_none());
        assert!(load_bytes("js/../../Cargo.toml").is_none());
    }

    #[test]
    fn locale_nav_keys_stay_in_parity() {
        // Grouped nav + crumbs + footer rely on these keys in BOTH locales
        // (missing keys silently fall back to English).
        let en = String::from_utf8_lossy(
            &load_bytes("js/locales/en-US.js").expect("en-US locale is embedded"),
        )
        .into_owned();
        let id = String::from_utf8_lossy(
            &load_bytes("js/locales/id-ID.js").expect("id-ID locale is embedded"),
        )
        .into_owned();
        for key in [
            "calculators:",
            "breadcrumb:",
            "navLabel:",
            "storageFull:",
            "reviewRestore:",
            "themeDark:",
            "themeToggle:",
            "delayedAsOf:",
            "isRollover:",
            "lpsNote:",
            "rolloverAction:",
            "rolledOver:",
            "rowCount:",
        ] {
            assert!(en.contains(key), "en-US missing {key}");
            assert!(id.contains(key), "id-ID missing {key}");
        }
        for dead in [
            "overview: 'Overview'",
            "overview: 'Ringkasan'",
            "pickTicker",
            "applyPrice",
            "Refresh List",
        ] {
            assert!(!en.contains(dead), "en-US still has dead key {dead}");
            assert!(!id.contains(dead), "id-ID still has dead key {dead}");
        }
    }
}
