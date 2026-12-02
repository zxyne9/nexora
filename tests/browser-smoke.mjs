#!/usr/bin/env node
/**
 * NEXORA 브라우저 종합 점검 (CI·배포 전 확인용)
 *
 *   node tests/browser-smoke.mjs                     로컬 정적 서버를 띄워 검사
 *   node tests/browser-smoke.mjs --base https://...  이미 배포된 주소를 검사
 *
 * 확인 항목
 *   · 홈·검색결과·대학/학과 상세·비교·성적분석·입시정보·오류신고 화면이 열리고 오류가 없는지
 *   · 통합 검색(초성·줄임말 포함)과 검색 결과 없음 처리
 *   · 대학 비교 담기·해제
 *   · 성적 입력 후 평균 계산
 *   · 모바일 화면(390px)에서 가로 스크롤이 생기지 않는지
 *   · SEO 기본값(title·description·canonical·OG·JSON-LD)과 404 화면
 *   · 정적 SEO 페이지(대학·학과)와 sitemap·robots
 *   · axe-core 접근성 위반 0 (CDN에서 받아 실행, 실패 시 경고만)
 *
 * 실패가 있으면 종료 코드 1. axe를 못 받으면 접근성만 건너뜁니다.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const ROOT = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const argBase = args.includes("--base") ? args[args.indexOf("--base") + 1] : null;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
};

function serve() {
  return new Promise((resolve) => {
    const srv = createServer(async (req, res) => {
      try {
        let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
        let file = path.join(ROOT, p);
        if (p.endsWith("/")) file = path.join(file, "index.html");
        let body;
        try {
          body = await readFile(file);
        } catch {
          try {
            body = await readFile(path.join(ROOT, "404.html"));
            res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
            res.end(body);
            return;
          } catch {
            res.writeHead(404);
            res.end("not found");
            return;
          }
        }
        res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
        res.end(body);
      } catch {
        res.writeHead(500);
        res.end("error");
      }
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

const fails = [];
const warns = [];
const notes = [];
const ok = (m) => notes.push("ok   " + m);
const bad = (m) => fails.push(m);
const warn = (m) => warns.push(m);

let srv = null;
let base = argBase;
if (!base) {
  srv = await serve();
  base = `http://127.0.0.1:${srv.address().port}`;
}
base = base.replace(/\/$/, "");

// CI에서는 npx playwright install chromium 으로 받은 브라우저를, 로컬에서는 CHROME_PATH를 씁니다.
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));
page.on("console", (m) => {
  if (m.type() === "error" && !/favicon|Failed to load resource/i.test(m.text())) pageErrors.push("console: " + m.text().slice(0, 200));
});

const go = async (hash, wait = 1200) => {
  await page.goto(base + "/" + hash, { waitUntil: "load", timeout: 45000 });
  try {
    await page.waitForFunction(() => document.querySelector("#app h1") || document.querySelector("#app .notice"), null, { timeout: 15000 });
  } catch {}
  await page.waitForTimeout(wait);
};

/* 1. 홈 ------------------------------------------------------------------ */
await go("#/");
// 홈은 HTML에 정적 hero가 먼저 있고 자바스크립트가 본문을 채웁니다. 링크가 채워질 때까지 기다립니다.
await page.waitForFunction(() => document.querySelectorAll("#app a").length > 20, null, { timeout: 15000 }).catch(() => {});
const home = await page.evaluate(() => ({
  h1: (document.querySelector("#app h1") || {}).textContent || "",
  cards: document.querySelectorAll("#app a").length,
  nav: document.querySelectorAll("#nav a.m").length,
  title: document.title,
  desc: (document.querySelector('meta[name="description"]') || {}).content || "",
  canonical: (document.querySelector('link[rel="canonical"]') || {}).href || "",
  og: (document.querySelector('meta[property="og:image"]') || {}).content || "",
  ld: document.querySelectorAll('script[type="application/ld+json"]').length,
}));
home.h1 && home.cards > 10 ? ok(`홈 렌더(h1 "${home.h1.trim().slice(0, 20)}", 링크 ${home.cards})`) : bad("홈 화면이 비어 있습니다");
home.nav >= 10 ? ok(`상단 메뉴 ${home.nav}개`) : bad(`상단 메뉴 ${home.nav}개`);
home.canonical === "https://nexora-blue-eight.vercel.app/" ? ok("canonical") : bad(`canonical 이상: ${home.canonical}`);
home.desc.length >= 60 ? ok(`설명 ${home.desc.length}자`) : bad("메타 설명이 짧습니다");
home.og ? ok("og:image") : bad("og:image 없음");
home.ld >= 1 ? ok(`구조화 데이터 ${home.ld}개`) : bad("구조화 데이터 없음");

/* 2. 검색 ---------------------------------------------------------------- */
for (const [q, min] of [["행정학과", 1], ["ㅎㅈ", 1], ["미컴", 1], ["서울", 5]]) {
  await page.goto(base + "/#/", { waitUntil: "load" });
  await page.waitForTimeout(600);
  const n = await page.evaluate(
    (qq) => {
      const r = search(qq);
      return r ? r.length : 0;
    },
    q
  );
  n >= min ? ok(`검색 "${q}" → ${n}건`) : bad(`검색 "${q}" 결과 ${n}건`);
}
await go("#/s/없는검색어테스트/");
const none = await page.evaluate(() => document.querySelector("#app").textContent);
/결과가 없|결과 없음|없습니다|찾지 못/.test(none) ? ok("검색 결과 없음 안내") : warn("검색 결과 없음 안내 문구를 확인하지 못했습니다");

/* 3. 상세 페이지 --------------------------------------------------------- */
for (const [hash, label] of [["#/d/서울대학교", "대학 상세"], ["#/d/행정학과", "학과 상세"], ["#/t/학과", "학과 목록"], ["#/t/대학", "대학 목록"]]) {
  await go(hash, 1500);
  const r = await page.evaluate(() => ({ h1: (document.querySelector("#app h1") || {}).textContent || "", len: document.querySelector("#app").innerHTML.length }));
  r.h1 && r.len > 2000 ? ok(`${label} 렌더("${r.h1.trim().slice(0, 24)}", ${r.len}B)`) : bad(`${label} 렌더 실패`);
}

/* 4. 비교 ---------------------------------------------------------------- */
await page.goto(base + "/#/compare", { waitUntil: "load" });
await page.evaluate(() => {
  ls.set("cp", { 대학: ["서울대학교", "연세대학교"], 학과: [] });
});
await page.reload({ waitUntil: "load" });
await page.waitForSelector("#app table.cmp th", { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(1500);
const cmp = await page.evaluate(() => document.querySelectorAll("#app table.cmp th").length);
cmp >= 3 ? ok(`대학 비교 표 열 ${cmp}개`) : bad(`대학 비교 표가 비어 있음(${cmp})`);

/* 5. 성적 분석 ----------------------------------------------------------- */
await go("#/analysis", 1500);
const calc = await page.evaluate(() => {
  const p = prof();
  p.yr = "2";
  p.sc = "9";
  p.sem = { "1-1": "2.4", "1-2": "2.2", "2-1": "2.1" };
  p.sub = { 국어: "2.3", 수학: "2.6", 영어: "2.0", 사회: "2.1", 과학: "2.5" };
  ls.set("prof", p);
  const s = stats(prof());
  return { all: s.all, main: s.main, mx: s.mx };
});
Math.abs(calc.all - 2.2333) < 0.01 ? ok(`학기 평균 ${calc.all.toFixed(2)} (9등급제)`) : bad(`평균 계산 이상: ${calc.all}`);
Math.abs(calc.main - 2.3) < 0.01 ? ok(`교과 평균 ${calc.main.toFixed(2)}`) : bad(`교과 평균 이상: ${calc.main}`);

/* 6. 입시정보·오류신고·404 ---------------------------------------------- */
for (const [hash, label] of [["#/admission", "입시 정보"], ["#/feedback", "오류 신고"], ["#/roadmap", "진학 로드맵"], ["#/grade", "등급제 안내"]]) {
  await go(hash, 1200);
  const len = await page.evaluate(() => document.querySelector("#app").innerHTML.length);
  len > 800 ? ok(`${label} 화면(${len}B)`) : bad(`${label} 화면이 비어 있음`);
}
await go("#/no-such-page", 800);
const nf = await page.evaluate(() => document.querySelector("#app").textContent);
/찾을 수 없습니다/.test(nf) ? ok("없는 주소 안내") : bad("없는 주소에서 안내가 나오지 않음");

/* 7. 모바일 -------------------------------------------------------------- */
const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const mp = await mctx.newPage();
await mp.goto(base + "/#/", { waitUntil: "load" });
await mp.waitForTimeout(1500);
const mob = await mp.evaluate(() => ({
  scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  tabbar: getComputedStyle(document.querySelector("#tb")).display,
}));
mob.scrollX <= 2 ? ok("모바일 가로 넘침 없음") : bad(`모바일 가로 넘침 ${mob.scrollX}px`);
mob.tabbar !== "none" ? ok("모바일 하단 메뉴 표시") : warn("모바일 하단 메뉴가 숨겨져 있음");
await mctx.close();

/* 7-2. 검색(초성·줄임말·영문·오타) · 내신 분석 · 교사용 ------------------ */
await go("#/");
const ph = await page.evaluate(() => (document.querySelector("#sq") || {}).placeholder || "");
/초성/.test(ph) && /줄임말/.test(ph) ? ok(`검색창 안내 문구 "${ph}"`) : bad(`검색창 안내 문구가 "${ph}"`);
const sugg = await page.evaluate(() => [...document.querySelectorAll(".kwrow.sbx")].map((x) => x.textContent.slice(0, 6)));
sugg.some((x) => x.includes("최근")) && sugg.some((x) => x.includes("인기"))
  ? ok("검색창 아래 최근·인기 검색어")
  : bad("검색창 아래 최근·인기 검색어 없음");
const sTop = async (q) => page.evaluate((q) => (typeof search === "function" ? search(q).slice(0, 2).map((x) => x.e.n) : []), q);
for (const [q, want] of [["ㄱㄹㄷ", "고려대학교"], ["ㄱㄱㄷ", "건국대학교"], ["고대", "고려대학교"], ["시립대", "서울시립대학교"], ["연대", "연세대학교"], ["yonsei", "연세대학교"], ["고려대하교", "고려대학교"]]) {
  const r = await sTop(q);
  r[0] === want ? ok(`검색 "${q}" → ${want}`) : bad(`검색 "${q}" 첫 결과가 ${r[0] || "없음"}(기대 ${want})`);
}
/* 초성이 같은 대학(서경대·서강대)이 둘 다 결과에 있어야 합니다. */
const sg = await page.evaluate(() => (typeof search === "function" ? search("ㅅㄱㄷ").map((x) => x.e.n) : []));
["서경대학교", "서강대학교"].every((n) => sg.includes(n))
  ? ok(`초성 "ㅅㄱㄷ" → 서경대·서강대 모두 노출(${sg.slice(0, 3).join(", ")})`)
  : bad(`초성 "ㅅㄱㄷ" 결과 누락: ${sg.slice(0, 6).join(", ") || "없음"}`);
const weird = await page.evaluate(() => [search("!!!"), search("ㅁㅁㅁㅁ"), search(" ")].map((x) => x.length));
weird.every((n) => n === 0) ? ok("특수문자·없는 초성 검색 안전") : bad(`특수문자 검색 결과 ${weird.join(",")}`);

await page.evaluate(() => { const p = JSON.parse(localStorage.getItem("prof") || "{}"); p.sc = "9"; localStorage.setItem("prof", JSON.stringify(p)); });
await go("#/grades", 900);
await page.fill("#gs_csv", "2,1,수학,공통수학1,4,2\n2,1,영어,공통영어1,4,3\n2,2,수학,수학Ⅰ,4,1\n2,2,국어,문학,4,2");
await page.click("[data-gsimport]");
await page.waitForTimeout(700);
const gsum = await page.evaluate(() => {
  const t = document.body.innerText.replace(/\n+/g, "|");
  return { avg: (t.match(/이수단위 가중 평균\|([\d.]+)/) || [])[1], n: (t.match(/과목 수\|(\d+)개/) || [])[1], sec: ["학기별 변화", "교과별 분석", "입결과 비교"].every((x) => t.includes(x)) };
});
gsum.avg === "2.00" && gsum.n === "4" && gsum.sec
  ? ok(`내신 분석(과목 4개 · 가중 평균 ${gsum.avg} · 학기·교과·비교 표)`)
  : bad(`내신 분석 이상(평균 ${gsum.avg}, 과목 ${gsum.n}, 표 ${gsum.sec})`);
const mixWarn = await page.evaluate(() => document.body.innerText.includes("등급제"));
mixWarn ? ok("내신 분석 등급제 표기") : warn("내신 분석 등급제 안내 없음");

await go("#/teacher", 900);
await page.click('[data-twt="io"]');
await page.waitForTimeout(300);
await page.fill("#tw_stu_csv", "1,김하늘\n2,이준\n3,박서연");
await page.click("[data-twistu]");
await page.waitForTimeout(500);
await page.fill("#tw_sc_csv", "1,김하늘,공통수학1,2-1,4,2\n2,이준,공통수학1,2-1,4,3\n3,박서연,공통수학1,2-1,4,1");
await page.click("[data-twisc]");
await page.waitForTimeout(500);
await page.click('[data-twt="analysis"]');
await page.waitForTimeout(600);
const twOk = await page.evaluate(() => {
  const t = document.body.innerText.replace(/\n+/g, "|");
  return { a: t.includes("과목별 현황"), s: t.includes("학생별 가중 평균"), n: t.includes("3명"), local: t.includes("이 브라우저") };
});
twOk.a && twOk.s && twOk.n && twOk.local ? ok("교사용 반·학생·성적·분석(CSV 가져오기)") : bad(`교사용 화면 이상 ${JSON.stringify(twOk)}`);
const twMode = await page.evaluate(() => {
  const chips = [...document.querySelectorAll("[data-twmode]")].map((x) => x.dataset.twmode);
  return { chips, localOn: !!document.querySelector('[data-twmode="local"].on'), srv: document.body.innerText.includes("서버 저장") };
});
twMode.chips.includes("local") && twMode.localOn && twMode.srv
  ? ok("교사용 저장 위치 선택(로컬 기본 · 서버 저장 안내)")
  : bad(`교사용 저장 위치 선택 이상 ${JSON.stringify(twMode)}`);

await go("#/t/대학", 900);
const logoImgs = await page.evaluate(() => document.querySelectorAll(".lgb img").length);
logoImgs === 0 ? ok("대학 로고 이미지 0개(텍스트 배지 전용)") : bad(`대학 로고 이미지 ${logoImgs}개 남음`);
const broken = await page.evaluate(() => [...document.querySelectorAll(".lgb img")].filter((i) => i.complete && i.naturalWidth === 0).length);
broken === 0 ? ok("대학 로고 깨진 이미지 0") : bad(`깨진 로고 ${broken}개`);
const badges = await page.evaluate(() => document.querySelectorAll(".lgb.tx").length);
badges > 0 ? ok(`이름 배지 로고 ${badges}개 표시`) : warn("이름 배지 로고가 보이지 않음");

/* 8. 정적 SEO 페이지 ----------------------------------------------------- */
for (const p of ["/university/", "/department/"]) {
  const r = await page.goto(base + p, { waitUntil: "load" });
  const n = await page.evaluate(() => document.querySelectorAll("main a").length);
  r.status() === 200 && n > 10 ? ok(`${p} 목록 ${n}링크`) : bad(`${p} 목록 이상(status ${r.status()}, 링크 ${n})`);
}
const uniPage = await page.goto(base + "/university/seoul-national-university/", { waitUntil: "load" });
const up = await page.evaluate(() => ({
  title: document.title,
  h1: (document.querySelector("h1") || {}).textContent || "",
  canonical: (document.querySelector('link[rel="canonical"]') || {}).href || "",
  ld: document.querySelectorAll('script[type="application/ld+json"]').length,
  links: document.querySelectorAll("main a").length,
}));
uniPage.status() === 200 && up.h1.includes("서울대학교") && up.ld >= 1 && up.links > 10
  ? ok(`대학 정적 페이지(${up.links}링크, canonical ${up.canonical.endsWith("/") ? "ok" : up.canonical})`)
  : bad(`대학 정적 페이지 이상(status ${uniPage.status()}, h1 "${up.h1}")`);
const sitemap = await (await page.request.get(base + "/sitemap.xml")).text();
const locs = (sitemap.match(/<loc>/g) || []).length;
locs >= 250 ? ok(`sitemap ${locs} URL`) : bad(`sitemap URL ${locs}개`);
const robots = await (await page.request.get(base + "/robots.txt")).text();
/Sitemap:/.test(robots) ? ok("robots.txt sitemap 표기") : bad("robots.txt에 sitemap 없음");

/* 9. 접근성(axe) --------------------------------------------------------- */
try {
  const axeSrc = await (await page.request.get("https://cdn.jsdelivr.net/npm/axe-core@4.10.2/axe.min.js")).text();
  for (const h of ["#/", "#/d/행정학과", "#/admission", "#/feedback", "#/analysis", "#/grades", "#/teacher"]) {
    await go(h, 1200);
    await page.waitForTimeout(600);
    await page.addScriptTag({ content: axeSrc });
    const v = await page.evaluate(async () => {
      const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] } });
      return r.violations.map((x) => `${x.id}(${x.nodes.length})`);
    });
    v.length ? bad(`접근성 ${h}: ${v.join(", ")}`) : ok(`접근성 ${h} 위반 0`);
  }
  await page.goto(base + "/university/seoul-national-university/", { waitUntil: "load" });
  await page.addScriptTag({ content: axeSrc });
  const sv = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] } });
    return r.violations.map((x) => `${x.id}(${x.nodes.length})`);
  });
  sv.length ? bad(`접근성 정적 페이지: ${sv.join(", ")}`) : ok("접근성 정적 페이지 위반 0");
} catch (e) {
  warn("axe-core를 불러오지 못해 접근성 검사를 건너뜁니다: " + String(e).slice(0, 80));
}

/* 10. 콘솔 오류 ---------------------------------------------------------- */
// axe-core는 내부적으로 Function 문자열 실행을 쓰므로, CSP(unsafe-eval 금지) 환경에서는
// 검사 도구 쪽 오류만 걸러냅니다. 사이트 코드 오류가 아닙니다.
const realErrors = pageErrors.filter((e) => !/favicon/.test(e) && !/unsafe-eval/.test(e));
realErrors.length ? bad(`브라우저 오류 ${realErrors.length}건: ${realErrors.slice(0, 3).join(" / ")}`) : ok("브라우저 콘솔 오류 없음");

await browser.close();
if (srv) srv.close();

for (const n of notes) console.log(n);
for (const w of warns) console.log("warn " + w);
for (const f of fails) console.log("FAIL " + f);
console.log(`\n${base} · 통과 ${notes.length} · 경고 ${warns.length} · 실패 ${fails.length}`);
process.exit(fails.length ? 1 : 0);
