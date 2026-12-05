#!/usr/bin/env node
/**
 * NEXORA 정적 SEO 페이지 생성기
 *
 * 해시 라우팅(#/d/...)은 검색엔진이 별도 문서로 보지 않습니다. 이 스크립트는
 * 대학·학과마다 고유 URL과 고유 제목·설명·본문을 가진 정적 HTML을 만들어
 * 검색 결과에서 각각 노출될 수 있게 합니다.
 *
 *   node scripts/build-seo.mjs            페이지 생성(또는 갱신)
 *   node scripts/build-seo.mjs --check    저장소의 페이지가 자료와 일치하는지 검사(다르면 종료 코드 1)
 *
 * 만드는 것
 *   university/{slug}/index.html   대학 169곳 — 설치학과 전체 목록 + 공시 경쟁률·입학처 공식 입시결과
 *   department/{slug}/index.html   학과 페이지 — 개설 대학 목록 + 학과 정보 + 대학별 입시결과
 *   university/index.html          대학 전체 목록(크롤 허브)
 *   department/index.html          학과 전체 목록(크롤 허브)
 *   sitemap.xml                    위 페이지 전체 + 홈·약관·개인정보
 *
 * 원칙
 *   - 없는 정보는 만들지 않습니다. 값이 없으면 '확인 필요' 또는 항목을 뺍니다.
 *   - 페이지 본문은 자료(data/*.json)에서만 나옵니다. 검색어만 다른 중복 페이지를 만들지 않도록
 *     학과 페이지는 '학과 상세 정보가 있는 학과'와 '10개 이상 대학에 설치된 학과'만 만듭니다.
 */
import { readFile, writeFile, mkdir, rm, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASE = "https://nexora-blue-eight.vercel.app";
const CHECK = process.argv.includes("--check");
const TODAY = "2026-12-05";

/* --------------------------------------------------------------- 자료 읽기 */

const readJSON = async (p) => JSON.parse(await readFile(path.join(ROOT, p), "utf8"));
const uniDepts = await readJSON("data/uni-depts.json");
const entryRaw = await readJSON("data/entry-results.json");
const entryLinks = (await readJSON("data/entry-links.json")).links || {};
const meta = await readJSON("data/seo-meta.json");
const rights = await readJSON("data/rights.json");
const deptPublic = await readJSON("data/dept-public.json").catch(() => ({ depts: {} }));
const DK = (s) => String(s || "").replace(/\([^)]*\)/g, "").replace(/\s/g, "").replace(/[·・ㆍ∙]/g, "");
const dpubOf = (name) => (deptPublic.depts || {})[DK(name)] || null;
const psIndex = await readJSON("data/pubstats/index.json");
const psByUniv = new Map();
for (const s of psIndex.schools || []) {
  try { psByUniv.set(s.n, JSON.parse(await readFile(path.join(ROOT, "data/pubstats", s.file), "utf8"))); }
  catch (e) { psByUniv.set(s.n, null); }
}

const ITG = { gn: "4년제 일반대학", edu: "교육대학", col: "전문대학", sp: "특성화·사이버·방통대학" };
const SUBS = { sci: "과학기술원", spc: "특수목적대학", cyb: "사이버대학", bct: "방송통신대학", ind: "산업대학" };
const SUB_OF = {
  KAIST: "sci", DGIST: "sci", GIST: "sci", UNIST: "sci",
  한국교원대학교: "spc", 한국체육대학교: "spc",
  사이버대학: "cyb",
  한국방송통신대학교: "bct",
  한국공학대학교: "ind",
};

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ------------------------------------------------------- 한글 로마자 표기 */

const CHO = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const JUNG = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const JONG = ["", "k", "k", "k", "n", "n", "n", "t", "l", "l", "l", "l", "l", "l", "l", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];

function romanize(text) {
  let out = "";
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const i = code - 0xac00;
      const cho = Math.floor(i / 588);
      const jung = Math.floor((i % 588) / 28);
      const jong = i % 28;
      out += CHO[cho] + JUNG[jung] + JONG[jong];
    } else {
      out += ch;
    }
  }
  return out;
}

function slugify(text) {
  return romanize(String(text))
    .toLowerCase()
    .replace(/[()[\],./·・:;'"’`]/g, " ")
    .replace(/[^a-z0-9\s-]/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

/* 영문 대학명이 있으면 그대로(문서 예시 /university/seoul-national-university 와 일치),
   없으면 한글 이름에서 '대학교·대학·전문대학'을 떼고 로마자로 적은 뒤 유형을 붙입니다.
   예: 아주대학교 → aju-university, 인하공업전문대학 → inhagongeop-college */
const TYPE_SLUG = { gn: "university", edu: "university", col: "college", sp: "university" };
function uniSlug(u) {
  if (u.eng) return slugify(u.eng);
  const base = String(u.n).replace(/(전문대학|대학교|대학)$/u, "") || u.n;
  return `${slugify(base)}-${TYPE_SLUG[u.it] || "university"}`;
}
function deptSlug(name) {
  // '학과'는 '과'만 떼어 '반도체공학과 → 반도체공학'처럼 학과명의 '학'을 남깁니다.
  const stem = String(name).replace(/(학부|전공)$/u, "").replace(/과$/u, "");
  return slugify(stem || name);
}

/* --------------------------------------------------------------- 자료 정리 */

const unis = meta.unis.slice().sort((a, b) => a.n.localeCompare(b.n, "ko"));
const uniByName = new Map(unis.map((u) => [u.n, u]));

const deptList = (name) => {
  const raw = uniDepts[name];
  if (!raw) return [];
  return raw.split("|").filter(Boolean);
};

/* 입시결과 행: 각 대학 입학처가 공개한 자료에서 확인한 값만 씁니다.
   어디가·전문대학포털의 입결 표는 정적 페이지에도 옮겨 싣지 않습니다. */
const entryUnis = entryRaw.universities || [];
const entryByUniv = new Map();
for (const u of entryUnis) {
  const rows = (u.rows || []).map((r) => ({
    year: r.year || u.year,
    univ: u.univ,
    track: r.track,
    dept: r.dept,
    quota: r.quota ?? "",
    comp: r.comp ?? "",
    c50: r.c50 ?? null,
    c70: r.c70 ?? null,
    c75: r.c75 ?? null,
    avg: r.avg ?? null,
    date: u.checked,
    base2: r.unit || "등급",
    src: u.result_page || u.admsite,
    file: u.file_url || "",
    note: r.note || "",
    pv: false,
  }));
  entryByUniv.set(u.univ, { ...u, rows });
}
const admRows = [...entryByUniv.values()].flatMap((u) => u.rows);
const admByUniv = new Map([...entryByUniv.entries()].map(([n, u]) => [n, u.rows]));
const admByDept = new Map();
for (const r of admRows) {
  if (!admByDept.has(r.dept)) admByDept.set(r.dept, []);
  admByDept.get(r.dept).push(r);
}
for (const arr of [...admByUniv.values(), ...admByDept.values()]) {
  arr.sort((a, b) => b.year.localeCompare(a.year) || (a.c70 ?? a.avg ?? 99) - (b.c70 ?? b.avg ?? 99));
}
const cutOf = (r) => (r.c70 != null ? r.c70 : r.c75 != null ? r.c75 : r.avg);
const fmtCut = (v) => (v == null ? "–" : Number(v).toFixed(2));
const entryLinkOf = (name, admsite) => {
  const l = entryLinks[name];
  return l ? l.url : admsite || "";
};

/* 학과 페이지 대상: 학과 상세 정보가 있는 61개 + 10개 이상 대학에 설치된 학과 */
const uniHasDept = new Map();
for (const u of unis) {
  for (const d of new Set(deptList(u.n))) {
    if (!uniHasDept.has(d)) uniHasDept.set(d, []);
    uniHasDept.get(d).push(u.n);
  }
}
const detailNames = Object.keys(meta.deptDetails || {});
const deptPageNames = new Set(detailNames);
for (const [d, us] of uniHasDept) if (us.length >= 10) deptPageNames.add(d);

/* 슬러그: 충돌하면 -2, -3 … 결정적으로 붙입니다. */
const usedSlug = new Set();
function uniqueSlug(base, taken) {
  let s = base || "page";
  let i = 2;
  while (taken.has(s) || usedSlug.has(s)) s = `${base}-${i++}`;
  taken.add(s);
  usedSlug.add(s);
  return s;
}
const takenUni = new Set();
const uniPages = unis.map((u) => ({ ...u, slug: uniqueSlug(uniSlug(u), takenUni) }));
const takenDept = new Set();
const deptPages = [...deptPageNames]
  .sort((a, b) => a.localeCompare(b, "ko"))
  .map((n) => ({ n, slug: uniqueSlug(deptSlug(n), takenDept) }));
const deptSlugOf = new Map(deptPages.map((d) => [d.n, d.slug]));
const uniSlugOf = new Map(uniPages.map((u) => [u.n, u.slug]));

/* ------------------------------------------------------------------ 렌더링 */

const CSS = `:root{--ink-900:#0F172A;--ink-700:#334155;--ink-500:#64748B;--navy-800:#1E3A8A;--navy-600:#1D4ED8;--navy-50:#EFF6FF;--line:#E2E8F0;--surface:#FFFFFF;--bg:#F8FAFC;--accent:#B45309;--danger:#B91C1C;--success:#047857;--n:var(--navy-800);--b:var(--navy-600);--g:var(--bg);--sub:var(--ink-500);--ink:var(--ink-900)}
*{box-sizing:border-box}body{margin:0;background:var(--surface);color:var(--ink);font-size:16px;line-height:1.65;font-family:Pretendard,-apple-system,"Apple SD Gothic Neo","Malgun Gothic",system-ui,sans-serif;word-break:keep-all}
h1,h2,h3{line-height:1.3;letter-spacing:-.02em}
a{color:var(--b)}a:focus-visible{outline:2px solid var(--navy-600);outline-offset:2px}
header{border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--surface);z-index:5}.bar{max-width:960px;margin:0 auto;display:flex;gap:16px;align-items:center;padding:12px 16px;flex-wrap:wrap;min-height:60px}
.brand{display:inline-flex;align-items:center;gap:10px;font-weight:700;color:var(--ink-900);text-decoration:none;font-size:20px;letter-spacing:0}
.brand .mark{width:28px;height:28px;flex:none}@media (min-width:768px){.brand .mark{width:36px;height:36px}}
.bar nav{display:flex;gap:4px;font-size:14px;flex-wrap:wrap;margin-left:auto}.bar nav a{display:inline-flex;align-items:center;min-height:44px;padding:0 8px;text-decoration:none;color:var(--ink-700)}
main{max-width:960px;margin:0 auto;padding:28px 16px 64px}
.crumb{font-size:14px;color:var(--sub);margin:0 0 14px}.crumb a{color:var(--sub)}
h1{font-size:clamp(26px,4.5vw,36px);line-height:1.3;color:var(--ink-900);margin:0 0 10px;letter-spacing:-.02em}
h2{font-size:20px;color:var(--ink-900);margin:40px 0 10px;padding-top:12px;border-top:2px solid var(--navy-800)}
.lead{color:var(--sub);margin:0 0 22px;font-size:16px;max-width:68ch}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{border-bottom:1px solid var(--line);padding:10px 8px;text-align:left;vertical-align:top}
th{color:var(--sub);font-weight:600;background:var(--bg)}td.num{text-align:right;font-variant-numeric:tabular-nums}
.facts{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:0 0 8px}
.fact{background:var(--bg);padding:14px;border:1px solid var(--line);border-radius:12px}.fact small{display:block;color:var(--sub);font-size:14px}
.fact b{font-weight:600}
ul.depts{columns:2;column-gap:28px;margin:8px 0 0;padding-left:18px;font-size:14px}@media (max-width:640px){ul.depts{columns:1}}
ul.depts li{break-inside:avoid;margin:0 0 6px}ul.depts a{display:inline-flex;align-items:center;min-height:44px;text-decoration:none}
.cta{margin:28px 0 0;padding:18px;border:1px solid var(--line);border-left:4px solid var(--navy-800);border-radius:12px;display:flex;gap:14px;align-items:center;flex-wrap:wrap;justify-content:space-between}
.cta a.btn{background:var(--navy-800);color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:600;min-height:44px;display:inline-flex;align-items:center}
.note{font-size:14px;color:var(--sub);margin:10px 0 0}
footer{border-top:1px solid var(--line);background:var(--bg);font-size:14px;color:var(--sub)}
footer .in{max-width:960px;margin:0 auto;padding:24px 16px;display:flex;gap:18px;flex-wrap:wrap;justify-content:space-between}
footer a{color:var(--b);display:inline-flex;align-items:center;min-height:44px}
.skip{position:absolute;left:-999px}.skip:focus{left:8px;top:8px;background:#fff;padding:10px 14px;z-index:9;border:2px solid var(--navy-600);border-radius:8px}
.tag{font-size:14px;color:var(--sub);border:1px solid var(--line);background:#fff;padding:2px 8px;border-radius:6px;display:inline-block}
/* 화면 설정(앱과 같은 localStorage 키 nxs)을 정적 페이지에도 적용합니다. */
html[data-theme="dark"]{color-scheme:dark;--ink-900:#E9EEF8;--ink-700:#C9D4E5;--ink-500:#A2B1C7;--navy-800:#A9C6FF;--navy-600:#8FB4FF;--navy-50:#17233A;--line:#2A3850;--surface:#0D1524;--bg:#121C2C;--sub:#A2B1C7;--ink:#E9EEF8}
html[data-theme="dark"] .cta a.btn{background:#2B55C9;border-color:#2B55C9;color:#fff}
html[data-theme="dark"] .tag,html[data-theme="dark"] .skip:focus{background:var(--surface)}
html[data-fs="lg"] body{font-size:18.2px}
html[data-fs="sm"] body{font-size:15px}
/* 고대비·애니메이션 줄이기도 앱과 같은 설정을 따릅니다. (2026-12-04) */
html[data-contrast="high"]{--ink-900:#000;--ink-700:#151515;--ink-500:#333;--line:#6B7280;--navy-800:#0B2A6F;--navy-600:#0B2A6F;--navy-50:#EDF2FF;--sub:#333;--ink:#000}
html[data-theme="dark"][data-contrast="high"]{--ink-900:#fff;--ink-700:#F2F5FA;--ink-500:#E3E9F3;--line:#A9B6C9;--surface:#000;--bg:#000;--navy-800:#D6E3FF;--navy-600:#D6E3FF;--navy-50:#101C33;--sub:#E3E9F3;--ink:#fff}
html[data-contrast="high"] a{text-decoration:underline}
html[data-contrast="high"] .fact,html[data-contrast="high"] table th,html[data-contrast="high"] table td{border-color:#6B7280}
html[data-motion="reduce"] *,html[data-motion="reduce"] *::before,html[data-motion="reduce"] *::after{animation-duration:.001ms!important;transition-duration:.001ms!important;scroll-behavior:auto!important}`;

const head = ({ title, desc, canonical, extra = "", ogType = "website" }) => `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canonical)}">
<meta name="robots" content="index,follow">
<meta property="og:type" content="${ogType}">
<meta property="og:site_name" content="NEXORA">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${BASE}/og-cover.png?v=2">
<meta property="og:locale" content="ko_KR">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#1E3A8A">
<script>(function(){try{var p=JSON.parse(localStorage.getItem("nxs")||"{}")||{};var d=document.documentElement,os=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";var t=p.theme||"system";d.dataset.theme=(t==="system"?os:t);if(p.fs==="lg")d.dataset.fs="lg";if(p.fs==="sm")d.dataset.fs="sm";if(p.contrast)d.dataset.contrast="high";if(p.motion==="reduce"||(p.motion!=="full"&&matchMedia("(prefers-reduced-motion: reduce)").matches))d.dataset.motion="reduce";var m=document.querySelector('meta[name="theme-color"]');if(m&&d.dataset.theme==="dark")m.content="#0D1524";var mq=matchMedia("(prefers-color-scheme: dark)");var f=function(){if((p.theme||"system")==="system"){d.dataset.theme=mq.matches?"dark":"light";var mm=document.querySelector('meta[name="theme-color"]');if(mm)mm.content=mq.matches?"#0D1524":"#1E3A8A"}};mq.addEventListener?mq.addEventListener("change",f):mq.addListener&&mq.addListener(f);}catch(e){}})();</script>
<meta name="google-site-verification" content="xAG_Y2364TxoyR_XFgqvcp9zTZ5b_Nl07eL5n_SeZ4o">
<meta name="naver-site-verification" content="38adbbde680a30724ee60571d885cdea25185bda">
<link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<link rel="manifest" href="/manifest.webmanifest">
${extra}
<style>${CSS}</style>
</head>
<body>
<a class="skip" href="#main">본문 바로가기</a>
<header><div class="bar">
<a class="brand" href="/" aria-label="NEXORA 홈"><svg class="mark" width="40" height="40" viewBox="0 0 40 40" aria-hidden="true" focusable="false"><circle cx="20" cy="20" r="20" fill="#1E3A8A"/><path d="M12 27V13h3.4l7.2 9.6V13H26v14h-3.4l-7.2-9.6V27H12z" fill="#FFFFFF"/><path d="M20 8.5l6 2.2-6 2.2-6-2.2 6-2.2z" fill="#FFFFFF" opacity="0.9"/><circle cx="30.5" cy="10.5" r="1.6" fill="#B45309"/></svg><span>NEXORA</span></a>
<nav aria-label="주 메뉴"><a href="/university/">대학 찾기</a><a href="/department/">학과 탐색</a><a href="/#/analysis">진학 분석</a><a href="/#/admission">입시 정보</a><a href="/#/compare">대학 비교</a></nav>
</div></header>
<main id="main">`;

const foot = () => `<footer><div class="in">
<div><b>NEXORA</b> · 더 넓게, 더 깊게.<br>대학·학과·공시 정보를 공식 출처로 연결합니다.</div>
<div>자료 출처 · 각 대학 입학처 공식 입시결과, 교육부·대학정보공시센터 대학알리미 공시, 커리어넷<br>
정보 기준일 ${TODAY} · <a href="/privacy.html">개인정보 처리방침</a> · <a href="/terms.html">이용약관</a> · <a href="/data-rights/">자료 출처·이용 조건</a> · <a href="/#/about">서비스 안내</a><br>
대학 이름과 상표는 각 대학 소유이며 제휴 관계가 없습니다.</div>
</div></footer>
</body>
</html>
`;

const jsonld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;

function uniFacts(u) {
  const it = ITG[u.it] || (u.it ? "확인 필요" : "확인 필요");
  const sub = SUB_OF[u.n] ? SUBS[SUB_OF[u.n]] : "";
  const deps = deptList(u.n);
  const e = entryByUniv.get(u.n) || null;
  const adm = e ? e.rows : [];
  return { it: sub || it, deps, adm, entry: e };
}

function uniPage(u) {
  const { it, deps, adm, entry } = uniFacts(u);
  const canonical = `${BASE}/university/${u.slug}/`;
  const cutRows = adm.slice(0, 30);
  const years = [...new Set(adm.map((r) => r.year))].sort();
  const title = `${u.n} 설치학과 ${deps.length ? deps.length + "개" : ""}${adm.length ? ` · 입학처 공시 입시결과 ${adm.length}건` : ""} | NEXORA`;
  const ps = psByUniv.get(u.n) || null;
  const psSum = (ps && ps.sum && ps.sum["2026"]) || null;
  const psRows = ps ? ps.rows.filter((r) => r[2] === 2026).sort((a, b) => b[4] - a[4]).slice(0, 40) : [];
  const psBlock = psSum && psSum.depts
    ? `<h2>2026학년도 모집·지원·경쟁률·충원율 <i>공식 공시</i></h2>
<div class="facts">
<div class="fact"><small>2026 모집인원</small><b>${psSum.quota.toLocaleString()}명</b></div>
<div class="fact"><small>2026 지원자</small><b>${psSum.apps.toLocaleString()}명</b></div>
<div class="fact"><small>2026 경쟁률(지원자 합 ÷ 모집인원 합)</small><b>${psSum.rate == null ? "–" : psSum.rate + " : 1"}</b></div>
</div>
<div style="overflow-x:auto"><table>
<caption class="note" style="text-align:left;padding:0 0 8px">지원자 순으로 최대 40개 학과. 경쟁률·충원율은 원자료 값입니다.</caption>
<thead><tr><th scope="col">학과</th><th scope="col">단과대학</th><th scope="col" style="text-align:right">모집인원</th><th scope="col" style="text-align:right">지원자</th><th scope="col" style="text-align:right">경쟁률</th><th scope="col" style="text-align:right">충원율</th></tr></thead>
<tbody>${psRows.map((r) => `<tr><td>${esc(r[0])}</td><td>${esc(r[1] || "–")}</td><td class="num">${Number(r[3]).toLocaleString()}</td><td class="num">${Number(r[4]).toLocaleString()}</td><td class="num">${r[5] == null ? "–" : r[5]}</td><td class="num">${r[6] == null ? "–" : Math.round(r[6] * 10) / 10 + "%"}</td></tr>`).join("")}</tbody></table></div>
<p class="note">출처 · 교육부·한국대학교육협의회 대학정보공시센터 「신입생 충원 현황(학과별)」(공공데이터포털 15163924, 공공누리 제1유형·출처 표시). 정원내 모집인원·지원자 기준.</p>`
    : "";
  const desc = `${u.n}(${u.rg} · ${it})의 설치학과 ${deps.length}개와 2026학년도 공시 경쟁률${psSum && psSum.rate != null ? ` ${psSum.rate}대 1` : ""}${adm.length ? `, 각 대학 입학처가 공개한 입시결과 ${adm.length}건` : ""}을 정리했습니다. 확인한 수치만 표시하고, 나머지는 입학처 공식 페이지로 연결합니다.`;
  const ld = [
    {
      "@type": "CollegeOrUniversity",
      name: u.n,
      ...(u.eng ? { alternateName: u.eng } : {}),
      address: { "@type": "PostalAddress", addressRegion: u.rg, addressCountry: "KR" },
      url: canonical,
      ...(u.home ? { sameAs: [u.home] } : {}),
      ...(u.admsite ? { subjectOf: { "@type": "WebPage", url: u.admsite, name: `${u.n} 입학처` } } : {}),
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "NEXORA", item: `${BASE}/` },
        { "@type": "ListItem", position: 2, name: "대학 찾기", item: `${BASE}/university/` },
        { "@type": "ListItem", position: 3, name: u.n, item: canonical },
      ],
    },
  ];

  const deptItems = deps
    .map((d) => {
      const s = deptSlugOf.get(d);
      return s ? `<li><a href="/department/${s}/">${esc(d)}</a></li>` : `<li>${esc(d)}</li>`;
    })
    .join("");

  const link = entryLinkOf(u.n, u.admsite);
  const cutTable = cutRows.length
    ? `<div style="overflow-x:auto"><table>
<caption class="note" style="text-align:left;padding:0 0 8px">${esc(entry.note)}</caption>
<thead><tr><th scope="col">학년도</th><th scope="col">모집단위</th><th scope="col">전형</th><th scope="col" style="text-align:right">모집</th><th scope="col" style="text-align:right">경쟁률</th><th scope="col" style="text-align:right">최종등록자 평균</th><th scope="col" style="text-align:right">50%컷</th><th scope="col" style="text-align:right">70%컷</th></tr></thead>
<tbody>${cutRows
        .map(
          (r) => `<tr><td>${esc(r.year)}</td><td>${esc(r.dept)}</td><td>${esc(r.track)}</td><td class="num">${esc(r.quota || "–")}</td><td class="num">${r.comp !== "" ? esc(String(r.comp)) + " : 1" : "–"}</td><td class="num">${fmtCut(r.avg)}</td><td class="num">${fmtCut(r.c50)}</td><td class="num">${r.c70 != null ? fmtCut(r.c70) : r.c75 != null ? fmtCut(r.c75) + " (75%)" : "–"}</td></tr>`
        )
        .join("")}</tbody></table></div>
<p class="note">출처 · <a href="${esc(entry.result_page || entry.admsite)}" target="_blank" rel="noopener noreferrer nofollow">${esc(u.n)} 입학처</a>${entry.file_url ? ` · <a href="${esc(entry.file_url)}" target="_blank" rel="noopener noreferrer nofollow">원문 파일</a>` : ""} · 확인일 ${esc(entry.checked)}. 대학이 공개한 기준 학년도와 산출 방식이 달라 다른 대학·학년도와 단순 비교하지 마세요. – 는 대학이 공개하지 않았거나 이번에 옮기지 않은 값입니다.</p>`
    : `<div class="notice"><b>이 대학의 입결 수치는 아직 옮겨 싣지 않았습니다.</b><br>NEXORA는 각 대학 입학처가 공개한 자료에서 확인한 수치만 표시합니다. 그전까지는 위 공시 경쟁률·모집인원·충원율을 중심으로 보고, 아래 입학처 공식 페이지에서 직접 확인하세요.</div>
${link ? `<p><a class="btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer nofollow">${esc(u.n)} 입학처 입시결과 페이지</a></p>` : `<p class="note">입학처 주소를 확인하지 못했습니다. 검색으로 대학 입학처의 ‘입시결과’를 찾아 주세요.</p>`}`;

  return `${head({ title, desc, canonical, extra: jsonld({ "@context": "https://schema.org", "@graph": ld }) })}
<nav class="crumb" aria-label="위치"><a href="/">홈</a> › <a href="/university/">대학 찾기</a> › <span>${esc(u.n)}</span></nav>
<h1>${esc(u.n)} 설치학과${deps.length ? ` ${deps.length}개` : ""}</h1>
<p class="lead">${esc(u.rg)} · ${esc(it)}${u.kd ? ` · ${esc(u.kd)}` : ""}${adm.length ? ` · 입학처 공시 입시결과 ${adm.length}건(${years.map((y) => esc(y)).join("·")})` : ""}</p>
<div class="facts">
<div class="fact"><small>지역</small><b>${esc(u.rg)}</b></div>
<div class="fact"><small>대학 유형</small><b>${esc(it)}</b></div>
<div class="fact"><small>설립 구분</small><b>${esc(u.kd || "확인 필요")}</b></div>
<div class="fact"><small>설치학과</small><b>${deps.length ? deps.length + "개" : "확인 필요"}</b></div>
${u.home ? `<div class="fact"><small>대학 홈페이지</small><b><a href="${esc(u.home)}" target="_blank" rel="noopener noreferrer nofollow">${esc(u.home.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</a></b></div>` : ""}
${u.admsite ? `<div class="fact"><small>입학처</small><b><a href="${esc(u.admsite)}" target="_blank" rel="noopener noreferrer nofollow">입학처 바로가기</a></b></div>` : ""}
</div>
<div class="cta"><span>성적을 넣으면 확인된 입시결과와 공시 경쟁률을 함께 볼 수 있습니다.</span><a class="btn" href="/#/d/${encodeURIComponent(u.n)}">NEXORA에서 ${esc(u.n)} 분석하기</a></div>
<h2>설치학과 ${deps.length}개</h2>
${deps.length ? `<ul class="depts">${deptItems}</ul>` : `<p class="note">설치학과 목록은 공식 자료 확인 후 추가합니다.</p>`}
${psBlock}
<h2>입학처 공식 입시결과</h2>
${cutTable}
</main>
${foot()}`;
}

function deptPublicBlock(name) {
  const rec = dpubOf(name);
  if (!rec) return "";
  const cnt = (i) => {
    const m = new Map();
    rec.rows.forEach((r) => { const v = r[i] || "미기재"; m.set(v, (m.get(v) || 0) + 1); });
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  };
  const top = (a) => a.slice(0, 4).map(([v, c]) => `${esc(v)} ${c}`).join(" · ") || "-";
  const rg = new Map();
  rec.rows.forEach((r) => { const u = uniByName.get(r[0]); const v = (u && u.rg) || "기타"; rg.set(v, (rg.get(v) || 0) + 1); });
  const state = cnt(7).filter(([v]) => v !== "기존").map(([v, c]) => `${esc(v)} ${c}`).join(" · ") || "모두 기존 학과";
  const row = (r) => `<tr><td>${uniSlugOf.get(r[0]) ? `<a href="/university/${uniSlugOf.get(r[0])}/">${esc(r[0])}</a>` : esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(r[6] || "-")}</td><td>${esc(r[2] || "-")}</td><td>${esc(r[3] || "-")}${r[4] ? " · " + esc(r[4]) : ""}</td><td>${esc(r[7] || "-")}</td></tr>`;
  const tbl = (a) => `<div style="overflow-x:auto"><table><thead><tr><th scope="col">대학</th><th scope="col">모집단위</th><th scope="col">단과대학</th><th scope="col">계열</th><th scope="col">학위·수업연한</th><th scope="col">개설 상태</th></tr></thead><tbody>${a.map(row).join("")}</tbody></table></div>`;
  return `<h2>대학알리미 공시 개설 현황</h2>
<p class="note">교육부·한국대학교육협의회 대학정보공시센터가 공시한 교육편제단위 목록(자료기준일 2024-10-07)입니다. 공시 개설 대학 <b>${new Set(rec.rows.map((r) => r[0])).size}곳</b> · 모집단위 <b>${rec.rows.length}개</b> · 학위과정 ${top(cnt(3))} · 수업연한 ${top(cnt(4))} · 지역 ${top([...rg.entries()].sort((a, b) => b[1] - a[1]))} · 개설 상태 ${state}.</p>
${tbl(rec.rows.slice(0, 12))}
${rec.rows.length > 12 ? `<p class="note">나머지 ${rec.rows.length - 12}개 모집단위는 NEXORA 학과 화면에서 확인할 수 있습니다.</p>` : ""}
<p class="note">출처 · 한국대학교육협의회 대학정보공시센터 「학교별 학부·과(전공) 리스트」, 자료기준일 2024-10-07, 공공데이터포털 식별자 15139338(이용허락범위 제한 없음). 공시 교육편제단위라 대학이 실제 모집하는 이름과 다를 수 있습니다.</p>`;
}

function deptPage(d) {
  const name = d.n;
  const us = (uniHasDept.get(name) || []).slice().sort((a, b) => a.localeCompare(b, "ko"));
  const info = (meta.deptDetails || {})[name] || null;
  const adm = (admByDept.get(name) || []).slice(0, 40);
  const canonical = `${BASE}/department/${d.slug}/`;
  const title = `${name} 설치 대학 ${us.length}곳 · 진로·과목·입시결과 | NEXORA`;
  const desc = `${name}이(가) 설치된 대학 ${us.length}곳과 대학 입학처가 공개한 입시결과${info ? ", 주요 과목·관련 직업" : ""}을 정리했습니다. ${info ? info.g.slice(0, 60) : "학과 선택 전에 대학별 차이를 확인하세요."}`;
  const ld = [
    {
      "@type": "WebPage",
      name: `${name} 설치 대학`,
      url: canonical,
      about: { "@type": "Thing", name },
      isPartOf: { "@type": "WebSite", name: "NEXORA", url: `${BASE}/` },
      inLanguage: "ko",
    },
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "NEXORA", item: `${BASE}/` },
        { "@type": "ListItem", position: 2, name: "학과 탐색", item: `${BASE}/department/` },
        { "@type": "ListItem", position: 3, name, item: canonical },
      ],
    },
  ];

  const uniItems = us
    .map((n) => {
      const u = uniByName.get(n);
      const s = uniSlugOf.get(n);
      const rg = u ? u.rg : "";
      return `<li><a href="/university/${s}/">${esc(n)}</a>${rg ? ` <span class="tag">${esc(rg)}</span>` : ""}</li>`;
    })
    .join("");

  const infoBlock = info
    ? `<h2>학과 소개</h2><p>${esc(info.g)}</p>
${info.s && info.s.length ? `<h2>주요 전공 과목</h2><p>${info.s.map(esc).join(" · ")}</p>` : ""}
${info.k ? `<h2>필요 역량</h2><p>${esc(info.k)}</p>` : ""}
${info.a ? `<h2>진출 분야</h2><p>${esc(info.a)}</p>` : ""}
${info.af ? `<h2>졸업 후 진로</h2><p>${esc(info.af)}</p>` : ""}
${info.c ? `<h2>관련 자격증</h2><p>${esc(info.c)}</p>` : ""}
${(meta.highSchoolSubjects || {})[name] ? `<h2>고교에서 준비할 과목</h2><p>${esc(meta.highSchoolSubjects[name])}</p>` : ""}`
    : `<h2>학과 정보</h2><p class="note">이 학과의 소개·교육과정 요약은 아직 정리하지 않았습니다. 확인된 자료만 넣습니다.</p>`;

  const admTable = adm.length
    ? `<div style="overflow-x:auto"><table><caption class="note" style="text-align:left;padding:0 0 8px">대학 입학처가 공개한 최근 입시결과(최대 40건). 학년도·전형이 다르면 직접 비교할 수 없습니다.</caption>
<thead><tr><th scope="col">대학</th><th scope="col">학년도</th><th scope="col">모집단위</th><th scope="col">전형</th><th scope="col" style="text-align:right">최종등록자 평균</th><th scope="col" style="text-align:right">50%컷</th><th scope="col" style="text-align:right">70%컷</th></tr></thead>
<tbody>${adm
        .map((r) => {
          const s = uniSlugOf.get(r.univ);
          const nm = s ? `<a href="/university/${s}/">${esc(r.univ)}</a>` : esc(r.univ);
          return `<tr><td>${nm}</td><td>${esc(r.year)}</td><td>${esc(r.dept)}</td><td>${esc(r.track)}</td><td class="num">${fmtCut(r.avg)}</td><td class="num">${fmtCut(r.c50)}</td><td class="num">${r.c70 != null ? fmtCut(r.c70) : r.c75 != null ? fmtCut(r.c75) + " (75%)" : "–"}</td></tr>`;
        })
        .join("")}</tbody></table></div>`
    : `<p class="note">이 학과 이름으로 확인된 입학처 공식 입시결과가 아직 없습니다. 대학별 모집단위 이름이 다르면 같은 학과라도 목록에 없을 수 있습니다.</p>`;

  return `${head({ title, desc, canonical, extra: jsonld({ "@context": "https://schema.org", "@graph": ld }) })}
<nav class="crumb" aria-label="위치"><a href="/">홈</a> › <a href="/department/">학과 탐색</a> › <span>${esc(name)}</span></nav>
<h1>${esc(name)} 설치 대학 ${us.length}곳</h1>
<p class="lead">${esc(name)}이(가) 설치된 대학과 대학 입학처가 공개한 입시결과를 모았습니다. 같은 학과라도 대학마다 교육과정과 전형이 다릅니다.</p>
<div class="cta"><span>내 성적과 이 학과의 공식 입시결과를 비교해 볼 수 있습니다.</span><a class="btn" href="/#/d/${encodeURIComponent(name)}">NEXORA에서 ${esc(name)} 분석하기</a></div>
<h2>설치 대학 ${us.length}곳</h2>
${us.length ? `<ul class="depts">${uniItems}</ul>` : `<p class="note">설치 대학 목록은 공식 자료 확인 후 추가합니다.</p>`}
${infoBlock}
${deptPublicBlock(name)}
<h2>대학별 입학처 공식 입시결과</h2>
${admTable}
<p class="note">출처 · 각 대학 입학처 공식 입시결과 자료, 대학알리미 공시, 커리어넷. 확인일 ${TODAY}. 학교별 모집단위 명칭이 달라 일부 대학이 빠질 수 있으며, 확인된 수치만 표시합니다.</p>
</main>
${foot()}`;
}

function hubPage({ kind, items, title, desc, lead }) {
  const canonical = `${BASE}/${kind}/`;
  const groups = new Map();
  for (const it of items) {
    const k = it.group || "기타";
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const body = [...groups.entries()]
    .map(
      ([g, list]) => `<h2>${esc(g)} <span class="tag">${list.length}</span></h2><ul class="depts">${list
        .map((x) => `<li><a href="/${kind}/${x.slug}/">${esc(x.n)}</a></li>`)
        .join("")}</ul>`
    )
    .join("");
  return `${head({ title, desc, canonical, extra: jsonld({
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: title,
    url: canonical,
    inLanguage: "ko",
    isPartOf: { "@type": "WebSite", name: "NEXORA", url: `${BASE}/` },
  }) })}
<nav class="crumb" aria-label="위치"><a href="/">홈</a> › <span>${esc(title)}</span></nav>
<h1>${esc(title)}</h1>
<p class="lead">${esc(lead)}</p>
${body}
</main>
${foot()}`;
}

/* ------------------------------------------------- 자료 출처·이용 조건 페이지 */

const ST_LABEL = {
  APPROVED: "이용 조건 확인 완료",
  CONDITIONAL: "출처 표시 등 조건 준수",
  REVIEW_REQUIRED: "추가 확인 필요",
  NOT_ALLOWED: "현재 이용 불가",
  EXPIRED: "이용허락 만료",
};
const USE_LABEL = { allowed: "가능", conditional: "조건부", not_allowed: "불가", unknown: "확인 중" };
const AT_LABEL = { required: "필요", recommended: "권장", not_required: "불필요", unknown: "확인 중" };

function rightsPage() {
  const D = rights.datasets || [];
  const M = rights._meta || {};
  const by = (k, v) => D.filter((d) => d[k] === v).length;
  const usedNow = D.filter((d) => d.used === true);
  const blocked = D.filter((d) => d.commercial_safe !== true);
  const canonical = `${BASE}/data-rights/`;
  const title = "자료 출처와 이용 조건 | NEXORA";
  const desc = `NEXORA가 쓰는 외부 자료 ${D.length}개의 출처·이용허락범위·상업적 이용 가능 여부·확인일을 공개합니다. 자료별 권리 상태와 정정·게재 중단 요청 절차를 안내합니다.`;
  const rows = D.map(
    (d) => `<tr>
<td><b>${esc(d.name)}</b><br><span class="tag">${esc(d.provider_name)}</span>${d.source_url ? `<br><a href="${esc(d.source_url)}" rel="noopener noreferrer nofollow" target="_blank">원문</a>` : ""}</td>
<td>${esc(d.license_type)}</td>
<td>${esc(USE_LABEL[d.commercial_use] || d.commercial_use)}</td>
<td>${esc(AT_LABEL[d.attribution_required] || d.attribution_required)}</td>
<td>${esc([d.academic_year, d.reference_year, d.reference_date].filter(Boolean).join(" · ")) || "–"}</td>
<td>${esc(d.verification_date)}</td>
<td>${esc(ST_LABEL[d.permission_status] || d.permission_status)}</td>
<td>${d.commercial_safe === true ? "사용 가능" : "사용 안 함"}</td>
</tr>`
  ).join("");
  return `${head({ title, desc, canonical, extra: jsonld({
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: "자료 출처와 이용 조건",
    url: canonical,
    inLanguage: "ko",
    dateModified: M.updated,
    isPartOf: { "@type": "WebSite", name: "NEXORA", url: `${BASE}/` },
  }) })}
<nav class="crumb" aria-label="위치"><a href="/">홈</a> › <span>자료 출처·이용 조건</span></nav>
<h1>자료 출처와 이용 조건</h1>
<p class="lead">NEXORA가 쓰는 외부 자료 ${D.length}개의 출처·이용허락범위·상업적 이용 가능 여부·확인일을 적었습니다. 확인하지 못한 조건은 추측해 적지 않고 ‘추가 확인 필요’로 둡니다. 이 페이지는 법률 자문이 아닙니다.</p>
<div class="facts">
<div class="fact"><small>등록된 자료</small><b>${D.length}개</b></div>
<div class="fact"><small>광고·유료 사용 가능</small><b>${D.filter((d) => d.commercial_safe === true).length}개</b></div>
<div class="fact"><small>조건부·확인 필요</small><b>${by("permission_status", "CONDITIONAL") + by("permission_status", "REVIEW_REQUIRED")}개</b></div>
<div class="fact"><small>현재 이용 불가</small><b>${by("permission_status", "NOT_ALLOWED")}개</b></div>
<div class="fact"><small>마지막 확인일</small><b>${esc(M.checkedAt || TODAY)}</b></div>
</div>

<h2>자료별 출처와 권리 상태</h2>
<div style="overflow-x:auto"><table><thead><tr><th scope="col">자료</th><th scope="col">이용허락범위</th><th scope="col">상업적 이용</th><th scope="col">출처 표시</th><th scope="col">기준</th><th scope="col">확인일</th><th scope="col">권리 상태</th><th scope="col">광고·유료</th></tr></thead><tbody>
${rows}
</tbody></table></div>
<p class="note">권리 상태는 APPROVED(확인 완료) · CONDITIONAL(조건 준수) · REVIEW_REQUIRED(추가 확인) · NOT_ALLOWED(이용 불가) · EXPIRED(만료) 다섯 가지로 관리합니다.</p>

<h2>지금 화면에 쓰는 자료</h2>
<ul>
${usedNow.map((d) => `<li><b>${esc(d.name)}</b> — ${esc(d.used_for)}${d.where ? ` <span class="tag">${esc(d.where)}</span>` : ""}</li>`).join("\n")}
</ul>

<h2>유료 기능·광고에서 잠근 자료</h2>
<p>아래 ${blocked.length}개 자료는 <code>commercial_safe: false</code>로 잠가 두었습니다. 공공데이터(공시 학과·충원율·경쟁률)·커리어넷·NEXORA 자체 제작 자료만 광고·유료 기능에서 참조하고, 대학 입학처 개별 자료와 이용 조건 미확인 자료는 화면 표시·공식 링크까지만 씁니다.</p>
<ul>
${blocked.map((d) => `<li><b>${esc(d.name)}</b> — ${esc(d.license_type)}${d.contact ? ` (${esc(d.contact)})` : ""}</li>`).join("\n")}
</ul>

<h2>공공누리 유형과 출처 표시</h2>
<div style="overflow-x:auto"><table><thead><tr><th scope="col">유형</th><th scope="col">조건</th><th scope="col">NEXORA 이용</th></tr></thead><tbody>
<tr><td>제1유형</td><td>출처 표시 · 상업적 이용·변경 가능</td><td>출처를 표시하고 이용</td></tr>
<tr><td>제2유형</td><td>출처 표시 · 상업적 이용 금지</td><td>상업적 이용에 쓰지 않음</td></tr>
<tr><td>제3유형</td><td>출처 표시 · 변경 금지</td><td>원문 그대로 인용</td></tr>
<tr><td>제4유형</td><td>출처 표시 · 상업적 이용·변경 금지</td><td>쓰지 않음</td></tr>
</tbody></table></div>
<p class="note">공공누리 유형은 <a href="https://www.kogl.or.kr" rel="noopener noreferrer nofollow" target="_blank">공공누리(kogl.or.kr)</a> 안내를 기준으로 적었습니다. 출처 표시에는 기관명·자료명·자료 기준일을 함께 적습니다.</p>

<h2>대학 이름·상표·로고</h2>
<p>NEXORA는 대학 로고 이미지를 쓰지 않고 대학 이름으로 만든 자체 배지로 표시합니다. 대학 이름과 상표는 각 대학의 소유이며, NEXORA는 어느 대학과도 제휴·후원·보증 관계가 없습니다. 대학이 게재 중단을 요청하면 해당 표시를 바로 내립니다.</p>

<h2>자료 정정 · 권리침해 신고 · 게재 중단 요청</h2>
<p>수치가 원자료와 다르거나, 권리를 침해한다고 판단되는 자료가 있으면 자료명·화면 주소·근거를 적어 <a href="mailto:nexora.help.kr@gmail.com?subject=NEXORA%20%EC%9E%90%EB%A3%8C%20%EC%A0%95%EC%A0%95%20%C2%B7%20%EA%B2%8C%EC%9E%AC%20%EC%A4%91%EB%8B%A8%20%EC%9A%94%EC%B2%AD">nexora.help.kr@gmail.com</a>으로 알려 주세요. 접수 후 10일 이내에 사실을 확인해 고치거나 내리고, 처리 결과를 회신합니다. 권리자가 요청하면 확인 절차를 기다리지 않고 먼저 내릴 수 있습니다.</p>

<h2>정보의 한계와 면책</h2>
<p>NEXORA의 표와 요약은 공개 자료를 정리한 것으로, 원자료의 기준일 이후 바뀐 내용을 반영하지 못할 수 있습니다. 입시 결과·모집단위·전형은 해마다 달라지므로 지원 전에 대학 입학처 모집요강과 대학알리미 공시를 확인해야 합니다. NEXORA는 정리 과정의 오류로 생긴 결과에 대해 법률이 허용하는 범위에서 책임을 지지 않으며, 자료의 최종 기준은 제공 기관의 원문입니다.</p>
</main>
${foot()}`;
}

/* ------------------------------------------------------------------ 출력 */

const outputs = new Map(); // 상대경로 → 내용
for (const u of uniPages) outputs.set(`university/${u.slug}/index.html`, uniPage(u));
for (const d of deptPages) outputs.set(`department/${d.slug}/index.html`, deptPage(d));

const regionOrder = ["서울", "경기", "인천", "부산", "대구", "광주", "대전", "울산", "세종", "강원", "충북", "충남", "전북", "전남", "경북", "경남", "제주"];
const regionRank = (rg) => {
  const i = regionOrder.findIndex((r) => String(rg).startsWith(r));
  return i < 0 ? 99 : i;
};
outputs.set(
  "university/index.html",
  hubPage({
    kind: "university",
    title: "전국 대학 목록",
    desc: `NEXORA가 정리한 전국 대학 ${uniPages.length}곳 목록입니다. 지역별로 대학을 찾고 설치학과와 2026학년도 공시 경쟁률, 입학처 공식 입시결과를 확인하세요.`,
    lead: `전국 대학 ${uniPages.length}곳을 지역별로 모았습니다. 대학 이름을 누르면 설치학과 전체 목록과 공시 경쟁률·입학처 공식 입시결과를 볼 수 있습니다.`,
    items: uniPages
      .slice()
      .sort((a, b) => regionRank(a.rg) - regionRank(b.rg) || a.n.localeCompare(b.n, "ko"))
      .map((u) => ({ n: u.n, slug: u.slug, group: u.rg })),
  })
);
outputs.set(
  "department/index.html",
  hubPage({
    kind: "department",
    title: "학과 목록",
    desc: `학과별로 어느 대학에 설치되어 있는지, 대학별 입학처 공식 입시결과는 어떤지 모아 봅니다. NEXORA 학과 ${deptPages.length}개.`,
    lead: `학과를 고르면 설치된 대학과 대학별 입학처 공식 입시결과를 볼 수 있습니다. 학과 상세 정보가 있거나 10개 이상 대학에 설치된 학과를 정리했습니다.`,
    items: deptPages.map((d) => ({ n: d.n, slug: d.slug, group: "학과" })),
  })
);

const urls = [
  { loc: `${BASE}/`, pr: "1.0", cf: "daily" },
  { loc: `${BASE}/university/`, pr: "0.9", cf: "weekly" },
  { loc: `${BASE}/department/`, pr: "0.8", cf: "weekly" },
  ...uniPages.map((u) => ({ loc: `${BASE}/university/${u.slug}/`, pr: "0.8", cf: "weekly" })),
  ...deptPages.map((d) => ({ loc: `${BASE}/department/${d.slug}/`, pr: "0.7", cf: "weekly" })),
  { loc: `${BASE}/privacy.html`, pr: "0.3", cf: "monthly" },
  { loc: `${BASE}/terms.html`, pr: "0.3", cf: "monthly" },
  { loc: `${BASE}/data-rights/`, pr: "0.4", cf: "monthly" },
];
outputs.set("data-rights/index.html", rightsPage());
outputs.set(
  "sitemap.xml",
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${TODAY}</lastmod>
    <changefreq>${u.cf}</changefreq>
    <priority>${u.pr}</priority>
  </url>`
  )
  .join("\n")}
</urlset>
`
);

/* ------------------------------------------------------------------ 저장 */

async function main() {
  if (CHECK) {
    const stale = [];
    for (const [rel, content] of outputs) {
      const abs = path.join(ROOT, rel);
      if (!existsSync(abs)) {
        stale.push(`${rel} (없음)`);
        continue;
      }
      if ((await readFile(abs, "utf8")) !== content) stale.push(`${rel} (내용 다름)`);
    }
    // 자료에서 사라진 페이지
    for (const dir of ["university", "department"]) {
      const abs = path.join(ROOT, dir);
      if (!existsSync(abs)) continue;
      for (const e of await readdir(abs, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const rel = `${dir}/${e.name}/index.html`;
        if (!outputs.has(rel)) stale.push(`${rel} (대상 아님)`);
      }
    }
    if (stale.length) {
      console.error(`정적 SEO 페이지가 자료와 다릅니다 ${stale.length}건:`);
      for (const s of stale.slice(0, 20)) console.error("  - " + s);
      console.error("node scripts/build-seo.mjs 로 다시 만드세요.");
      process.exit(1);
    }
    console.log(`정적 SEO 페이지 최신 상태 · 대학 ${uniPages.length} · 학과 ${deptPages.length} · sitemap ${urls.length} URL`);
    return;
  }

  const keep = new Set(outputs.keys());
  for (const dir of ["university", "department"]) {
    const abs = path.join(ROOT, dir);
    if (existsSync(abs)) {
      for (const e of await readdir(abs, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const rel = `${dir}/${e.name}/index.html`;
        if (!keep.has(rel)) await rm(path.join(abs, e.name), { recursive: true, force: true });
      }
    }
  }
  let bytes = 0;
  for (const [rel, content] of outputs) {
    const abs = path.join(ROOT, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, content, "utf8");
    bytes += Buffer.byteLength(content);
  }
  console.log(
    `생성 완료 · 대학 ${uniPages.length} · 학과 ${deptPages.length} · 페이지 ${outputs.size} · ${(bytes / 1024 / 1024).toFixed(2)}MB · sitemap URL ${urls.length}`
  );
}

await main();
