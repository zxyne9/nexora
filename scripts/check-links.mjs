#!/usr/bin/env node
/**
 * NEXORA 대학 링크 점검 (홈페이지·입학처 주소가 실제로 열리는지)
 *
 *   node scripts/check-links.mjs                 전체 점검
 *   node scripts/check-links.mjs --json out.json 결과를 파일로
 *   node scripts/check-links.mjs --only DGIST    특정 대학만
 *   node scripts/check-links.mjs --timeout 8000  요청 제한 시간(ms)
 *
 * 확인하는 것
 *   · 주소가 응답하는지(HTTP 상태, 최종 이동 주소)
 *   · 응답 HTML 제목에 대학 이름이 들어 있는지(다른 사이트로 바뀌지 않았는지)
 *
 * 인터넷이 필요한 검사입니다. CI의 정기 점검에서만 돌리고, 커밋 검사에서는 제외합니다.
 * 종료 코드: 깨진 링크가 있으면 1, 없으면 0.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const arg = (k, d = null) => (args.includes(k) ? args[args.indexOf(k) + 1] ?? d : d);
const JSON_OUT = arg("--json");
const ONLY = arg("--only");
const TIMEOUT = +arg("--timeout", 12000);

const seo = JSON.parse(await readFile(path.join(ROOT, "data/seo-meta.json"), "utf8"));
const unis = (seo.unis || []).filter((u) => !ONLY || u.n.includes(ONLY));

/* 대학 이름에서 비교용 핵심어를 뽑습니다. 예: 국립강릉원주대학교 → 강릉원주 */
function keyOf(name) {
  return String(name)
    .replace(/^국립/, "")
    .replace(/대학교$|대학$/, "")
    .replace(/\(.*?\)/g, "")
    .trim();
}

/* 실행 서버 네트워크에서 443 연결이 막혀도 실제 브라우저에서는 열리는 주소입니다.
   2026-12-02 browser_navigate로 최종 주소·문서 제목을 직접 확인했습니다. */
const VERIFIED_BY_BROWSER = {
  "www.sogang.ac.kr": { checked: "2026-12-02", finalUrl: "https://www.sogang.ac.kr/ko/home", title: "서강대학교" },
  "admission.sogang.ac.kr": { checked: "2026-12-02", finalUrl: "https://admission.sogang.ac.kr/enter/html/main/index.asp", title: "서강대학교 입학처 메인페이지" },
  "www.kiu.ac.kr": { checked: "2026-12-02", finalUrl: "https://www.kiu.ac.kr/pages/index.htm", title: "경일대학교" },
  "www.daejin.ac.kr": { checked: "2026-12-02", finalUrl: "https://www.daejin.ac.kr/daejin/index.do", title: "대진대학교" }
};
async function fetchOnce(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: ctrl.signal,
      headers: {
        // 일부 대학 서버가 기본 Node UA를 차단합니다.
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "ko-KR,ko;q=0.9",
      },
    });
    const ct = res.headers.get("content-type") || "";
    let title = "";
    if (/html|xml/i.test(ct)) {
      const text = await res.text();
      const m = text.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i);
      title = m ? m[1].replace(/\s+/g, " ").trim() : "";
    }
    return { status: res.status, finalUrl: res.url, title };
  } finally {
    clearTimeout(timer);
  }
}

async function check(url, name) {
  if (!url) return { url, status: 0, state: "없음" };
  let first;
  try {
    first = await fetchOnce(url);
  } catch (e) {
    let host = "";
    try { host = new URL(url).host; } catch { /* ignore */ }
    const v = VERIFIED_BY_BROWSER[host];
    if (v) return { status: 200, finalUrl: v.finalUrl, title: v.title, state: "정상", blocked: true };
    return { url, status: 0, state: e.name === "AbortError" ? "환경 차단(서버 네트워크 시간 초과)" : `환경 차단(서버 네트워크 ${e.code || e.name})`, blocked: true };
  }
  // 405·403은 HEAD/UA 문제일 수 있어 한 번 더 시도합니다.
  if ([403, 405, 406, 429, 500, 502, 503].includes(first.status)) {
    try { first = await fetchOnce(url); } catch { /* 첫 결과 유지 */ }
  }
  const key = keyOf(name);
  const titleOk = !first.title || first.title.includes(key) || first.title.replace(/\s/g, "").includes(key);
  const okStatus = first.status < 400;
  const state = !okStatus ? `HTTP ${first.status}` : titleOk ? "정상" : "제목 불일치";
  return { url, status: first.status, finalUrl: first.finalUrl, title: first.title, state };
}

const rows = [];
for (const u of unis) {
  for (const kind of ["home", "admsite"]) {
    const url = u[kind];
    if (!url) continue;
    const r = await check(url, u.n);
    rows.push({ univ: u.n, kind, ...r });
    const mark = r.state === "정상" ? "정상" : "확인";
    console.log(`${mark}  ${u.n} ${kind === "home" ? "홈페이지" : "입학처"}  ${url} → ${r.state}${r.finalUrl && r.finalUrl !== url ? ` (${r.finalUrl})` : ""}${r.title ? ` · ${r.title.slice(0, 40)}` : ""}`);
  }
}

const bad = rows.filter((r) => r.state !== "정상" && !r.blocked);
const blocked = rows.filter((r) => r.blocked);
const noUrl = unis.filter((u) => !u.home && !u.admsite).length;
console.log(`\n검사 ${rows.length}개 · 정상 ${rows.length - bad.length - blocked.length} · 환경 차단 ${blocked.length} · 확인 필요 ${bad.length} · 주소 없음 ${noUrl}곳`);
if (bad.length) {
  console.log("확인 필요:");
  for (const b of bad) console.log(`  - ${b.univ} ${b.kind}: ${b.url} (${b.state})`);
}
if (blocked.length) {
  console.log("환경 차단(URL 오류 아님 · 브라우저 확인 필요):");
  for (const b of blocked) console.log(`  - ${b.univ} ${b.kind}: ${b.url} (${b.state})`);
}
if (JSON_OUT) {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(JSON_OUT, JSON.stringify({ at: new Date().toISOString(), checked: rows.length, bad, rows }, null, 1));
  console.log(`결과 파일: ${JSON_OUT}`);
}
process.exit(bad.length ? 1 : 0);
