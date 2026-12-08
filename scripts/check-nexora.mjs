#!/usr/bin/env node
/**
 * NEXORA 운영 점검 — 서비스 상태·SEO 설정·데이터 무결성·4개 대학 입학처 공지를 한 번에 확인합니다.
 *
 * 사용:
 *   node scripts/check-nexora.mjs                      사람이 읽는 요약 출력
 *   node scripts/check-nexora.mjs --json out.json      결과를 JSON으로 저장
 *   node scripts/check-nexora.mjs --state .cache.json  지난 실행의 공지 제목과 비교해 '새 공지' 표시
 *   node scripts/check-nexora.mjs --base http://localhost:8080
 *
 * 종료 코드:
 *   0  치명적인 문제 없음(경고가 있어도 0)
 *   1  치명적인 문제 있음(주요 페이지 접속 불가, 깨진 로고, 2028 일정 누락, SEO 필수값 누락)
 *   2  스크립트 자체 오류
 *
 * 외부 의존성 없음. Node.js 18 이상(fetch, AbortSignal.timeout)에서 동작합니다.
 */

import { readFile, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
/* 서비스워커 캐시 버전은 저장소의 sw.js를 기준으로 비교합니다(배포마다 상수를 고치지 않도록). */
const EXPECTED_SW = ((await readFile(path.join(ROOT, "sw.js"), "utf8").catch(() => "")) || "").match(/const\s+V\s*=\s*["']([^"']+)["']/)?.[1] || "";
const DEFAULT_BASE = "https://nexora-blue-eight.vercel.app";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36 NexoraMonitor/1.0";

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const BASE = (opt("--base", DEFAULT_BASE) || DEFAULT_BASE).replace(/\/$/, "");
const PROD = BASE === DEFAULT_BASE; // 로컬 미리보기로 돌릴 때는 운영 URL 기준 검사를 건너뜀
const JSON_OUT = opt("--json");
const STATE_PATH = opt("--state");

const result = {
  checkedAt: new Date().toISOString(),
  base: BASE,
  http: [],
  logos: { referenced: 0, ok: 0, broken: [], missingLocal: [] },
  seo: {},
  data: {},
  notices: [],
  warnings: [],
  critical: [],
};
const warn = (m) => result.warnings.push(m);
const critical = (m) => result.critical.push(m);

/* ------------------------------------------------------------------ helpers */

async function get(url, { timeout = 20000, method = "GET" } = {}) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method,
      redirect: "follow",
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(timeout),
    });
    return { res, ms: Date.now() - started, error: null };
  } catch (e) {
    return { res: null, ms: Date.now() - started, error: e?.name === "TimeoutError" ? "시간 초과" : String(e?.message || e) };
  }
}

async function text(url, { encoding = "utf-8", timeout = 20000 } = {}) {
  const { res, error, ms } = await get(url, { timeout });
  if (!res) return { status: 0, error, ms, body: "", url };
  const buf = Buffer.from(await res.arrayBuffer());
  let body;
  try {
    body = new TextDecoder(encoding).decode(buf);
  } catch {
    body = new TextDecoder("utf-8").decode(buf);
  }
  return { status: res.status, error: null, ms, body, url: res.url };
}

const stripTags = (s) =>
  s
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();

const ymd = (d) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const todayKST = () => {
  const now = new Date(Date.now() + 9 * 3600 * 1000);
  return new Date(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
};
const normDate = (s) => (s || "").replace(/[./]/g, "-").replace(/[^0-9-]/g, "").slice(0, 10);

/* ------------------------------------------------------- 1. 서비스·파일 상태 */

const KEY_PATHS = [
  ["홈", "/"],
  ["개인정보 처리방침", "/privacy.html"],
  ["이용약관", "/terms.html"],
  ["사이트맵", "/sitemap.xml"],
  ["robots.txt", "/robots.txt"],
  ["서비스워커", "/sw.js"],
  ["웹 앱 매니페스트", "/manifest.webmanifest"],
  ["오프라인 안내", "/offline.html"],
  ["설치학과 자료", "/data/uni-depts.json"],
  ["전공심화 자료", "/data/deep-programs.json"],
  ["입결 자료", "/data/entry-results.json"],
  ["입결 링크", "/data/entry-links.json"],
  ["최근 점검일", "/data/freshness.json"],
  ["학과 개설 자료", "/data/dept-public.json"],
  ["공시 학과 목록", "/data/pubdept/index.json"],
  ["공시 충원 현황", "/data/pubstats/index.json"],
];

async function checkHttp() {
  for (const [name, p] of KEY_PATHS) {
    const { res, error, ms } = await get(BASE + p);
    const status = res ? res.status : 0;
    result.http.push({ name, path: p, status, ok: status === 200, ms, error });
    if (status !== 200) critical(`${name}(${p}) 응답 ${status || "없음"}${error ? ` — ${error}` : ""}`);
  }
}

/* ------------------------------------------- 1-1. 원자료 배포 차단(2026-12-08)
 * 어디가·전문대학포털 입결 원자료와 대학알리미 내려받기 원본은 저장소에만 두고
 * 배포본에서는 뺍니다(.vercelignore). 화면이 부르지 않는 경로가 다시 열리면
 * 경고가 아니라 실패로 처리합니다. */
const BLOCKED_PATHS = [
  ["어디가 입결 원자료", "/data/adm-rows.json"],
  ["대학알리미 학과 원본(엑셀)", "/data/raw/academyinfo-dept-2024.xlsx"],
  ["작업 문서(표본 대조표)", "/docs/입결_표본대조_2026-12-02.csv"],
  ["작업 문서(법률 정비)", "/docs/법률-SEO-사업화-정비-2026-12-04.md"],
  ["시제품 화면", "/prototype/nexora-prototype.html"],
  ["서버 SQL", "/supabase/unis-depts-2026-12-02.sql"],
];

async function checkBlocked() {
  result.blocked = [];
  for (const [name, p] of BLOCKED_PATHS) {
    const { res, error, ms } = await get(BASE + p, { method: "HEAD", timeout: 15000 });
    const status = res ? res.status : 0;
    const ok = status === 404 || status === 410;
    result.blocked.push({ name, path: p, status, ok, ms, error });
    if (!ok) critical(`${name}(${p})가 아직 내려받힙니다(응답 ${status || "없음"}). .vercelignore 배포 제외를 확인하세요.`);
  }
}

/* -------------------------------------------------------------- 2. SEO 설정 */

function parseMeta(html, name) {
  const re1 = new RegExp(`<meta[^>]+name=["']${name}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*name=["']${name}["']`, "i");
  return (html.match(re1) || html.match(re2) || [])[1] || "";
}

async function checkSeo(indexHtml) {
  const seo = { canonical: "", description: "", descriptionLength: 0, jsonLd: [], sitemap: {}, robots: {} };

  seo.canonical = (indexHtml.match(/<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i) || [])[1] || "";
  if (!seo.canonical) critical("canonical 링크가 없습니다.");
  else if (PROD && seo.canonical !== BASE + "/") critical(`canonical이 ${BASE}/ 가 아닙니다: ${seo.canonical}`);
  else if (!PROD && seo.canonical !== BASE + "/") warn(`미리보기 주소(${BASE})와 canonical(${seo.canonical})이 다릅니다. 운영 배포에서는 문제가 아닙니다.`);

  const ogImage = (indexHtml.match(/<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/i) || [])[1] || "";
  if (ogImage) {
    const u = ogImage.startsWith("http") ? ogImage : BASE + (ogImage.startsWith("/") ? ogImage : "/" + ogImage);
    const { res } = await get(u, { method: "HEAD", timeout: 15000 });
    seo.ogImage = { url: u, status: res ? res.status : 0 };
    if (!res || res.status !== 200) warn(`og:image가 열리지 않습니다(${seo.ogImage.status}).`);
  } else {
    warn("og:image가 없습니다. 공유 미리보기에 이미지가 나오지 않습니다.");
  }

  seo.description = parseMeta(indexHtml, "description");
  seo.descriptionLength = [...seo.description].length;
  if (!seo.description) critical("meta description이 없습니다.");
  else if (seo.descriptionLength < 50) warn(`meta description이 짧습니다(${seo.descriptionLength}자).`);
  else if (seo.descriptionLength > 160) warn(`meta description이 깁니다(${seo.descriptionLength}자). 검색 결과에서 잘릴 수 있습니다.`);

  for (const m of indexHtml.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(m[1]);
      const nodes = data["@graph"] ? data["@graph"] : [data];
      for (const n of nodes) seo.jsonLd.push(n["@type"] || "?");
    } catch (e) {
      critical(`JSON-LD 문법 오류: ${e.message}`);
    }
  }
  if (!seo.jsonLd.includes("WebSite")) critical("JSON-LD에 WebSite 항목이 없습니다.");

  const sm = await text(`${BASE}/sitemap.xml`);
  if (sm.status !== 200) critical(`sitemap.xml 응답 ${sm.status}`);
  const locs = [...sm.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  const lastmods = [...sm.body.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((m) => m[1].trim());
  seo.sitemap = { count: locs.length, locs, lastmods };
  if (!locs.length) critical("sitemap.xml에 URL이 없습니다.");
  const homeTarget = (PROD ? BASE : seo.canonical || BASE).replace(/\/$/, "");
  if (!locs.some((l) => l.replace(/\/$/, "") === homeTarget)) critical(`sitemap.xml에 홈 URL(${homeTarget}/)이 없습니다.`);
  for (const must of ["/privacy.html", "/terms.html"]) {
    if (!locs.some((l) => l.endsWith(must))) critical(`sitemap.xml에 ${must} 가 없습니다.`);
  }
  if (PROD) for (const l of locs) if (!l.startsWith(BASE)) warn(`sitemap.xml에 다른 도메인 URL이 있습니다: ${l}`);

  const ordered = [...lastmods].sort();
  seo.sitemap.oldestLastmod = ordered[0] || "";
  seo.sitemap.oldestLastmodDays = ordered.length
    ? Math.round((todayKST() - new Date(ordered[0] + "T00:00:00Z")) / 86400000)
    : 0;
  if (seo.sitemap.oldestLastmodDays > 120) warn(`sitemap.xml의 lastmod가 ${seo.sitemap.oldestLastmodDays}일 전입니다.`);

  const sw = await text(`${BASE}/sw.js`);
  seo.serviceWorker = { status: sw.status, version: (sw.body.match(/const\s+V\s*=\s*["']([^"']+)["']/) || [])[1] || "" };
  if (sw.status !== 200) warn(`sw.js 응답 ${sw.status}`);
  else if (!seo.serviceWorker.version) warn("sw.js에서 캐시 버전을 찾지 못했습니다.");

  const rb = await text(`${BASE}/robots.txt`);
  seo.robots = {
    status: rb.status,
    hasSitemap: /^\s*Sitemap:\s*/im.test(rb.body),
    archiveDisallowed: /^\s*Disallow:\s*\/archive\/\s*$/im.test(rb.body),
  };
  if (rb.status !== 200) critical(`robots.txt 응답 ${rb.status}`);
  if (!seo.robots.hasSitemap) warn("robots.txt에 Sitemap 줄이 없습니다.");
  if (!seo.robots.archiveDisallowed) warn("robots.txt에 Disallow: /archive/ 가 없습니다. 옛 버전이 검색에 노출될 수 있습니다.");

  result.seo = seo;
}

/* ------------------------------------------------------- 3. 데이터 무결성 */

const LOGO_RE = /logos\/[A-Za-z0-9._-]+\.(?:png|svg|jpe?g|webp)/g;

async function checkLogos(indexHtml) {
  const refs = [...new Set(indexHtml.match(LOGO_RE) || [])];
  result.logos.referenced = refs.length;
  if (refs.length) {
    critical(
      `대학 로고 이미지 참조가 ${refs.length}건 남아 있습니다(텍스트 배지 전용이어야 함): ${refs.slice(0, 5).join(", ")}`
    );
  }

  let local = null;
  try {
    local = new Set(await readdir(path.join(ROOT, "logos")));
  } catch {
    local = null;
  }
  if (local) {
    for (const r of refs) {
      if (!local.has(path.basename(r))) result.logos.missingLocal.push(r);
    }
    if (result.logos.missingLocal.length) {
      critical(
        `저장소에 없는 로고 참조 ${result.logos.missingLocal.length}건: ${result.logos.missingLocal.slice(0, 5).join(", ")}`
      );
    }
  }

  const queue = [...refs];
  const workers = Array.from({ length: 6 }, async () => {
    while (queue.length) {
      const p = queue.shift();
      if (!p) break;
      const { res, error } = await get(`${BASE}/${p}`, { method: "HEAD", timeout: 15000 });
      const status = res ? res.status : 0;
      if (status === 200) result.logos.ok++;
      else result.logos.broken.push({ path: p, status, error });
    }
  });
  await Promise.all(workers);
  if (result.logos.broken.length) {
    critical(
      `실서버에서 열리지 않는 로고 ${result.logos.broken.length}건: ${result.logos.broken
        .slice(0, 5)
        .map((b) => `${b.path}(${b.status || "실패"})`)
        .join(", ")}`
    );
  }
}

async function checkData(indexHtml) {
  const todayStr = ymd(todayKST());

  // 공모전·대외활동: 화면 노출 기준은 '지금 참여할 수 있는 것만'(상시 · 접수 중 · 접수 예정).
  // 마감된 회차가 데이터에 남아 있으면 화면 필터가 가려 주더라도 정리 대상으로 알린다.
  // 데이터는 한 줄에 한 항목씩 B("종류", ...) 형태로 적혀 있다. 줄 단위로 읽어 섞이지 않게 한다.
  const calls = indexHtml
    .split("\n")
    .filter((l) => /^\s*[AB]\("(?:기회|체험|지원|자기계발)",/.test(l))
    .map((l) => l.trim());
  let total = 0;
  let always = 0;
  let open = 0;
  let closed = 0;
  const closedNames = [];
  const upcoming = [];
  for (const c of calls) {
    if (/unv:\s*1/.test(c)) continue;
    total++;
    const name = (c.match(/^[AB]\("[^"]+","([^"]+)"/) || [])[1] || "";
    const ds = (c.match(/ds:"([\d-]+)"/) || [])[1] || "";
    const de = (c.match(/de:"([\d-]+)"/) || [])[1] || "";
    if (!de) {
      always++;
      continue;
    }
    if (de < todayStr) {
      closed++;
      if (closedNames.length < 5) closedNames.push(name);
    } else {
      open++;
      upcoming.push({ name, start: ds || de, end: de });
    }
  }
  upcoming.sort((a, b) => a.end.localeCompare(b.end));
  const gate =
    /const actLive=e=>\{const k=actPhase\(e\)\.k;return k===0\|\|k===1\|\|k===2\};/.test(indexHtml) &&
    /const ACT=\(\)=>D\.filter\([\s\S]{0,240}actLive\(e\)\)/.test(indexHtml);
  const labelLeft = /2026 마감|2026년 회차 마감/.test(indexHtml);
  result.data.contests = {
    total,
    always,
    open,
    closed,
    visible: always + open,
    closedNames,
    gate,
    labelLeft,
    soon: upcoming.slice(0, 5),
  };
  if (!total) warn("공모전·대외활동 데이터를 찾지 못했습니다. 원본 구조가 바뀌었는지 확인하세요.");
  if (!gate) critical("공모전 화면 노출 필터(actLive)를 찾지 못했습니다. 마감된 회차가 그대로 노출될 수 있습니다.");
  if (labelLeft) critical("'2026 마감' 표기가 남아 있습니다. 마감된 회차를 화면에 다시 넣은 것으로 보입니다.");
  if (closed) warn(`마감된 공모전 ${closed}건이 데이터에 남아 있습니다(화면 노출 0건 · 정리 대상): ${closedNames.join(", ")}`);
  if (!open) warn("접수 기간이 남은 공모전이 0건입니다. 새 모집 공고를 확인해 채워 넣으세요.");
  else if (always + open < 8) warn(`지금 참여할 수 있는 공모전·활동이 ${always + open}건뿐입니다(상시 ${always} · 접수 중 ${open}).`);

  // 2028학년도 일정
  const b28 = (indexHtml.match(/B28\(/g) || []).length;
  const has2028Text = indexHtml.includes("2028학년도 수시모집 원서접수");
  result.data.schedule2028 = { count: b28, hasKeyEntry: has2028Text };
  if (b28 < 5) critical(`2028학년도 일정이 ${b28}건뿐입니다. B28( 등록이 빠졌는지 확인하세요.`);
  if (!has2028Text) warn("2028학년도 수시 원서접수 일정 항목을 찾지 못했습니다.");
}

/* -------------------------------- 3-2. 6~7단계: 입학처 공식 입결·전공심화·분리 자료 */

/**
 * 입결 기준(2026-12-05~): 각 대학 입학처가 직접 공개한 자료만 data/entry-results.json에 담고,
 * 수치를 옮기지 않은 대학은 data/entry-links.json의 공식 페이지로 연결합니다.
 * 옛 data/adm-rows.json(어디가 표를 옮겨 담던 자료)은 화면에서 쓰지 않습니다.
 */
function entryStats(er) {
  const unis = er && Array.isArray(er.universities) ? er.universities : [];
  const rows = [];
  for (const u of unis) for (const r of (Array.isArray(u.rows) ? u.rows : [])) rows.push({ ...r, univ: u.univ, year: r.year || u.year });
  const withYear = (y) => rows.filter((r) => String(r.year || "").includes(y)).length;
  return {
    unis: unis.length,
    rows: rows.length,
    rows2025: withYear("2025"),
    rows2026: withYear("2026"),
    univsWithRows: new Set(rows.map((r) => r.univ)).size,
    noMetric: rows.filter((r) => r.c50 == null && r.c70 == null && r.c75 == null && r.avg == null).length,
    metaRows: er?._meta?.rows ?? null,
    metaUnis: er?._meta?.universities ?? null,
    list: unis,
  };
}

async function loadCoreData() {
  const out = {};
  for (const [key, p, soft] of [
    ["ud", "/data/uni-depts.json"],
    ["p7", "/data/deep-programs.json"],
    ["er", "/data/entry-results.json"],
    ["el", "/data/entry-links.json"],
    ["src", "/data/sources.json", true],
  ]) {
    const r = await text(BASE + p);
    if (r.status !== 200) {
      soft ? warn(`${p} 를 받지 못했습니다(출처 정보).`) : critical(`${p} 를 받지 못했습니다(${r.status || r.error}).`);
      out[key] = null;
      continue;
    }
    try {
      out[key] = JSON.parse(r.body);
      out[key + "Bytes"] = Buffer.byteLength(r.body, "utf-8");
    } catch (e) {
      critical(`${p} JSON 문법 오류: ${e.message}`);
      out[key] = null;
    }
  }
  return out;
}

function checkPhase6(indexHtml, termsHtml, core) {
  const p6 = {};
  const es = entryStats(core.er);
  const links = core.el && core.el.links ? core.el.links : {};
  p6.entryUnivs = es.unis;
  p6.entryRows = es.rows;
  p6.entryUnivsWithRows = es.univsWithRows;
  p6.entryRows2025 = es.rows2025;
  p6.entryRows2026 = es.rows2026;
  p6.entryNoMetric = es.noMetric;
  p6.entryLinks = Object.keys(links).length;
  p6.entryNoLink = es.list.filter((u) => !links[u.univ]).map((u) => u.univ);
  p6.entryNoPage = es.list.filter((u) => !/^https:\/\//.test(String(u.result_page || ""))).map((u) => u.univ);
  p6.entryBadChecked = es.list.filter((u) => !/^\d{4}-\d{2}-\d{2}$/.test(String(u.checked || ""))).map((u) => u.univ);

  let p6Univs = 0;
  if (core.p7) p6Univs = Object.keys(core.p7).length;
  p6.p7Univs = p6Univs;
  p6.p7 = p6.p7Univs > 0;
  p6.deep7 = /function deep7\(e\)/.test(indexHtml) && indexHtml.includes("확인 항목 7가지");
  p6.pcolSrc = /procollege\.kr/.test(indexHtml);
  p6.logoLegal = /외부 대학 로고 이미지[를을]?\s*(사용하지|쓰지)/.test(indexHtml);
  p6.logoNoImage = /외부 대학 로고 이미지를 쓰지 않습니다/.test(termsHtml || "");
  p6.termsRights = /id="rights"/.test(termsHtml || "") && indexHtml.includes("terms.html#rights");
  result.data.phase6 = p6;

  if (!p6.entryRows) critical("입학처 공식 입결(data/entry-results.json의 universities[].rows)을 찾지 못했습니다.");
  else if (p6.entryUnivs < 24 || p6.entryRows < 1878)
    warn(`입학처 공식 입결이 ${p6.entryUnivs}곳 ${p6.entryRows}건입니다(기준 24곳 1,878건).`);
  if (!p6.entryLinks) critical("입학처 입결 링크(data/entry-links.json의 links)를 찾지 못했습니다.");
  else if (p6.entryNoLink.length)
    warn(`입결 대학 중 입학처 공식 페이지 링크가 없는 곳: ${p6.entryNoLink.join(", ")}`);
  if (p6.entryNoPage.length)
    critical(`입결 대학의 원문 주소(result_page)가 https가 아닙니다: ${p6.entryNoPage.join(", ")}`);
  if (p6.entryBadChecked.length)
    warn(`입결 확인일(checked)이 YYYY-MM-DD가 아닌 대학: ${p6.entryBadChecked.join(", ")}`);
  if (es.metaRows != null && es.metaRows !== p6.entryRows)
    warn(`entry-results _meta.rows=${es.metaRows} 이지만 실제 ${p6.entryRows}행입니다.`);
  if (es.metaUnis != null && es.metaUnis !== p6.entryUnivs)
    warn(`entry-results _meta.universities=${es.metaUnis} 이지만 실제 ${p6.entryUnivs}곳입니다.`);
  if (!p6.deep7) critical("전문대학 전공심화 확인 항목(deep7·7가지)이 빠졌습니다.");
  if (!p6.p7) critical("전공심화 모집단위 자료(data/deep-programs.json)가 없습니다.");
  else if (p6.p7Univs < 18) warn(`전공심화 모집단위 자료가 ${p6.p7Univs}곳뿐입니다(전문대 20곳 기준).`);
  if (!p6.logoLegal) critical("푸터에 대학 로고 이미지 미사용 고지가 없습니다.");
  if (!p6.logoNoImage) warn("이용약관에 대학 로고 이미지 미사용 안내가 없습니다.");
  if (!p6.termsRights) warn("이용약관 자료 출처·저작권 항목(terms.html#rights)을 확인하세요.");
}

/* ---------------------------------------- 3-3. 7단계: 자료 분리·미수록 대학 보강 */

function checkPhase7(indexHtml, privacyHtml, swText, core) {
  const p7 = {};
  const es = entryStats(core.er);
  p7.files = {
    ud: !!core.ud, p7: !!core.p7, entry: !!core.er, links: !!core.el,
    bytes: { ud: core.udBytes || 0, p7: core.p7Bytes || 0, entry: core.erBytes || 0, links: core.elBytes || 0 },
  };
  p7.htmlKB = Math.round([...indexHtml].length / 1024);

  if (core.ud) {
    p7.udUnivs = Object.keys(core.ud).length;
    p7.udDepts = Object.keys(core.ud).reduce((n, k) => n + String(core.ud[k]).split("|").length, 0);
  } else {
    p7.udUnivs = 0;
    p7.udDepts = 0;
  }
  p7.entryRows = es.rows;
  p7.entryUnivs = es.unis;
  p7.entryUnivsWithRows = es.univsWithRows;
  p7.entryRows2025 = es.rows2025;
  p7.entryRows2026 = es.rows2026;
  p7.entryUI = /function buildEntry\(/.test(indexHtml) && /function buildEntryLinks\(/.test(indexHtml);
  p7.lazy = /async function loadCore\(/.test(indexHtml) && /data\/entry-results\.json/.test(indexHtml) && /data\/entry-links\.json/.test(indexHtml);
  p7.legacyAdm = /data\/adm-rows\.json/.test(indexHtml);
  p7.privacyRights = /terms\.html#rights/.test(privacyHtml || "");
  p7.weddingKeyword = indexHtml.includes("웨딩");
  p7.swVersion = (swText?.match(/const\s+V\s*=\s*["']([^"']+)["']/) || [])[1] || "";
  p7.swHasData = /data\/entry-results\.json/.test(swText || "") && /data\/entry-links\.json/.test(swText || "");
  result.data.phase7 = p7;

  if (!p7.files.ud || !p7.files.p7 || !p7.files.entry || !p7.files.links)
    critical("data/ 자료 파일 네 개 중 받지 못한 것이 있습니다(설치학과·전공심화·입결·입결 링크).");
  if (!p7.lazy) critical("index.html이 자료를 data/에서 불러오지 않습니다(7단계 분리 누락).");
  if (!p7.entryUI) critical("index.html에 입결 화면 생성 코드(buildEntry·buildEntryLinks)가 없습니다.");
  if (p7.legacyAdm) warn("index.html이 옛 입결 파일(data/adm-rows.json)을 아직 부릅니다(새 기준 아님).");
  if (p7.htmlKB > 700) warn(`index.html이 ${p7.htmlKB}KB입니다. 자료 분리가 되지 않았을 수 있습니다.`);
  if (p7.udUnivs < 160) warn(`설치학과 자료가 ${p7.udUnivs}곳뿐입니다(기대 162곳).`);
  if (p7.udDepts < 7300) warn(`설치학과 수가 ${p7.udDepts}개입니다(기대 7,373개).`);
  if (p7.entryRows < 1878) warn(`입학처 공식 입결이 ${p7.entryRows}건입니다(기준 1,878건).`);
  if (p7.entryUnivs < 24) warn(`입학처 공식 입결 대학이 ${p7.entryUnivs}곳입니다(기준 24곳).`);
  if (p7.entryUnivsWithRows < p7.entryUnivs) warn(`입결 행이 없는 입결 대학이 ${p7.entryUnivs - p7.entryUnivsWithRows}곳 있습니다.`);
  if (EXPECTED_SW && p7.swVersion !== EXPECTED_SW) warn(`서비스워커 캐시 버전이 ${p7.swVersion || "확인 실패"}입니다(저장소 기대 ${EXPECTED_SW}).`);
  if (!p7.swHasData) warn("서비스워커가 data/ 입결 자료를 미리 저장하지 않습니다(오프라인에서 입결이 비어 보일 수 있음).");
  if (!p7.privacyRights) warn("privacy.html에 terms.html#rights 안내가 없습니다.");
  if (!p7.weddingKeyword) warn("실무 검색 키워드(예: 뷰티디자인과 웨딩)를 찾지 못했습니다.");
}


/* ------------------------------------- 3-5. 12단계: 학과 검색·수시 6장·전형 비교·출처 */
function checkPhase12(indexHtml, termsHtml, privacyHtml, swText, core) {
  const p = {};
  p.susi = /function susiPage\(/.test(indexHtml) && indexHtml.includes("참고용 시뮬레이션이며 실제 원서 접수 전");
  p.susiMax = /SUSI_MAX=6/.test(indexHtml);
  p.susiSync = /"rv","susi"/.test(indexHtml);
  p.uniSearch = /id="udq"/.test(indexHtml) && /function initUniSearch\(/.test(indexHtml);
  p.tsRows = /const TSROWS=/.test(indexHtml) && indexHtml.includes("교과 수능최저") && indexHtml.includes("반영교과 · 진로선택");
  p.sources = /function sourcesPage\(/.test(indexHtml) && !!(core.src && (core.src.sources || []).length >= 8);
  p.sourcesHash = /#\/sources/.test(indexHtml);
  p.kogl = /kogl\.or\.kr/.test(indexHtml);
  p.termsKogl = /id="rights"/.test(termsHtml || "") && /공공누리/.test(termsHtml || "") && /이용 조건/.test(termsHtml || "");
  p.termsInquiry = /(대입정보포털|어디가)[\s\S]{0,600}문의/.test(termsHtml || "");
  p.privacyKogl = /공공누리/.test(privacyHtml || "");
  p.sw = (swText.match(/const V = "([^"]+)"/) || [])[1] || "";
  p.swSources = /data\/sources\.json/.test(swText || "");
  result.data.phase12 = p;

  if (!p.susi) critical("수시 6장 화면(안내 문구 포함)을 찾지 못했습니다.");
  if (!p.susiMax) critical("수시 6장 상한(SUSI_MAX=6)이 없습니다.");
  if (!p.uniSearch) critical("대학 상세 설치학과 검색(udq)이 없습니다.");
  if (!p.tsRows) critical("대학 비교의 전형 조건 행(TSROWS)이 없습니다.");
  if (!p.sources) critical("자료 출처 화면 또는 data/sources.json이 없습니다.");
  if (!p.termsKogl) critical("이용약관 자료 출처 항목에 공공누리·이용 조건 안내가 없습니다.");
  if (!p.susiSync) warn("수시 카드가 계정 저장(user_saved_data) 목록에 들어 있지 않습니다.");
  if (!p.sourcesHash) warn("#/sources 링크를 화면에서 찾지 못했습니다.");
  if (!p.kogl) warn("공공누리 안내 링크(kogl.or.kr)가 없습니다.");
  if (!p.termsInquiry) warn("이용약관에 어디가·전문대학포털 이용 조건 문의 안내가 없습니다.");
  if (!p.privacyKogl) warn("privacy.html에 공공누리 표기가 없습니다.");
  if (EXPECTED_SW && p.sw !== EXPECTED_SW) warn(`서비스워커 캐시 버전이 ${p.sw || "확인 실패"}입니다(저장소 기대 ${EXPECTED_SW}).`);
  if (!p.swSources) warn("서비스워커가 data/sources.json을 미리 저장하지 않습니다.");
}

/* -------------------------------------------------- 4. 입학처 공지 모니터링 */

/**
 * 대학별 파서. parse(html) → [{title, date, url}]
 * 사이트 구조가 바뀌면 해당 항목의 parse만 고치면 됩니다.
 */
const SOURCES = [
  {
    id: "uos",
    name: "서울시립대",
    url: "https://admission.uos.ac.kr/admissionNew/noticeBoard/list.do?list_id=OB1&menuid=2002004001000000000",
    encoding: "utf-8",
    parse(html) {
      const out = [];
      for (const c of html.split(/<li[^>]*>/).slice(1)) {
        const t = c.match(/<p class="bbsTitle">([\s\S]*?)<\/p>/);
        if (!t) continue;
        const title = stripTags(t[1]);
        if (!title) continue;
        const date = normDate((c.match(/<span class="date">\s*([\d.\-]+)\s*<\/span>/) || [])[1] || "");
        const seq = (c.match(/fnView\('\d+',\s*'(\d+)'\)/) || [])[1];
        out.push({
          title,
          date,
          url: seq
            ? `https://admission.uos.ac.kr/admissionNew/noticeBoard/view.do?seq=${seq}&list_id=OB1&sort=1&menuid=2002004001000000000`
            : "",
        });
      }
      return out;
    },
  },
  {
    id: "khu",
    name: "경희대",
    url: "https://iphak.khu.ac.kr/submenu.do?board_seq=16712&categoryid=0&menuurl=RnNfVbLHUGrJz9kJgEyRDQ%3D%3D",
    encoding: "utf-8",
    parse(html) {
      const out = [];
      for (const c of html.split(/<li[^>]*>/).slice(1)) {
        const t = c.match(/<p class="bbsTitle">([\s\S]*?)<\/p>/);
        if (!t) continue;
        const title = stripTags(t[1]);
        if (!title) continue;
        const date = normDate((c.match(/<span class="date">\s*([\d.\-]+)\s*<\/span>/) || [])[1] || "");
        out.push({ title, date, url: "" });
      }
      return out;
    },
  },
  {
    id: "dgu",
    name: "동국대",
    url: "https://ipsi.dongguk.edu/admission/html/rolling/notice.asp",
    encoding: "euc-kr",
    parse(html) {
      const out = [];
      for (const c of html.split(/<td class="subject">/).slice(1)) {
        const t = c.match(/<dt>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/);
        if (!t) continue;
        const title = stripTags(t[1]);
        if (!title) continue;
        const date = normDate((c.match(/작성일\s*:\s*([\d.\-]+)/) || [])[1] || "");
        const idx = (c.match(/viewData\('(\d+)'\)/) || [])[1];
        out.push({
          title,
          date,
          url: idx ? `https://ipsi.dongguk.edu/admission/html/rolling/noticeView.asp?BOARD_IDX=${idx}` : "",
        });
      }
      return out;
    },
  },
  {
    id: "kmu",
    name: "국민대",
    url: "https://admission.kookmin.ac.kr/nonschedule/notice.php",
    encoding: "utf-8",
    parse(html) {
      const out = [];
      for (const c of html.split(/<td class="ta_l">/).slice(1)) {
        const t = c.match(/<a href="([^"]*ctype=view[^"]*)"\s*>([\s\S]*?)<\/a>/);
        if (!t) continue;
        const title = stripTags(t[2]);
        if (!title) continue;
        const date = normDate((c.match(/작성일\s*:\s*([\d.\-]+)/) || [])[1] || "");
        const href = t[1].startsWith("http")
          ? t[1]
          : `https://admission.kookmin.ac.kr/nonschedule/${t[1].replace(/^\.?\//, "")}`;
        out.push({ title, date, url: href });
      }
      return out;
    },
  },
];

async function checkNotices() {
  let state = {};
  if (STATE_PATH && existsSync(STATE_PATH)) {
    try {
      state = JSON.parse(await readFile(STATE_PATH, "utf-8"));
    } catch {
      state = {};
    }
  }

  for (const s of SOURCES) {
    const entry = { id: s.id, name: s.name, url: s.url, ok: false, status: 0, titles: [], error: null, newTitles: [] };
    const r = await text(s.url, { encoding: s.encoding, timeout: 25000 });
    entry.status = r.status;
    if (r.status !== 200) {
      entry.error = r.error || `응답 ${r.status}`;
      warn(`${s.name} 입학처 공지에 접속하지 못했습니다(${entry.error}).`);
      result.notices.push(entry);
      continue;
    }
    try {
      let items = s.parse(r.body);
      items = items.filter((i) => i.title && i.title.length > 3);
      if (!items.length) {
        entry.error = "공지 항목을 찾지 못했습니다(페이지 구조 변경 가능)";
        warn(`${s.name} 입학처 페이지에서 공지 제목을 찾지 못했습니다. 파서를 확인하세요.`);
      } else {
        items.sort((a, b) => (b.date || "").localeCompare(a.date || ""));
        entry.titles = items.slice(0, 3);
        entry.totalFound = items.length;
        entry.ok = true;
        // 처음 보는 대학은 지금 목록을 기준선으로 삼는다(전부 새 공지로 보고하지 않음).
        const hasPrev = Array.isArray(state[s.id]?.titles) && state[s.id].titles.length > 0;
        const prev = hasPrev ? state[s.id].titles : [];
        entry.newTitles = hasPrev
          ? entry.titles.filter((t) => !prev.some((p) => p.title === t.title)).map((t) => t.title)
          : [];
        state[s.id] = {
          titles: items.slice(0, 12).map((t) => ({ title: t.title, date: t.date })),
          checkedAt: new Date().toISOString(),
        };
      }
    } catch (e) {
      entry.error = String(e?.message || e);
      warn(`${s.name} 입학처 공지 해석 오류: ${entry.error}`);
    }
    result.notices.push(entry);
  }

  if (STATE_PATH) {
    try {
      await writeFile(STATE_PATH, JSON.stringify(state, null, 2) + "\n", "utf-8");
    } catch (e) {
      warn(`상태 파일을 쓰지 못했습니다: ${e.message}`);
    }
  }
}

/* --------------------------------------------------------------------- main */

function printSummary() {
  const line = (s = "") => console.log(s);
  line(`NEXORA 점검 · ${result.checkedAt.replace("T", " ").slice(0, 19)} UTC · ${BASE}`);
  line("");

  const okHttp = result.http.filter((h) => h.ok).length;
  line(`[서비스] ${okHttp}/${result.http.length} 정상`);
  for (const h of result.http.filter((x) => !x.ok)) {
    line(`  ✗ ${h.name} ${h.path} — ${h.status || "실패"}${h.error ? ` (${h.error})` : ""}`);
  }
  const b = result.blocked || [];
  if (b.length) {
    line(`[배포 차단] ${b.filter((x) => x.ok).length}/${b.length} 차단됨(404)`);
    for (const x of b.filter((x) => !x.ok)) line(`  ✗ ${x.name} ${x.path} — 응답 ${x.status || "없음"} (내려받힘)`);
  }

  const s = result.seo || {};
  line(
    `[SEO] canonical ${s.canonical === BASE + "/" ? "정상" : "확인 필요"} · 설명 ${s.descriptionLength || 0}자 · 구조화 데이터 ${
      (s.jsonLd || []).join(", ") || "없음"
    }`
  );
  line(
    `  sitemap ${s.sitemap?.count || 0}개 URL · 가장 이른 lastmod ${s.sitemap?.oldestLastmod || "-"} · robots archive 차단 ${
      s.robots?.archiveDisallowed ? "적용" : "미적용"
    }`
  );
  line(
    `  서비스워커 ${s.serviceWorker?.version || "확인 실패"} · og:image ${s.ogImage ? (s.ogImage.status === 200 ? "정상" : `응답 ${s.ogImage.status}`) : "없음"}`
  );

  const l = result.logos;
  line(`[데이터] 외부 대학 로고 참조 ${l.referenced}건${l.referenced ? "" : " · 텍스트 배지 전용"}${l.broken.length ? ` · 깨짐 ${l.broken.length}` : ""}`);
  const c = result.data.contests || {};
  if (c.total) {
    line(
      `  공모전·대외활동 ${c.total}건 = 화면 노출 ${c.visible}건(상시 ${c.always} · 접수 중 ${c.open}) + 마감 ${c.closed}건(노출 0건)`
    );
    for (const x of c.soon || []) line(`    · ${x.name} (${x.start}~${x.end})`);
  }
  line(`  2028학년도 일정 ${result.data.schedule2028?.count ?? 0}건`);
  const p7 = result.data.phase7;
  if (p7) {
    line(
      `  [7단계] index.html ${p7.htmlKB}KB · 설치학과 ${p7.udUnivs}곳 ${p7.udDepts.toLocaleString()}개 · 입학처 공식 입결 ${p7.entryRows.toLocaleString()}건/${p7.entryUnivs}곳(2025학년도 ${p7.entryRows2025}건) · 지연 로딩 ${p7.lazy ? "적용" : "누락"}`
    );
    line(`    자료 파일 ${Math.round((p7.files.bytes.ud + p7.files.bytes.p7 + p7.files.bytes.entry + p7.files.bytes.links) / 1024)}KB · 서비스워커 ${p7.swVersion || "-"} · privacy 저작권 안내 ${p7.privacyRights ? "적용" : "누락"}`);
  }
  const p12 = result.data.phase12;
  if (p12) {
    line(`  [12단계] 학과 검색 ${p12.uniSearch ? "적용" : "누락"} · 수시 6장 ${p12.susi ? "적용" : "누락"}(${p12.susiSync ? "계정 저장 포함" : "로컬만"}) · 전형 비교 ${p12.tsRows ? "적용" : "누락"} · 출처 화면 ${p12.sources ? "적용" : "누락"} · 공공누리 ${p12.termsKogl ? "약관 반영" : "누락"} · 서비스워커 ${p12.sw || "-"}`);
  }
  const p13 = result.data.phase13;
  if (p13) {
    line(`  [13단계] 사업자 정보 ${p13.script ? "연결" : "누락"} · 푸터 ${p13.line ? "적용" : "누락"} · 유료 안내 ${p13.billing ? "미판매 고지" : "누락"} · 상태 ${p13.active ? "등록" : "미등록(정상)"} · 화면 사업자번호 ${p13.nums}건`);
  }
  const p6 = result.data.phase6;
  if (p6) {
    line(
      `  [입결] 입학처 공식 ${p6.entryUnivs}곳 ${p6.entryRows.toLocaleString()}건(2025학년도 ${p6.entryRows2025} · 2026학년도 ${p6.entryRows2026}) · 입학처 링크 ${p6.entryLinks}곳 · 전공심화 모집단위 ${p6.p7Univs}곳 · 7항목 ${p6.deep7 ? "적용" : "누락"} · 로고 고지 ${p6.logoLegal ? "적용" : "누락"}`
    );
  }

  line("");
  line("[입학처 공지]");
  for (const n of result.notices) {
    if (n.ok) {
      line(`  ${n.name} ${n.totalFound}건 확인${n.newTitles.length ? ` · 새 공지 ${n.newTitles.length}건` : ""}`);
      for (const t of n.titles) line(`    · ${t.date || "날짜 없음"} ${t.title}`);
    } else {
      line(`  ${n.name} 접속·해석 실패 — ${n.error}`);
    }
  }

  line("");
  if (result.critical.length) {
    line(`치명적 문제 ${result.critical.length}건`);
    for (const m of result.critical) line(`  ✗ ${m}`);
  }
  if (result.warnings.length) {
    line(`확인 필요 ${result.warnings.length}건`);
    for (const m of result.warnings) line(`  · ${m}`);
  }
  if (!result.critical.length && !result.warnings.length) line("문제 없음.");
}

/* ---------------------------------------------- 3-6. 13단계: 사업자 정보 표시 */
function checkPhase13(home, terms, privacy, billing, swText, bizJs) {
  const p = {};
  p.script = /biz-info\.js/.test(home) && /biz-info\.js/.test(terms) && /biz-info\.js/.test(privacy) && /biz-info\.js/.test(billing);
  p.line = /NEXORA_BIZ\.line\(\)/.test(home);
  p.full = /NEXORA_BIZ\.full\(\)/.test(home) && /data-biz="full"/.test(terms) && /data-biz="full"/.test(billing);
  p.billing = /지금은 유료 서비스를 판매하지 않습니다/.test(billing);
  p.billingTerms = /청약철회/.test(billing) && /자동으로 갱신|자동갱신/.test(billing) && /미성년자/.test(billing) && /해지/.test(billing);
  p.termsLink = /billing-terms\.html/.test(terms);
  p.noindex = /<meta name="robots" content="noindex/.test(billing);
  p.sw = /biz-info\.js/.test(swText) && /billing-terms\.html/.test(swText);
  p.active = /active:\s*true/.test(bizJs);
  p.dummy = /000-00-00000/.test(home + terms + privacy + billing + bizJs);
  const nums = (home + terms + billing).match(/\d{3}-\d{2}-\d{5}/g) || [];
  p.nums = nums.length;
  result.data.phase13 = p;
  if (!p.script) critical("사업자 정보 모듈(biz-info.js)이 4개 화면에 연결되어 있지 않습니다.");
  if (!p.line) critical("홈 푸터에 사업자 정보 한 줄(NEXORA_BIZ.line)이 없습니다.");
  if (!p.full) critical("서비스 안내·약관·유료 안내에 사업자 정보 표(data-biz)가 없습니다.");
  if (!p.billing) critical("유료 서비스 안내 페이지에 미판매 고지가 없습니다.");
  if (!p.billingTerms) warn("유료 서비스 안내에 청약철회·자동갱신·해지·미성년자 조항이 모두 있지 않습니다.");
  if (!p.termsLink) warn("이용약관에서 유료 서비스 안내로 연결되지 않습니다.");
  if (!p.noindex) warn("유료 서비스 안내에 noindex가 없습니다(판매 개시 전 검색 노출).");
  if (!p.sw) warn("서비스워커가 biz-info.js·billing-terms.html을 미리 저장하지 않습니다.");
  if (p.dummy) critical("사업자 정보 자리표시자(000-00-00000)가 화면에 남아 있습니다.");
  if (!p.active && p.nums) critical(`미등록 상태인데 사업자등록번호 형식(${p.nums}건)이 화면에 있습니다.`);
}

(async () => {
  try {
    await checkHttp();
    await checkBlocked();
    const home = await text(`${BASE}/`);
    if (home.status !== 200) critical(`홈 페이지 본문을 받지 못했습니다(${home.status || home.error}).`);
    await checkSeo(home.body || "");
    await checkLogos(home.body || "");
    await checkData(home.body || "");
    const terms = await text(`${BASE}/terms.html`);
    const privacy = await text(`${BASE}/privacy.html`);
    const swFile = await text(`${BASE}/sw.js`);
    const core = await loadCoreData();
    await checkPhase6(home.body || "", terms.status === 200 ? terms.body : "", core);
    checkPhase7(home.body || "", privacy.status === 200 ? privacy.body : "", swFile.body || "", core);
    checkPhase12(home.body || "", terms.status === 200 ? terms.body : "", privacy.status === 200 ? privacy.body : "", swFile.body || "", core);
    const billing = await text(`${BASE}/billing-terms.html`);
    const bizJs = await text(`${BASE}/biz-info.js`);
    if (billing.status !== 200) critical(`유료 서비스 안내 페이지를 받지 못했습니다(${billing.status || billing.error}).`);
    if (bizJs.status !== 200) critical(`사업자 정보 모듈을 받지 못했습니다(${bizJs.status || bizJs.error}).`);
    checkPhase13(home.body || "", terms.status === 200 ? terms.body : "", privacy.status === 200 ? privacy.body : "", billing.body || "", swFile.body || "", bizJs.body || "");
    await checkNotices();

    result.exitCode = result.critical.length ? 1 : 0;
    printSummary();
    if (JSON_OUT) {
      await writeFile(JSON_OUT, JSON.stringify(result, null, 2) + "\n", "utf-8");
      console.log(`\nJSON 저장: ${JSON_OUT}`);
    }
    process.exit(result.exitCode);
  } catch (e) {
    console.error("점검 스크립트 오류:", e);
    process.exit(2);
  }
})();
