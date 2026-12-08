#!/usr/bin/env node
/**
 * NEXORA 자료 무결성 검사 (CI용, 외부 네트워크 없이 저장소 파일만 검사)
 *
 *   node scripts/verify-data.mjs
 *
 * 검사 항목
 *   1. data/*.json 파싱과 _meta 기재 수치 일치
 *   2. 입결 행의 참조 범위·학년도·등급 범위·50%컷/70%컷 역전·중복 키
 *   3. 설치학과·전공심화 자료의 합계와 구조
 *   4. seo-meta.json 과 실제 대학 목록의 일치, index.html 과의 이름 일치
 *   5. 정적 SEO 페이지·sitemap 이 자료와 맞는지(build-seo --check)
 *   6. index.html 의 필수 SEO·보안 설정
 *
 * 값이 없을 때 '오류'로 만들지 않습니다(자료가 없는 것은 오류가 아님).
 * 원자료와 어긋나는 값, 참조가 깨진 값, 계산이 맞지 않는 값만 오류로 셉니다.
 */
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const errors = [];
const warns = [];
const info = [];
const err = (m) => errors.push(m);
const warn = (m) => warns.push(m);
const say = (m) => info.push(m);

const readJSON = async (p) => JSON.parse(await readFile(path.join(ROOT, p), "utf8"));
const readText = (p) => readFile(path.join(ROOT, p), "utf8");

/* 1. 자료 파일 ------------------------------------------------------------ */
const uniDepts = await readJSON("data/uni-depts.json");
const deep = await readJSON("data/deep-programs.json");
const entry = await readJSON("data/entry-results.json");
const entryLinks = await readJSON("data/entry-links.json");
const seo = await readJSON("data/seo-meta.json");
const indexHtml = await readText("index.html");

/* 2. 입시결과(각 대학 입학처 공식 자료) ---------------------------------- */
const ENTRY_UNIS = Array.isArray(entry.universities) ? entry.universities : [];
const entryRows = [];
let badEntry = 0, badEntryGrade = 0, inverted2 = 0, dupEntry = 0, badEntryDate = 0, noSrc = 0, noMetric = 0;
const entrySeen = new Set();
for (const u of ENTRY_UNIS) {
  if (!u.univ || !u.admsite || !u.result_page || !/^https:\/\//.test(u.result_page)) badEntry++;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(u.checked || ""))) badEntryDate++;
  if (!Array.isArray(u.rows) || !u.rows.length) badEntry++;
  for (const r of u.rows || []) {
    entryRows.push({ ...r, univ: u.univ, year: r.year || u.year, checked: u.checked, src: u.result_page });
    if (!r.dept || !r.track) badEntry++;
    for (const k of ["c50", "c70", "c75", "avg"]) {
      const v = r[k];
      if (v != null && (typeof v !== "number" || v < 1 || v > 9)) badEntryGrade++;
    }
    if (r.c50 != null && r.c70 != null && r.c50 > r.c70) inverted2++;
    if (r.c50 == null && r.c70 == null && r.c75 == null && r.avg == null) noMetric++;
    const key = [r.year || u.year, u.univ, r.track, r.dept].join("|");
    if (entrySeen.has(key)) dupEntry++; else entrySeen.add(key);
  }
  if (!/^https:\/\//.test(String(u.admsite))) noSrc++;
}
const em = entry._meta || {};
if (em.rows != null && em.rows !== entryRows.length) err(`entry-results _meta.rows=${em.rows} 이지만 실제 ${entryRows.length}행`);
if (em.universities != null && em.universities !== ENTRY_UNIS.length) err(`entry-results _meta.universities=${em.universities} 이지만 실제 ${ENTRY_UNIS.length}곳`);
if (ENTRY_UNIS.length < 10) err(`입학처 공식 입시결과를 옮긴 대학이 ${ENTRY_UNIS.length}곳입니다(10곳 이상이어야 합니다)`);
if (entryRows.length < 300) err(`입학처 공식 입시결과 행이 ${entryRows.length}건입니다(300건 이상이어야 합니다)`);
if (badEntry) err(`입시결과 대학/행 구조 오류: ${badEntry}건`);
if (badEntryGrade) err(`입시결과 등급 값이 1~9 범위 밖: ${badEntryGrade}건`);
if (inverted2) err(`50%컷이 70%컷보다 큰 행: ${inverted2}건`);
if (dupEntry) err(`대학·전형·모집단위·학년도가 같은 중복 입시결과: ${dupEntry}건`);
if (badEntryDate) err(`입시결과 확인일이 YYYY-MM-DD가 아님: ${badEntryDate}건`);
if (noSrc) err(`입시결과 대학의 입학처 주소가 https가 아님: ${noSrc}건`);
if (noMetric) err(`입시결과 행에 컷·평균이 모두 없는 행: ${noMetric}건`);
for (const u of ENTRY_UNIS) {
  if (!new Set((seo.unis || []).map((x) => x.n)).has(u.univ)) err(`입시결과 대학 ${u.univ}가 seo-meta에 없습니다`);
  if (/adiga\.kr|procollege\.kr|ipsi\.kcce\.or\.kr/.test(u.result_page || "")) err(`${u.univ} 입시결과 출처가 대입정보포털/전문대학포털입니다(직접 게시 중단 위반)`);
}
say(`입학처 공식 입시결과 ${entryRows.length.toLocaleString()}행 · 대학 ${ENTRY_UNIS.length}곳 · 확인일 ${[...new Set(ENTRY_UNIS.map((u) => u.checked))].join(",")}`);

/* 2-2. 입시결과 표시 원칙 검사 ------------------------------------------- */
{
  if (!indexHtml.includes("data/entry-results.json")) err("index.html이 data/entry-results.json을 불러오지 않습니다");
  if (indexHtml.includes("data/adm-rows.json")) err("index.html이 data/adm-rows.json을 아직 불러옵니다(직접 게시 중단 위반)");
  const seoText = await readText("scripts/build-seo.mjs");
  if (seoText.includes("data/adm-rows.json")) err("build-seo.mjs가 data/adm-rows.json을 아직 읽습니다(직접 게시 중단 위반)");
  if (!indexHtml.includes("commercial_safe")) err("index.html에 commercial_safe 경계 코드가 없습니다");
  if (!indexHtml.includes("ageFromBirth")) err("index.html에 만 14세 생년월일 검증 코드가 없습니다");
  if (!indexHtml.includes('id="a_bd"')) err("회원가입 화면에 생년월일 입력이 없습니다");
  if (!/birth.age<14/.test(indexHtml)) err("만 14세 미만 가입 차단 조건이 없습니다");
  const priv = await readText("privacy.html");
  for (const [re, name] of [[/생년월일/, "생년월일"], [/만 14세 미만/, "만 14세 미만"], [/본인인증/, "휴대폰 본인인증 미연동"]]) {
    if (!re.test(priv)) err(`privacy.html에 ${name} 설명이 없습니다`);
  }
  const links = Object.keys(entryLinks.links || {});
  if (links.length < ENTRY_UNIS.length) err("entry-links.json에 입시결과 대학 링크가 빠졌습니다");
  say(`입시결과 링크 ${links.length}곳 · 만 14세 가입 차단·동의 검증 코드 확인`);
}

/* 2-3. 공개 저장소에서 뺀 원자료가 다시 커밋되지 않았는지 ----------------- */
{
  const removed = ["data/adm-rows.json", "data/raw", "docs/입결_표본대조_2026-12-02.csv"];
  try {
    const tracked = execFileSync("git", ["-c", "core.quotepath=false", "ls-files", "--", ...removed], { cwd: ROOT, encoding: "utf8" }).trim();
    if (tracked) err(`공개 저장소에서 뺀 원자료가 다시 커밋되었습니다: ${tracked.split("\n").join(", ")}`);
  } catch {
    // git이 없는 환경(압축 배포본 등)에서는 이 검사만 건너뜁니다.
  }
}

/* 3. 설치학과 ------------------------------------------------------------- */
let deptTotal = 0, deptUni = 0, emptyVal = 0, dupInUni = 0;
const deptOwners = new Map();
for (const [u, raw] of Object.entries(uniDepts)) {
  if (typeof raw !== "string") { err(`uni-depts ${u} 값이 문자열이 아님`); continue; }
  const list = raw.split("|").filter(Boolean);
  if (!list.length) { emptyVal++; continue; }
  deptUni++;
  deptTotal += list.length;
  if (new Set(list).size !== list.length) dupInUni++;
  for (const d of new Set(list)) {
    if (!deptOwners.has(d)) deptOwners.set(d, []);
    deptOwners.get(d).push(u);
  }
}
if (deptTotal < 7373) err(`설치학과 합계가 ${deptTotal}개(10단계 기준 7,373개 이상이어야 합니다)`);
if (deptUni < 162) warn(`설치학과가 있는 대학이 ${deptUni}곳(10단계 기준 162곳 이상이어야 합니다)`);
if (dupInUni) warn(`같은 대학 안에 같은 학과명이 중복된 곳: ${dupInUni}곳`);
say(`설치학과 ${deptTotal.toLocaleString()}개 · 대학 ${deptUni}곳 · 학과명 ${deptOwners.size.toLocaleString()}종`);

/* 4. 전공심화 ------------------------------------------------------------- */
let deepRows = 0, badDeep = 0;
for (const [u, list] of Object.entries(deep)) {
  if (!Array.isArray(list)) { badDeep++; continue; }
  for (const r of list) {
    deepRows++;
    if (!Array.isArray(r) || r.length < 7) badDeep++;
  }
}
if (badDeep) err(`전공심화 행 구조 오류: ${badDeep}건`);
if (deepRows !== 282) warn(`전공심화 ${deepRows}행(기대 282행)`);
say(`전공심화 ${Object.keys(deep).length}곳 · ${deepRows}행`);

/* 4-3. 출처 등록부(data/sources.json) ------------------------------------- */
{
  let src = null;
  try { src = await readJSON("data/sources.json"); } catch (e) { err(`data/sources.json을 읽지 못했습니다: ${e.message}`); }
  if (src) {
    const ids = new Set(), lics = new Set((src.licenses || []).map((x) => x.id));
    const list = src.sources || [];
    if (!Array.isArray(list) || list.length < 8) err(`출처 등록부 항목이 ${list.length}곳입니다(8곳 이상이어야 합니다)`);
    let bad = 0, dup = 0, badLic = 0, noHow = 0, http = 0;
    for (const x of list) {
      if (!x.id || !x.name || !x.url || !x.used) bad++;
      if (ids.has(x.id)) dup++; else ids.add(x.id);
      if (!/^https:\/\//.test(String(x.url || ""))) http++;
      if (x.rightsUrl && !/^https?:\/\//.test(String(x.rightsUrl))) http++;
      if (!lics.has(x.license)) badLic++;
      if (!x.how) noHow++;
    }
    if (bad) err(`출처 등록부에 id·이름·주소·쓰는 자료가 빠진 항목: ${bad}건`);
    if (dup) err(`출처 등록부 id 중복: ${dup}건`);
    if (http) err(`출처 등록부 주소가 https가 아닌 항목: ${http}건`);
    if (badLic) err(`출처 등록부의 이용 조건 id를 찾지 못함: ${badLic}건`);
    if (noHow) err(`이용 방식을 적지 않은 출처: ${noHow}건`);
    const terms = await readText("terms.html");
    const missing = list.filter((x) => !terms.includes(String(x.name).split("(")[0].trim()));
    if (missing.length) warn(`terms.html에서 찾지 못한 출처 이름: ${missing.map((x) => x.name).join(", ")}`);
    if (!indexHtml.includes("data/sources.json")) err("index.html이 data/sources.json을 불러오지 않습니다");
    if (!/공공누리/.test(terms)) err("terms.html에 공공누리 안내가 없습니다");
    say(`출처 등록부 ${list.length}곳 · 이용 조건 ${(src.licenses || []).length}종 · 약관 표기 ${list.length - missing.length}/${list.length}`);
  }
}

/* 4-4. 최근 점검일(data/freshness.json) ---------------------------------- */
{
  let fr = null;
  try { fr = await readJSON("data/freshness.json"); } catch (e) { err(`data/freshness.json을 읽지 못했습니다: ${e.message}`); }
  if (fr) {
    const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
    const meta = fr._meta || {};
    const T = Array.isArray(fr.targets) ? fr.targets : [];
    const A2 = Array.isArray(fr.activities) ? fr.activities : [];
    if (!isDate(meta.checkedAt)) err(`최근 점검일(_meta.checkedAt)이 YYYY-MM-DD가 아닙니다: ${meta.checkedAt}`);
    if (isDate(meta.checkedAt) && meta.checkedAt > today) err(`최근 점검일(${meta.checkedAt})이 오늘(${today})보다 뒤입니다`);
    if (!isDate(meta.updated)) err(`_meta.updated가 YYYY-MM-DD가 아닙니다: ${meta.updated}`);
    if (T.length < 5) err(`점검 대상이 ${T.length}곳입니다(실서버·입학처 4곳 이상이어야 합니다)`);
    let badT = 0, badD = 0, futureT = 0;
    for (const t of T) {
      if (!t.id || !t.name || !t.status) badT++;
      if (!/^https?:\/\//.test(String(t.url || ""))) badT++;
      if (t.checkedAt && !isDate(t.checkedAt)) badD++;
      if (isDate(t.checkedAt) && t.checkedAt > today) futureT++;
    }
    if (badT) err(`점검 대상에 id·이름·주소·결과가 빠진 항목: ${badT}건`);
    if (badD) err(`점검 대상 확인일 형식 오류: ${badD}건`);
    if (futureT) err(`점검 대상 확인일이 미래인 항목: ${futureT}건`);
    const OK = new Set(["신청 가능", "마감 임박", "마감됨", "일정 확인 필요", "신청 예정"]);
    let badA = 0, badStatus = 0, badLink = 0;
    for (const a of A2) {
      if (!a.name) badA++;
      if (!OK.has(a.status)) badStatus++;
      if (!/^https?:\/\//.test(String(a.url || ""))) badLink++;
      if (a.deadline && !isDate(a.deadline)) badA++;
    }
    if (badA) err(`공모전 점검 기록의 이름·마감일 형식 오류: ${badA}건`);
    if (badStatus) err(`공모전 마감 상태가 정해진 값이 아님: ${badStatus}건`);
    if (badLink) err(`공모전 공식 주소가 https가 아닌 항목: ${badLink}건`);
    /* 원자료 기준일은 별도(_meta.checkedAt)로 두고, 이 파일에서 원자료 날짜를 바꾸지 않는지 확인합니다. */
    if (fr.sourceDates) warn("freshness.json에 sourceDates가 있으면 _meta.sourceDates 로 옮겨 주세요");
    if (!indexHtml.includes("data/freshness.json")) err("index.html이 data/freshness.json을 불러오지 않습니다");
    const swText = await readText("sw.js");
    if (!swText.includes("data/freshness.json")) err("sw.js 캐시 목록에 data/freshness.json이 없습니다");
    if (!/최근 점검일/.test(indexHtml)) err("index.html에 '최근 점검일' 표시가 없습니다");
    const unconfirmed = A2.filter((a) => a.deadline && !a.deadlineConfirmed).length;
    say(`최근 점검일 ${meta.checkedAt} · 점검 대상 ${T.length}곳(${T.filter((t) => t.status === "정상").length}곳 정상) · 공모전 ${A2.length}건(마감일 문구 미확인 ${unconfirmed}건)`);
  }
}

/* 5. 대학 목록 일치 ------------------------------------------------------- */
const seoUnis = seo.unis || [];
if (seoUnis.length < 169) err(`seo-meta 대학이 ${seoUnis.length}곳(169곳 이상이어야 합니다)`);
const seoNames = new Set(seoUnis.map((u) => u.n));
for (const u of Object.keys(uniDepts)) if (!seoNames.has(u)) err(`uni-depts의 ${u}가 seo-meta에 없음`);
for (const u of seoNames) if (!indexHtml.includes(`"${u}"`)) warn(`index.html에서 ${u} 이름을 찾지 못함(자료 기준 변경 여부 확인)`);
const noMeta = seoUnis.filter((u) => !u.rg || !u.it);
if (noMeta.length) err(`seo-meta에 지역·유형이 없는 대학: ${noMeta.length}곳`);
say(`대학 ${seoUnis.length}곳 · 홈페이지 ${seoUnis.filter((u) => u.home).length}곳 · 입학처 ${seoUnis.filter((u) => u.admsite).length}곳`);

/* 6. 정적 SEO 페이지 ------------------------------------------------------ */
if (!existsSync(path.join(ROOT, "university")) || !existsSync(path.join(ROOT, "department"))) {
  err("정적 SEO 페이지 폴더(university/, department/)가 없습니다. node scripts/build-seo.mjs 실행 필요");
} else {
  const uniDirs = (await readdir(path.join(ROOT, "university"), { withFileTypes: true })).filter((d) => d.isDirectory()).length;
  const depDirs = (await readdir(path.join(ROOT, "department"), { withFileTypes: true })).filter((d) => d.isDirectory()).length;
  if (uniDirs !== seoUnis.length) err(`대학 페이지 ${uniDirs}개(대학 ${seoUnis.length}곳과 다름)`);
  const sitemap = await readText("sitemap.xml");
  const locs = (sitemap.match(/<loc>/g) || []).length;
  if (locs < uniDirs + depDirs) err(`sitemap URL ${locs}개가 페이지 수(${uniDirs + depDirs})보다 적음`);
  say(`정적 페이지 대학 ${uniDirs} · 학과 ${depDirs} · sitemap ${locs} URL`);
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, "scripts/build-seo.mjs"), "--check"], { encoding: "utf8" });
    say(out.trim());
  } catch (e) {
    err(`정적 SEO 페이지가 자료와 다릅니다: ${String(e.stdout || e.message).split("\n")[0]}`);
  }
}

/* 7. index.html 필수 설정 ------------------------------------------------- */
const need = [
  [/<link rel="canonical" href="https:\/\/nexora-blue-eight\.vercel\.app\/">/, "canonical"],
  [/<meta property="og:image"/, "og:image"],
  [/"@type":"Organization"/, "구조화 데이터 Organization"],
  [/<meta name="robots" content="index,follow">/, "robots 메타"],
];
for (const [re, name] of need) if (!re.test(indexHtml)) err(`index.html에 ${name} 항목이 없습니다`);
const swText = await readText("sw.js");
const swV = (swText.match(/const V = "([^"]+)"/) || [])[1];
if (!swV) err("sw.js에서 캐시 버전을 찾지 못했습니다");
else say(`서비스워커 캐시 ${swV}`);
if (indexHtml.includes("nexora-v14")) err("index.html에 이전 서비스워커 버전 표기가 남아 있습니다");

/* 7-2. 로그인·마이페이지 구조 (2026-12-04) ------------------------------- */
{
  const authNeed = [
    [/let SBC=null,SESS=null/, "인증 상태 변수"],
    [/SBREADY=false/, "로그인 상태 확인 플래그"],
    [/로그인 상태를 확인하는 중입니다/, "로그인 확인 중 안내(FOUC 방지)"],
    [/const SAFE_NEXT=new Set\(\["#\/account","#\/saved","#\/grades","#\/teacher","#\/dev"\]\)/, "안전한 복귀 경로 목록"],
    [/clearAccountLocal\(\);try\{localStorage\.removeItem\(UIDK\)/, "로그아웃 시 로컬 데이터 정리"],
    [/class="acct-grid"/, "마이페이지 바로가기 목록"],
    [/data-goback/, "경로 안내·뒤로가기"],
    [/data-twtab/, "교사 화면 바로가기"],
  ];
  for (const [re, name] of authNeed) if (!re.test(indexHtml)) err(`index.html에 ${name} 항목이 없습니다`);
  const tiles = (indexHtml.match(/\$\{tile\(/g) || []).length;
  if (tiles !== 9) err(`마이페이지 주요 기능 바로가기가 9개가 아닙니다(${tiles}개)`);
  if (!/prefers-reduced-motion/.test(indexHtml)) err("index.html에 동작 줄이기(prefers-reduced-motion) 처리가 없습니다");
  const seo = await readText("scripts/build-seo.mjs");
  if (!/data-motion/.test(seo) || !/data-contrast/.test(seo)) warn("정적 SEO 페이지가 고대비·동작 줄이기 설정을 따르지 않습니다");
}

/* 7-3. 자료 권리 등록부(data/rights.json) --------------------------------- */
{
  let R = null;
  try { R = await readJSON("data/rights.json"); } catch (e) { err(`data/rights.json을 읽지 못했습니다: ${e.message}`); }
  if (R) {
    const D = Array.isArray(R.datasets) ? R.datasets : [];
    const ST = new Set(Object.keys(R._meta?.statusLegend || {}));
    const CU = new Set(["allowed", "conditional", "not_allowed", "unknown"]);
    const AR = new Set(["required", "recommended", "not_required", "unknown"]);
    const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));
    const NEED = ["id", "source_name", "source_url", "provider_name", "dataset_id", "collected_at", "updated_at", "academic_year", "reference_year", "license_type", "commercial_use", "modification_allowed", "attribution_required", "redistribution_allowed", "third_party_rights", "permission_status", "verification_date"];
    if (!D.length) err("rights.json에 자료 항목이 없습니다");
    if (!ST.size) err("rights.json에 권리 상태 정의(statusLegend)가 없습니다");
    const ids = new Set();
    let badField = 0, badStatus = 0, badEnum = 0, badDate = 0, dup = 0, noUse = 0;
    for (const d of D) {
      for (const k of NEED) if (!(k in d)) { badField++; err(`권리 등록부 ${d.id || "(id 없음)"}에 ${k} 항목이 없습니다`); }
      if (d.id) { if (ids.has(d.id)) dup++; else ids.add(d.id); } else badField++;
      if (!ST.has(d.permission_status)) badStatus++;
      for (const k of ["commercial_use", "modification_allowed", "redistribution_allowed"]) if (!CU.has(d[k])) badEnum++;
      if (!AR.has(d.attribution_required)) badEnum++;
      if (!isDate(d.verification_date)) badDate++;
      if (d.used === true && !d.used_for) noUse++;
      if (d.source_url && !/^https?:\/\//.test(d.source_url)) badEnum++;
    }
    if (badField) err(`권리 등록부 필수 항목 누락: ${badField}건`);
    if (dup) err(`권리 등록부 id 중복: ${dup}건`);
    if (badStatus) err(`권리 등록부의 권리 상태가 정해진 값이 아님: ${badStatus}건`);
    if (badEnum) err(`권리 등록부의 이용 조건 값이 정해진 값이 아님: ${badEnum}건`);
    if (badDate) err(`권리 등록부 확인일이 YYYY-MM-DD가 아님: ${badDate}건`);
    if (noUse) err(`쓰고 있다고 표시했는데 쓰는 항목(used_for)이 빈 자료: ${noUse}건`);
    const noSafe = D.filter((d) => typeof d.commercial_safe !== "boolean");
    if (noSafe.length) err(`commercial_safe(광고·유료 참조 여부)가 없는 자료: ${noSafe.map((d) => d.id).join(", ")}`);
    for (const id of ["adiga-result", "kcce-preresult"]) {
      const d = D.find((x) => x.id === id);
      if (d && d.used !== false) err(`${id}가 아직 used:true입니다(직접 게시 중단 위반)`);
      if (d && d.commercial_safe !== false) err(`${id}의 commercial_safe가 false가 아닙니다`);
    }
    const oe = D.find((x) => x.id === "uni-entry-official");
    if (!oe) err("권리 등록부에 uni-entry-official(대학 입학처 공식 입시결과) 항목이 없습니다");
    else if (oe.commercial_safe !== false) err("대학 입학처 자료(uni-entry-official)가 commercial_safe:false로 잠겨 있지 않습니다");
    const pub = D.find((x) => x.id === "moe-freshman-fill");
    if (pub && pub.commercial_safe !== true) err("대학알리미 충원 현황(공공데이터)이 commercial_safe:true가 아닙니다");
    /* 상업적 이용이 안 되는 자료를 유료 기능에 쓰는지 — 화면 문구로 판별 */
    const paid = D.filter((d) => d.commercial_use === "not_allowed" && d.used === true);
    if (paid.length && /유료 기능/.test(indexHtml) && !/유료 기능에는 쓰지/.test(indexHtml)) warn(`상업적 이용이 안 되는 자료 ${paid.length}건이 쓰이고 있습니다(어디가·전문대학포털). 유료 기능에는 쓰지 않는다는 안내가 화면에 없습니다.`);
    const byStatus = {};
    for (const d of D) byStatus[d.permission_status] = (byStatus[d.permission_status] || 0) + 1;
    say(`권리 등록부 ${D.length}개 자료 · ${Object.entries(byStatus).map(([k, v]) => `${k} ${v}`).join(" · ")} · 광고·유료 사용 가능 ${D.filter((d) => d.commercial_safe === true).length}개`);
    if (!indexHtml.includes("data/rights.json")) err("index.html이 data/rights.json을 불러오지 않습니다");
    const swR = await readText("sw.js");
    if (!swR.includes("data/rights.json")) err("sw.js 캐시 목록에 data/rights.json이 없습니다");
  }
}

/* 7-4. 대학알리미 공시 학과(data/pubdept) ---------------------------------- */
{
  const P = path.join(ROOT, "data/pubdept");
  if (!existsSync(path.join(P, "index.json"))) err("data/pubdept/index.json이 없습니다(node scripts/import-public-depts.mjs 실행 필요)");
  else {
    const idx = await readJSON("data/pubdept/index.json");
    const m = idx._meta || {};
    const S = Array.isArray(idx.schools) ? idx.schools : [];
    if (!m.referenceDate || !/^\d{4}-\d{2}-\d{2}$/.test(m.referenceDate)) err("공시 학과 _meta.referenceDate가 없습니다");
    if (!m.datasetId) err("공시 학과 _meta.datasetId가 없습니다");
    if (S.length < 200) err(`공시 학과 대학이 ${S.length}곳입니다(200곳 이상이어야 합니다)`);
    let sum = 0, bad = 0, dead = 0, missingFile = 0;
    const names = new Set();
    for (const s of S) {
      if (!s.n || !s.code || !s.file) { bad++; continue; }
      if (names.has(s.n)) bad++; else names.add(s.n);
      sum += s.depts || 0;
      const fp = path.join(P, s.file);
      if (!existsSync(fp)) { missingFile++; continue; }
      const d = JSON.parse(await readFile(fp, "utf8"));
      if (!Array.isArray(d.depts) || d.depts.length !== s.depts) bad++;
      for (const r of d.depts || []) {
        if (!Array.isArray(r) || !r[0]) bad++;
        if (/폐지/.test(r[9] || "")) dead++;
        if (!/^(학사|전문학사)$/.test(r[5] || "")) bad++;
      }
    }
    if (bad) err(`공시 학과 자료 구조 오류: ${bad}건`);
    if (missingFile) err(`공시 학과 파일 누락: ${missingFile}건`);
    if (dead) err(`공시 학과에 폐지 학과가 들어 있음: ${dead}건`);
    if (m.departments != null && m.departments !== sum) err(`공시 학과 _meta.departments=${m.departments} 이지만 파일 합계 ${sum}개`);
    const files = (await readdir(P)).filter((f) => f.endsWith(".json"));
    if (files.length < S.length + 2) warn(`data/pubdept 파일 ${files.length}개(대학 ${S.length}곳 + index + aliases)`);
    say(`공시 학과 ${S.length}곳 · ${sum.toLocaleString()}개 · 기준일 ${m.referenceDate} · 제공기관 ${m.provider || ""}`);
    if (!indexHtml.includes("data/pubdept/index.json")) err("index.html이 data/pubdept/index.json을 불러오지 않습니다");
  }
}

/* 7-4-2. 학과별 공시 개설 현황(data/dept-public.json) ---------------------- */
{
  const fp = path.join(ROOT, "data/dept-public.json");
  if (!existsSync(fp)) err("data/dept-public.json이 없습니다(node scripts/build-dept-public.mjs 실행 필요)");
  else {
    const dp = JSON.parse(await readFile(fp, "utf8"));
    const m = dp._meta || {};
    const D = dp.depts || {};
    const names = Object.keys(D);
    let rows = 0, bad = 0;
    for (const k of names) {
      const rec = D[k];
      if (!rec || !Array.isArray(rec.rows) || !rec.rows.length) { bad++; continue; }
      for (const r of rec.rows) {
        rows++;
        if (!Array.isArray(r) || r.length !== 8 || !r[0] || !r[1]) bad++;
      }
      if (rec.uni !== new Set(rec.rows.map((r) => r[0])).size) bad++;
    }
    if (bad) err(`학과 공시 요약 구조 오류: ${bad}건`);
    if (m.depts != null && m.depts !== names.length) err(`dept-public _meta.depts=${m.depts} 이지만 실제 ${names.length}개`);
    if (m.rows != null && m.rows !== rows) err(`dept-public _meta.rows=${m.rows} 이지만 실제 ${rows}행`);
    if (names.length < 50) err(`학과 공시 요약이 ${names.length}개입니다(50개 이상이어야 합니다)`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(m.referenceDate || ""))) err("dept-public _meta.referenceDate가 없습니다");
    if (!indexHtml.includes("data/dept-public.json")) err("index.html이 data/dept-public.json을 불러오지 않습니다");
    if (!swText.includes("data/dept-public.json")) err("sw.js 캐시 목록에 data/dept-public.json이 없습니다");
    say(`학과 공시 요약 ${names.length}개 학과 · ${rows.toLocaleString()}행 · 기준일 ${m.referenceDate}`);
  }
}

/* 7-5. 공시 경쟁률(data/pubstats) ------------------------------------------ */
{
  const P2 = path.join(ROOT, "data/pubstats");
  if (!existsSync(path.join(P2, "index.json"))) err("data/pubstats/index.json이 없습니다(node scripts/import-public-stats.mjs 실행 필요)");
  else {
    const ps = await readJSON("data/pubstats/index.json");
    const m = ps._meta || {};
    const S = Array.isArray(ps.schools) ? ps.schools : [];
    if (!m.datasetId) err("공시 경쟁률 _meta.datasetId가 없습니다");
    if (!/공공누리/.test(m.license || "")) err("공시 경쟁률 _meta.license에 공공누리 표기가 없습니다");
    if (S.length < 150) err(`공시 경쟁률 대학이 ${S.length}곳입니다(150곳 이상이어야 합니다)`);
    let sum = 0, bad = 0, noFile = 0, badYear = 0, badRate = 0, badNum = 0;
    for (const s of S) {
      if (!s.n || !s.code || !s.file) { bad++; continue; }
      const fp = path.join(P2, s.file);
      if (!existsSync(fp)) { noFile++; continue; }
      const d = JSON.parse(await readFile(fp, "utf8"));
      if (!Array.isArray(d.rows) || d.rows.length !== s.rows) bad++;
      sum += d.rows.length;
      for (const r of d.rows) {
        if (!Array.isArray(r) || r.length !== 7) { bad++; continue; }
        if (![2025, 2026].includes(r[2])) badYear++;
        if (typeof r[3] !== "number" || typeof r[4] !== "number") badNum++;
        if (r[5] != null && (r[5] < 0 || r[5] > 1000)) badRate++;
        if (r[6] != null && (r[6] < 0 || r[6] > 500)) badRate++;
        if (r[3] === 0 && r[4] === 0) badNum++;
      }
    }
    if (bad) err(`공시 경쟁률 자료 구조 오류: ${bad}건`);
    if (noFile) err(`공시 경쟁률 파일 누락: ${noFile}건`);
    if (badYear) err(`공시 경쟁률 학년도가 2025·2026이 아님: ${badYear}건`);
    if (badNum) err(`공시 경쟁률 모집인원·지원자 값 오류(또는 둘 다 0): ${badNum}건`);
    if (badRate) err(`공시 경쟁률·충원율 값 범위 오류: ${badRate}건`);
    if (m.rows != null && m.rows !== sum) err(`공시 경쟁률 _meta.rows=${m.rows} 이지만 파일 합계 ${sum}행`);
    say(`공시 경쟁률 ${S.length}곳 · ${sum.toLocaleString()}행(2025·2026) · 출처 ${m.datasetId} · ${m.license}`);
    if (!indexHtml.includes("data/pubstats/index.json")) err("index.html이 data/pubstats/index.json을 불러오지 않습니다");
  }
}

/* 8. 사업자 정보 표시(BIZ_INFO) -------------------------------------------- */
{
  let biz = "";
  try { biz = await readText("biz-info.js"); } catch (e) { err(`biz-info.js를 읽지 못했습니다: ${e.message}`); }
  const active = /active:\s*true/.test(biz);
  const termsHtml = await readText("terms.html");
  const privacyHtml = await readText("privacy.html");
  let billingHtml = "";
  try { billingHtml = await readText("billing-terms.html"); } catch (e) { err(`billing-terms.html을 읽지 못했습니다: ${e.message}`); }
  if (biz) {
    for (const f of [["index.html", indexHtml], ["terms.html", termsHtml], ["privacy.html", privacyHtml], ["billing-terms.html", billingHtml]]) {
      if (!/biz-info\.js/.test(f[1])) err(`${f[0]}이 biz-info.js를 불러오지 않습니다`);
    }
    if (!/NEXORA_BIZ\.line\(\)/.test(indexHtml)) err("index.html 푸터에 NEXORA_BIZ.line()이 없습니다");
    if (!/NEXORA_BIZ\.full\(\)/.test(indexHtml)) err("index.html 서비스 안내에 NEXORA_BIZ.full()이 없습니다");
    if (!/data-biz="full"/.test(termsHtml)) err("terms.html에 사업자 정보 표시 자리(data-biz)가 없습니다");
    if (!/지금은 유료 서비스를 판매하지 않습니다/.test(billingHtml)) err("billing-terms.html에 미판매 고지가 없습니다");
    if (!/<meta name="robots" content="noindex/.test(billingHtml)) warn("billing-terms.html에 noindex가 없습니다");
    if (!/청약철회/.test(billingHtml) || !/자동으로 갱신/.test(billingHtml) || !/미성년자/.test(billingHtml) || !/해지/.test(billingHtml)) err("billing-terms.html에 청약철회·자동갱신·해지·미성년자 조항이 모두 있지 않습니다");
    if (/billing-terms\.html/.test(termsHtml) === false) warn("terms.html에서 유료 서비스 안내로 연결되지 않습니다");
    if (/000-00-00000/.test(indexHtml + termsHtml + privacyHtml + billingHtml + biz)) err("사업자 정보 자리표시자(000-00-00000)가 남아 있습니다");
    if (!active) {
      const hit = (indexHtml + termsHtml + privacyHtml + billingHtml).match(/\d{3}-\d{2}-\d{5}/g) || [];
      if (hit.length) err(`미등록 상태인데 사업자등록번호 형식이 화면 파일에 있습니다: ${hit.join(", ")}`);
      say("사업자 정보: 미등록(무료 운영) 상태 · 사업자번호·주소 미표시");
    } else {
      const need = [
        [/representative:\s*"[^"]{2,}"/, "대표자"],
        [/bizNo:\s*"\d{3}-\d{2}-\d{5}"/, "사업자등록번호"],
        [/address:\s*"[^"]{10,}"/, "사업장 주소"],
        [/tel:\s*"0\d{1,2}-\d{3,4}-\d{4}"/, "전화번호"],
        [/privacyOfficer:\s*"[^"]{2,}"/, "개인정보 보호책임자"],
      ];
      for (const [re, name] of need) if (!re.test(biz)) err(`BIZ_INFO가 활성 상태인데 ${name} 값이 비었거나 형식이 틀렸습니다`);
      if (!/mailOrderNo:\s*"[^"]+"/.test(biz) && !/mailOrderExempt:\s*true/.test(biz)) err("BIZ_INFO에 통신판매업 신고번호도, 면제 표시도 없습니다");
      say("사업자 정보: 등록 상태 · 필수 항목 확인");
    }
  }
}

/* 결과 ------------------------------------------------------------------- */
for (const s of info) console.log("· " + s);
if (warns.length) {
  console.log(`\n경고 ${warns.length}건`);
  for (const w of warns) console.log("  ! " + w);
}
if (errors.length) {
  console.log(`\n오류 ${errors.length}건`);
  for (const e of errors) console.log("  x " + e);
  process.exit(1);
}
console.log("\n자료 무결성 검사 통과 · 오류 0");
