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
const FRESH = JSON.parse(await readFile(path.join(ROOT, "data/freshness.json"), "utf8"));
const CHECKED = (FRESH._meta || {}).checkedAt || "";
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

/* 3-2. 대학 상세 설치학과 검색(부분·초성·입결 표 연동) -------------------- */
await go("#/d/경희대학교", 2200);
const udq = await page.evaluate(() => ({
  input: !!document.querySelector("#udq"),
  chips: document.querySelectorAll("#udlist [data-ud]").length,
  rows: document.querySelectorAll("#app tr[data-dept]").length,
  msg: (document.querySelector("#udqmsg") || {}).textContent || "",
}));
udq.input && udq.chips > 30
  ? ok(`대학 상세 학과 검색창(학과 ${udq.chips}개 · 입결 표 ${udq.rows}행)`)
  : bad(`대학 상세 학과 검색창 이상 ${JSON.stringify(udq)}`);
await page.fill("#udq", "경영");
await page.waitForTimeout(350);
const udq2 = await page.evaluate(() => ({
  chips: [...document.querySelectorAll("#udlist [data-ud]")].filter((x) => !x.classList.contains("off")).length,
  rows: [...document.querySelectorAll("#app tr[data-dept]")].filter((x) => !x.classList.contains("off")).length,
  msg: (document.querySelector("#udqmsg") || {}).textContent || "",
}));
udq2.chips > 0 && udq2.chips < udq.chips && /경영/.test(udq2.msg)
  ? ok(`학과 검색 "경영" → ${udq2.chips}개 · 입결 ${udq2.rows}행 표시`)
  : bad(`학과 검색 "경영" 결과 이상 ${JSON.stringify(udq2)}`);
await page.fill("#udq", "ㄱㅇ");
await page.waitForTimeout(300);
const udq3 = await page.evaluate(() => [...document.querySelectorAll("#udlist [data-ud]")].filter((x) => !x.classList.contains("off")).map((x) => x.getAttribute("data-ud")));
udq3.length && udq3.every((n) => n.slice(0, 2).length && /[가-힣A-Za-z]/.test(n))
  ? ok(`초성 검색 "ㄱㅇ" → ${udq3.length}개(${udq3.slice(0, 3).join(", ")})`)
  : bad('초성 검색 "ㄱㅇ" 결과 없음');
await page.fill("#udq", "없는학과명테스트");
await page.waitForTimeout(300);
const udq4 = await page.evaluate(() => ({
  chips: [...document.querySelectorAll("#udlist [data-ud]")].filter((x) => !x.classList.contains("off")).length,
  empty: document.querySelector("#udempty") ? !document.querySelector("#udempty").hidden : false,
}));
udq4.chips === 0 && udq4.empty ? ok("학과 검색 결과 없음 안내") : bad(`학과 검색 없음 안내 이상 ${JSON.stringify(udq4)}`);
await page.fill("#udq", "");
await page.waitForTimeout(200);

/* 3-2b. 공시 데이터 중심·입학처 공식 입시결과 (2026-12-05) ---------------- */
await go("#/d/경희대학교", 2600);
const offEntry = await page.evaluate(() => {
  const t = (document.querySelector("#app") || {}).textContent || "";
  const rows = document.querySelectorAll("#app table tr").length;
  const a = [...document.querySelectorAll("#app a")].map((x) => x.href).filter((h) => /iphak\.khu\.ac\.kr/.test(h));
  const adigaText = /어디가 공개 입결|대교협 대입정보포털 어디가 「전형 평가기준/.test(t);
  return { head: /입학처 공식 입시결과/.test(t), rows, src: a.length, adigaText, ps: /모집인원·지원자·경쟁률·충원율/.test(t) };
});
offEntry.head && offEntry.rows > 10 && offEntry.src > 0 && !offEntry.adigaText
  ? ok(`대학 상세: 입학처 공식 입시결과 표 ${offEntry.rows}행 · 공식 출처 링크 ${offEntry.src}개 · 어디가 입결 표기 없음(공시 ${offEntry.ps ? "표시" : "확인 필요"})`)
  : bad(`대학 상세 입시결과 표시 이상 ${JSON.stringify(offEntry)}`);
await go("#/d/서울대학교", 2400);
const noEntry = await page.evaluate(() => {
  const t = (document.querySelector("#app") || {}).textContent || "";
  return { notice: /아직 옮겨 싣지 않았습니다/.test(t), link: /입학처/.test(t), ps: /공시/.test(t) };
});
noEntry.notice && noEntry.link && noEntry.ps
  ? ok("미수집 대학: 입결 수치 대신 공시 경쟁률·입학처 링크 안내")
  : bad(`미수집 대학 안내 이상 ${JSON.stringify(noEntry)}`);
await go("#/adm", 2600);
const admPage = await page.evaluate(() => {
  const t = (document.querySelector("#app") || {}).textContent || "";
  return { off: /입학처 공식 자료로 확인한 대학/.test(t), cnt: (t.match(/공식 입시결과/g) || []).length, adiga: /어디가 공개 입결|전문대학포털 공개 입결/.test(t), card: document.querySelectorAll("[data-admcard]").length };
});
admPage.off && admPage.card > 0 && !admPage.adiga
  ? ok(`전형·입시결과 상세: 공식 확인 대학 목록 · 카드 ${admPage.card}장 · 어디가 입결 표기 없음`)
  : bad(`전형·입시결과 상세 이상 ${JSON.stringify(admPage)}`);

/* 3-3. 대학알리미 공시 학과·자료 권리 상태 (2026-12-04) -------------------- */
await go("#/d/경희대학교", 2600);
const pd = await page.evaluate(() => {
  const rows = document.querySelectorAll("[data-pd] tbody tr").length;
  const msg = (document.querySelector("#pdmsg") || {}).textContent || "";
  const head = [...document.querySelectorAll("#app h2")].map((h) => h.textContent).find((t) => /대학알리미 공시 학과/.test(t)) || "";
  const src = [...document.querySelectorAll("[data-pd] .meta")].map((x) => x.textContent).join(" ");
  return { rows, msg, head, src };
});
pd.rows > 0 && /공시 학과 .*개/.test(pd.msg) && /공시 학과/.test(pd.head) && /자료기준일 2024-10-07/.test(pd.src)
  ? ok(`공시 학과 표 ${pd.rows}행 · ${pd.msg.trim()}`)
  : bad(`공시 학과 구간 이상 ${JSON.stringify(pd).slice(0, 300)}`);
await page.fill("#pdq", "경영");
await page.waitForTimeout(400);
const pd2 = await page.evaluate(() => ({
  rows: document.querySelectorAll("[data-pd] tbody tr").length,
  msg: (document.querySelector("#pdmsg") || {}).textContent || "",
}));
pd2.rows > 0 && pd2.rows <= pd.rows && /공시 학과/.test(pd2.msg)
  ? ok(`공시 학과 검색 "경영" → ${pd2.rows}행`)
  : bad(`공시 학과 검색 이상 ${JSON.stringify(pd2)}`);

await go("#/data", 2200);
const rights = await page.evaluate(() => {
  const heads = [...document.querySelectorAll("#app h2")].map((h) => h.textContent);
  const rows = document.querySelectorAll("#app table.cmp tbody tr").length;
  const warn = [...document.querySelectorAll("#app .warn")].map((w) => w.textContent).join(" ");
  return { head: heads.find((t) => /자료 출처·권리 상태/.test(t)) || "", rows, warn };
});
/자료 출처·권리 상태/.test(rights.head) && rights.rows >= 10 && /상업적 이용이 안 되는 자료/.test(rights.warn)
  ? ok(`자료 권리 상태 표 ${rights.rows}행 · 이용 불가 경고 표시`)
  : bad(`자료 권리 상태 구간 이상 ${JSON.stringify(rights).slice(0, 300)}`);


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

await page.evaluate(() => ls.set("cp", { 대학: ["경희대학교", "서울시립대학교", "국민대학교"], 학과: [] }));
await page.reload({ waitUntil: "load" });
await page.waitForSelector("#app table.cmp tbody tr", { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(1600);
const tscmp = await page.evaluate(() => {
  const rows = [...document.querySelectorAll("#app table.cmp tbody tr")].map((tr) => ({ k: tr.cells[0].textContent.trim(), v: [...tr.cells].slice(1).map((c) => c.textContent.trim()) }));
  return { rows: rows.map((r) => r.k), t: document.querySelector("#app").innerText };
});
const need = ["교과 전형", "교과 수능최저", "종합 전형", "종합 수능최저", "면접", "반영교과 · 진로선택"];
need.every((x) => tscmp.rows.includes(x))
  ? ok(`전형 조건 비교 행 ${need.length}개`)
  : bad(`전형 조건 비교 행 누락: ${need.filter((x) => !tscmp.rows.includes(x)).join(", ")}`);
/수능최저|모집요강 확인/.test(tscmp.t) && /학생부교과|학생부종합/.test(tscmp.t)
  ? ok("전형 방법·수능최저·면접 값 표시")
  : bad("전형 조건 비교 값이 비어 있음");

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

/* 5-2. 수시 6장 조합·일정 겹침 ------------------------------------------- */
await go("#/susi", 1800);
await page.evaluate(() => ls.set("susi", []));
await page.reload({ waitUntil: "load" });
await page.waitForSelector("#susiwarn", { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(400);
const susiDisc = await page.evaluate(() => document.body.innerText.includes("참고용 시뮬레이션이며 실제 원서 접수 전 대학별 최종 모집요강과 고사 일정을 직접 확인해야 합니다"));
susiDisc ? ok("수시 6장 참고용 고지") : bad("수시 6장 참고용 고지 없음");
const addSusi = async (u, d, n, dt) => {
  const before = await page.evaluate(() => document.querySelectorAll(".scard").length);
  await page.fill("#susi_u", u);
  await page.waitForTimeout(150);
  await page.fill("#susi_d", d);
  await page.fill("#susi_n", n);
  await page.fill("#susi_dt", dt);
  await page.click("[data-susiadd]");
  await page.waitForFunction((k) => document.querySelectorAll(".scard").length > k, before, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(200);
};
await addSusi("경희대학교", "경영학부", "지역균형전형", "2027-11-20");
await addSusi("서울시립대학교", "경영학부", "고교추천전형", "2027-11-20");
await addSusi("국민대학교", "경영학부", "교과우수자", "2027-11-21");
await addSusi("숭실대학교", "경영학부", "교과우수자", "11월 중순");
await addSusi("세종대학교", "경영학부", "지역균형", "2027-12-01");
await addSusi("단국대학교", "경영학부", "지역균형", "2027-12-02");
const susi6 = await page.evaluate(() => ({ n: (ls.get("susi", []) || []).length, cards: document.querySelectorAll(".scard").length, warn: (document.querySelector("#susiwarn") || {}).innerText || "" }));
susi6.n === 6 && susi6.cards === 6 ? ok("수시 카드 6장 담기") : bad(`수시 카드 ${susi6.n}장(화면 ${susi6.cards})`);
/같은 날/.test(susi6.warn) && /겹침/.test(susi6.warn) ? ok("같은 날 일정 겹침 경고") : bad("일정 겹침 경고 없음: " + susi6.warn.slice(0, 80));
/이틀 연속|시기가 겹/.test(susi6.warn) ? ok("연속·같은 달 일정 경고") : bad("연속·같은 달 경고 없음");
await addSusi("인하대학교", "경영학부", "지역균형", "2027-12-03");
const susi7 = await page.evaluate(() => (ls.get("susi", []) || []).length);
susi7 === 6 ? ok("수시 7장째 담기 차단") : bad(`수시 카드가 ${susi7}장까지 담김`);
await page.evaluate(() => {
  ls.set("susi", [{ id: "a", u: "경희대학교", d: "경영학부", t: "교과", dt: "" }, { id: "b", u: "경희대학교", d: "경제학부", t: "교과", dt: "" }]);
});
await page.reload({ waitUntil: "load" });
await page.waitForSelector("#susiwarn", { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(400);
const susiDup = await page.evaluate(() => (document.querySelector("#susiwarn") || {}).innerText || "");
/두 번 담았습니다/.test(susiDup) ? ok("같은 대학 중복 담기 경고") : bad("같은 대학 중복 경고 없음");
await page.evaluate(() => ls.set("susi", []));

/* 6. 입시정보·오류신고·404 ---------------------------------------------- */
for (const [hash, label] of [["#/admission", "입시 정보"], ["#/feedback", "오류 신고"], ["#/roadmap", "진학 로드맵"], ["#/grade", "등급제 안내"]]) {
  await go(hash, 1200);
  await page.waitForFunction(() => (document.querySelector("#app")?.innerHTML.length || 0) > 800, null, { timeout: 9000 }).catch(() => {});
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
await mp.goto(base + "/#/d/경희대학교", { waitUntil: "load" });
await mp.waitForTimeout(2200);
await mp.fill("#udq", "경영").catch(() => {});
await mp.waitForTimeout(400);
const mobS = await mp.evaluate(() => ({
  sx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  w: document.querySelector("#udq") ? Math.round(document.querySelector("#udq").getBoundingClientRect().width) : 0,
  vis: [...document.querySelectorAll("#udlist [data-ud]")].filter((x) => !x.classList.contains("off")).length,
}));
mobS.sx <= 2 && mobS.w > 100 && mobS.w < 390 && mobS.vis > 0
  ? ok(`모바일 학과 검색(넓이 ${mobS.w}px · ${mobS.vis}개 · 넘침 없음)`)
  : bad(`모바일 학과 검색 이상 ${JSON.stringify(mobS)}`);
await mp.goto(base + "/#/susi", { waitUntil: "load" });
await mp.waitForTimeout(1600);
const mobSusi = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
mobSusi <= 2 ? ok("모바일 수시 6장 넘침 없음") : bad(`모바일 수시 6장 넘침 ${mobSusi}px`);
await mctx.close();

/* 7-2. 검색(초성·줄임말·영문·오타) · 내신 분석 · 교사용 ------------------ */
await go("#/");
const ph = await page.evaluate(() => {
  const i = document.querySelector("#sq"), h = document.querySelector("#hq");
  const l = document.querySelector('label[for="sq"]');
  return { ph: (i || {}).placeholder || "", hph: (h || {}).placeholder || "", label: (l ? l.textContent : "") + " " + ((i && i.getAttribute("aria-label")) || "") };
});
ph.ph === "대학 · 학과 · 입시 정보를 검색하세요" && /초성/.test(ph.label) && /줄임말/.test(ph.label)
  ? ok(`헤더 검색창 안내 "${ph.ph}" · 라벨 "초성·줄임말"`)
  : bad(`헤더 검색창 안내 문구가 "${ph.ph}" / 라벨 "${ph.label.trim()}"`);
ph.hph === "대학 · 학과 · 입시 정보를 검색하세요" ? ok(`메인 검색창 안내 "${ph.hph}"`) : bad(`메인 검색창 안내 문구가 "${ph.hph}"`);
const sugg = await page.evaluate(() => ({
  labels: [...document.querySelectorAll("#app .home-term>b")].map((x) => x.textContent),
  chips: [...document.querySelectorAll("#app .home-term .kwchip")].map((x) => x.getAttribute("href") || ""),
}));
sugg.labels.includes("인기 검색어") && sugg.chips.filter((x) => /^#\/s\//.test(x)).length >= 5
  ? ok(`메인 검색창 아래 인기 검색어 칩 ${sugg.chips.length}개(검색 결과 연결)`)
  : bad(`인기 검색어 칩 이상 ${JSON.stringify(sugg).slice(0, 120)}`);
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

/* 8-2. 자료 출처·저작권 -------------------------------------------------- */
await go("#/sources", 1600);
await page.waitForSelector("#app table.cmp tbody tr", { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(300);
const srcp = await page.evaluate(() => ({
  h1: (document.querySelector("#app h1") || {}).textContent || "",
  rows: document.querySelectorAll("#app table.cmp tbody tr").length,
  t: document.querySelector("#app").innerText,
}));
srcp.h1.includes("자료 출처") && srcp.rows >= 16
  ? ok(`자료 출처 화면(출처·공공누리 표 ${srcp.rows}행)`)
  : bad(`자료 출처 화면 이상(h1 "${srcp.h1}", ${srcp.rows}행)`);
/공공누리/.test(srcp.t) && /어디가/.test(srcp.t) && /문의/.test(srcp.t)
  ? ok("공공누리·어디가 문의 안내")
  : bad("공공누리·어디가 문의 안내 없음");

/* 8-3. 사업자 정보(BIZ_INFO) -------------------------------------------- */
await go("#/", 1200);
const bizHome = await page.evaluate(() => {
  const t = document.body.innerText;
  return {
    line: (document.querySelector("#ft") || {}).innerText || "",
    htm: document.documentElement.outerHTML,
    num: (t.match(/\d{3}-\d{2}-\d{5}/) || [])[0] || "",
    hasScript: !!document.querySelector('script[src="biz-info.js"]'),
    api: typeof window.NEXORA_BIZ,
  };
});
bizHome.hasScript && bizHome.api === "object" ? ok("사업자 정보 모듈(biz-info.js) 로드") : bad(`사업자 정보 모듈 로드 실패(${bizHome.api})`);
!bizHome.num ? ok("미등록 상태: 화면에 사업자등록번호 없음") : bad(`미등록인데 사업자등록번호 노출: ${bizHome.num}`);
/무료로 운영 중/.test(bizHome.line) ? ok("푸터에 무료 운영 안내 표시") : bad(`푸터 사업자 안내 없음: ${bizHome.line.slice(-80)}`);
await go("#/about", 1200);
const bizAbout = await page.evaluate(() => ({
  h: !!document.querySelector("#biz"),
  t: (document.querySelector("#biz") ? document.querySelector("#biz").parentElement.innerText : ""),
}));
bizAbout.h && /무료로 운영하고 있습니다/.test(bizAbout.t) ? ok("서비스 안내 사업자 정보 절(무료 운영 안내)") : bad("서비스 안내 사업자 정보 절 없음");
await page.goto(base + "/billing-terms.html", { waitUntil: "load" });
await page.waitForTimeout(600);
const bill = await page.evaluate(() => ({
  h1: (document.querySelector("h1") || {}).textContent || "",
  t: document.body.innerText,
  robots: (document.querySelector('meta[name="robots"]') || {}).content || "",
  biz: !!document.querySelector('[data-biz="full"]'),
  num: (document.body.innerText.match(/\d{3}-\d{2}-\d{5}/) || [])[0] || "",
}));
bill.h1.includes("유료 서비스 안내") ? ok("유료 서비스 안내 페이지") : bad(`유료 서비스 안내 제목 이상(${bill.h1})`);
/지금은 유료 서비스를 판매하지 않습니다/.test(bill.t) && /청약철회/.test(bill.t) && /해지/.test(bill.t) && /미성년자/.test(bill.t)
  ? ok("미판매 고지·청약철회·해지·미성년자 조항")
  : bad("유료 서비스 안내 필수 조항 누락");
/미정|상품명|가격/.test(bill.t) && !bill.num ? ok("미등록 상태: 유료 안내에도 사업자번호 없음") : bad(`유료 안내 사업자번호 노출(${bill.num})`);
/^noindex/.test(bill.robots) ? ok("유료 안내 noindex(판매 개시 전 검색 노출 방지)") : warn("유료 안내에 noindex 없음");
await page.goto(base + "/terms.html", { waitUntil: "load" });
await page.waitForTimeout(500);
const termsBiz = await page.evaluate(() => ({
  t: document.body.innerText,
  link: !!document.querySelector('a[href="/billing-terms.html"]'),
  num: (document.body.innerText.match(/\d{3}-\d{2}-\d{5}/) || [])[0] || "",
}));
termsBiz.link ? ok("이용약관 → 유료 서비스 안내 연결") : bad("이용약관에 유료 서비스 안내 링크 없음");
/무료로 운영 중/.test(termsBiz.t) && !termsBiz.num ? ok("이용약관 푸터: 무료 운영 안내(사업자번호 없음)") : bad("이용약관 푸터 사업자 표시 이상");

/* 8-4. 2026-12-03 P1: 화면 설정·로그인·계정 ------------------------------ */
await page.evaluate(() => { try { localStorage.removeItem("nxs"); localStorage.removeItem("nexora_rem_email"); } catch (e) {} });
await go("#/settings", 1200);
await page.waitForSelector('[data-set="theme:dark"]', { timeout: 15000 }).catch(() => {});
const setUI = await page.evaluate(() => ({
  h1: (document.querySelector("#app h1") || {}).textContent || "",
  themes: document.querySelectorAll('[data-set^="theme:"]').length,
  fs: document.querySelectorAll('[data-set^="fs:"]').length,
  toggles: document.querySelectorAll("[data-settoggle]").length,
}));
setUI.h1.includes("화면·데이터") && setUI.themes === 3 && setUI.fs === 3 && setUI.toggles === 4
  ? ok("화면 설정: 테마 3·글자 크기 3·표시 옵션 4")
  : bad(`화면 설정 컨트롤 이상 ${JSON.stringify(setUI)}`);
await page.click('[data-set="theme:dark"]');
await page.waitForTimeout(300);
const dk1 = await page.evaluate(() => ({
  th: document.documentElement.dataset.theme,
  bg: getComputedStyle(document.body).backgroundColor,
  meta: (document.querySelector('meta[name="theme-color"]') || {}).content,
  saved: (JSON.parse(localStorage.getItem("nxs") || "{}") || {}).theme,
}));
dk1.th === "dark" && dk1.saved === "dark" && dk1.bg === "rgb(13, 21, 36)" && dk1.meta === "#0D1524"
  ? ok("다크 모드: 적용·저장·theme-color")
  : bad(`다크 모드 이상 ${JSON.stringify(dk1)}`);
await page.reload({ waitUntil: "load" });
await page.waitForSelector('[data-set="theme:dark"]', { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(500);
(await page.evaluate(() => document.documentElement.dataset.theme)) === "dark" ? ok("다크 모드 새로고침 유지") : bad("새로고침 후 다크 모드가 풀림");
await page.click('[data-set="fs:lg"]');
await page.waitForTimeout(250);
const fsBig = await page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
fsBig > 17 ? ok(`글자 크기 크게(${fsBig}px)`) : bad(`글자 크기 크게 미적용(${fsBig}px)`);
await page.click('[data-set="fs:md"]');
await page.check('[data-settoggle="contrast"]');
await page.waitForTimeout(200);
const hc = await page.evaluate(() => ({ a: document.documentElement.dataset.contrast, bg: getComputedStyle(document.body).backgroundColor }));
hc.a === "high" && hc.bg === "rgb(0, 0, 0)" ? ok("고대비 표시(다크)") : bad(`고대비 이상 ${JSON.stringify(hc)}`);
await page.uncheck('[data-settoggle="contrast"]');
await page.check('[data-settoggle="motion"]');
await page.waitForTimeout(150);
(await page.evaluate(() => document.documentElement.dataset.motion)) === "reduce" ? ok("애니메이션 줄이기") : bad("애니메이션 줄이기 미적용");
await page.check('[data-settoggle="compact"]');
await page.waitForTimeout(150);
(await page.evaluate(() => document.documentElement.dataset.compact)) === "1" ? ok("간결형 보기") : bad("간결형 보기 미적용");
await page.click("[data-setreset]");
await page.waitForTimeout(400);
const rs = await page.evaluate(() => ({ th: document.documentElement.dataset.theme, fs: document.documentElement.dataset.fs, compact: !!document.documentElement.dataset.compact, nxs: localStorage.getItem("nxs") }));
rs.th === "light" && rs.fs === "md" && !rs.compact && rs.nxs === "{}" ? ok("화면 설정 초기화") : bad(`설정 초기화 이상 ${JSON.stringify(rs)}`);
await page.emulateMedia({ colorScheme: "dark" });
await page.evaluate(() => setPref("theme", "system"));
await page.waitForTimeout(350);
const sysDark = await page.evaluate(() => document.documentElement.dataset.theme);
await page.emulateMedia({ colorScheme: "light" });
await page.waitForTimeout(350);
const sysLight = await page.evaluate(() => document.documentElement.dataset.theme);
sysDark === "dark" && sysLight === "light" ? ok("시스템 테마: OS 변경 실시간 반영") : bad(`시스템 테마 이상 ${sysDark}/${sysLight}`);
await page.evaluate(() => resetPrefs());

/* 로그인 화면 */
await go("#/login", 1000);
const lgUI = await page.evaluate(() => ({
  rem: !!document.querySelector("#a_rem"), keep: !!document.querySelector("#a_keep"),
  pwt: !!document.querySelector('[data-pwtoggle="a_pw"]'),
  im: (document.querySelector("#a_email") || {}).getAttribute && document.querySelector("#a_email").getAttribute("inputmode"),
  ac: document.querySelector("#a_email") && document.querySelector("#a_email").getAttribute("autocomplete"),
}));
lgUI.rem && lgUI.keep && lgUI.pwt && lgUI.im === "email" && lgUI.ac === "email"
  ? ok("로그인: 아이디 기억·로그인 유지·비밀번호 보기·모바일 키보드")
  : bad(`로그인 화면 구성 이상 ${JSON.stringify(lgUI)}`);
await page.click('[data-pwtoggle="a_pw"]');
await page.waitForTimeout(150);
const pwT = await page.evaluate(() => ({ t: document.querySelector("#a_pw").type, p: document.querySelector('[data-pwtoggle="a_pw"]').getAttribute("aria-pressed") }));
pwT.t === "text" && pwT.p === "true" ? ok("비밀번호 표시/숨기기 토글") : bad(`비밀번호 토글 이상 ${JSON.stringify(pwT)}`);
await page.fill("#a_email", "student@example.com");
await page.click('[data-auth="login"]');
await page.waitForTimeout(500);
const lgErr = await page.evaluate(() => ({ m: (document.querySelector("#authmsg") || {}).innerText || "", inv: document.querySelector("#a_pw").getAttribute("aria-invalid"), busy: document.querySelector('[data-auth="login"]').hasAttribute("aria-busy"), rem: localStorage.getItem("nexora_rem_email") }));
/비밀번호를 입력|이메일 또는/.test(lgErr.m) && lgErr.inv === "true" && lgErr.busy === false && lgErr.rem === null
  ? ok("로그인 오류 안내·로딩 해제·실패 시 이메일 미저장")
  : bad(`로그인 오류 처리 이상 ${JSON.stringify(lgErr)}`);
/* 만 14세 미만 가입 차단·약관 동의 (2026-12-05) */
await go("#/login", 900);
await page.click('#app .tabs button[data-at="signup"]');
await page.waitForTimeout(400);
const signupUI = await page.evaluate(() => ({ bd: !!document.querySelector("#a_bd"), age: !!document.querySelector("#a_age"), terms: !!document.querySelector("#a_terms"), priv: !!document.querySelector("#a_priv"), type: (document.querySelector("#a_bd") || {}).type }));
signupUI.bd && signupUI.age && signupUI.terms && signupUI.priv && signupUI.type === "date"
  ? ok("회원가입: 생년월일 입력·만 14세·약관·개인정보 동의 필드")
  : bad(`회원가입 필드 이상 ${JSON.stringify(signupUI)}`);
let signupReqs = 0;
const countReq = (r) => { if (/\/auth\/v1\/signup/.test(r.url())) signupReqs++; };
page.on("request", countReq);
await page.fill("#a_email", "under14@example.com");
await page.fill("#a_pw", "testpass1234");
await page.fill("#a_bd", "2015-01-01");
await page.check("#a_age"); await page.check("#a_terms"); await page.check("#a_priv");
await page.click('[data-auth="signup"]');
await page.waitForTimeout(700);
const under = await page.evaluate(() => ({ msg: (document.querySelector("#authmsg") || {}).innerText || "", inv: (document.querySelector("#a_bd") || {}).getAttribute && document.querySelector("#a_bd").getAttribute("aria-invalid") }));
under.msg.includes("만 14세 미만") && under.inv === "true" && signupReqs === 0
  ? ok("만 14세 미만: 가입 요청 없이 차단·안내")
  : bad(`만 14세 미만 차단 이상 ${JSON.stringify({ ...under, signupReqs })}`);
await page.fill("#a_bd", "2008-01-01");
await page.uncheck("#a_terms");
await page.click('[data-auth="signup"]');
await page.waitForTimeout(500);
const noTerms = await page.evaluate(() => (document.querySelector("#authmsg") || {}).innerText || "");
noTerms.includes("동의") && signupReqs === 0
  ? ok("약관 미동의: 가입 요청 없이 차단")
  : bad(`약관 미동의 차단 이상 ${JSON.stringify({ noTerms, signupReqs })}`);
page.off("request", countReq);
await page.click('#app .tabs button[data-at="login"]');
await page.waitForTimeout(250);

/* 로그인 중 로딩 표시(서버 응답을 잠시 지연시켜 확인) */
const busyUI = await page.evaluate(() => {
  if (typeof SBC === "undefined" || !SBC) return { skip: true };
  window.__origSign = SBC.auth.signInWithPassword.bind(SBC.auth);
  SBC.auth.signInWithPassword = () => new Promise((r) => setTimeout(() => r({ data: {}, error: { message: "invalid login credentials" } }), 900));
  return { skip: false };
});
if (!busyUI.skip) {
  await page.fill("#a_email", "wait@example.com");
  await page.fill("#a_pw", "12345678");
  await page.click('[data-auth="login"]');
  await page.waitForTimeout(250);
  const b = await page.evaluate(() => ({ busy: document.querySelector('[data-auth="login"]').getAttribute("aria-busy"), txt: document.querySelector('[data-auth="login"]').textContent, dis: document.querySelector('[data-auth="login"]').disabled }));
  b.busy === "true" && b.dis && /로그인 중/.test(b.txt) ? ok("로그인 제출 중 로딩 표시") : bad(`로그인 로딩 표시 이상 ${JSON.stringify(b)}`);
  await page.waitForTimeout(1100);
  const b2 = await page.evaluate(() => ({ busy: document.querySelector('[data-auth="login"]').getAttribute("aria-busy"), dis: document.querySelector('[data-auth="login"]').disabled }));
  !b2.busy && !b2.dis ? ok("로그인 응답 후 버튼 복원") : bad(`로그인 버튼 복원 이상 ${JSON.stringify(b2)}`);
  await page.evaluate(() => { if (window.__origSign) SBC.auth.signInWithPassword = window.__origSign; });
}
/* 로그인 상태 유지: 끄면 sessionStorage, 켜면 localStorage에 세션을 둡니다. */
const keepTest = await page.evaluate(() => {
  if (!window.supabase) return { skip: true };
  const orig = window.supabase.createClient; let cap = null;
  window.supabase.createClient = (u, k, o) => { cap = o; return orig(u, k, o); };
  setKeep(false); mkClient(); const isSess = !!(cap && cap.auth && cap.auth.storage === window.sessionStorage);
  setKeep(true); mkClient(); const isLoc = !!(cap && cap.auth && cap.auth.storage === window.localStorage);
  window.supabase.createClient = orig; return { isSess, isLoc };
});
keepTest.skip
  ? warn("세션 저장 위치를 확인하지 못했습니다(Supabase 라이브러리 없음)")
  : keepTest.isSess && keepTest.isLoc ? ok("로그인 유지 끔=sessionStorage · 켬=localStorage") : bad(`세션 저장 위치 이상 ${JSON.stringify(keepTest)}`);

const rctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const rp = await rctx.newPage();
await rp.addInitScript(() => { try { localStorage.setItem("nexora_rem_email", "saved@example.com"); } catch (e) {} });
await rp.goto(base + "/#/login", { waitUntil: "load" });
await rp.waitForSelector("#a_email", { timeout: 20000 }).catch(() => {});
await rp.waitForTimeout(300);
const remPre = await rp.evaluate(() => ({ v: (document.querySelector("#a_email") || {}).value, c: !!(document.querySelector("#a_rem") || {}).checked }));
remPre.v === "saved@example.com" && remPre.c ? ok("아이디 기억하기: 체크한 이메일만 미리 채움") : bad(`아이디 기억 복원 이상 ${JSON.stringify(remPre)}`);
if (remPre.v === "saved@example.com") {
  await rp.click("[data-remclr]");
  await rp.waitForTimeout(300);
  const remClr = await rp.evaluate(() => ({ v: document.querySelector("#a_email").value, c: document.querySelector("#a_rem").checked, k: localStorage.getItem("nexora_rem_email") }));
  remClr.v === "" && remClr.c === false && remClr.k === null ? ok("저장된 이메일 지우기") : bad(`이메일 지우기 이상 ${JSON.stringify(remClr)}`);
}
await rctx.close();

/* 계정 화면(가짜 세션으로 화면만 검사, 서버 저장 없음) */
const actx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const ap = await actx.newPage();
await ap.goto(base + "/#/", { waitUntil: "load" });
await ap.waitForFunction(() => typeof SBC !== "undefined" && SBC !== null, null, { timeout: 15000 }).catch(() => {});
await ap.waitForTimeout(1200);
for (let i = 0; i < 8; i++) {
  await ap.evaluate(() => {
    SESS = { user: { id: "00000000-0000-0000-0000-000000000000", email: "tester@example.com", created_at: "2026-11-01T00:00:00Z", last_sign_in_at: "2026-12-03T01:00:00Z" } };
    ME = { email: "tester@example.com", role: "user" }; MEE = true;
    ls.set("sv", ["서울대학교", "행정학과"]); ls.set("rc", ["간대"]); ls.set("rv", ["경희대학교"]); ls.set("dn", "지윤");
    location.hash = "#/account"; KEEP = true; route();
  });
  await ap.waitForTimeout(500);
  if (await ap.evaluate(() => !!document.querySelector("#a_dn"))) break;
}
await ap.waitForTimeout(300);
const acc = await ap.evaluate(() => {
  const t = document.querySelector("#app").innerText;
  return {
    h1: (document.querySelector("#app h1") || {}).textContent || "",
    secs: ["프로필", "로그인·보안", "관심 대학·학과", "최근 검색어", "최근 본", "화면·표시 설정", "계정 데이터", "동의 기록", "계정 탈퇴"].filter((x) => t.includes(x)).length,
    dn: !!document.querySelector("#a_dn"), mail: t.includes("tester@example.com"), saved: t.includes("서울대학교"),
  };
});
acc.h1.includes("내 계정") && acc.secs === 9 && acc.dn && acc.mail && acc.saved
  ? ok("내 계정: 프로필·보안·관심 목록·검색 기록·최근 본·표시 설정·데이터·동의·탈퇴")
  : bad(`내 계정 화면 이상 ${JSON.stringify(acc)}`);
await ap.evaluate(() => { document.querySelector("#a_dn").value = "새이름"; });
await ap.click('[data-auth="savedn"]');
await ap.waitForTimeout(500);
(await ap.evaluate(() => ls.get("dn", ""))) === "새이름" ? ok("표시 이름 저장") : bad("표시 이름 저장 실패");
/* 프로필 사진: 등록·미리보기·이미지 아닌 파일 오류·삭제·새로고침 유지 (2026-12-05) */
const png1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
await ap.setInputFiles("#a_av", { name: "me.png", mimeType: "image/png", buffer: png1 });
await ap.waitForTimeout(1200);
const avUp = await ap.evaluate(() => ({
  v: String(ls.get("av", "")).slice(0, 22), len: String(ls.get("av", "")).length,
  imgs: document.querySelectorAll(".acct-av img").length, nav: !!document.querySelector("#nav img.av-n"),
  del: !document.querySelector('[data-auth="avdel"]').hidden,
  alt: (document.querySelector(".acct-av img") || {}).alt || "",
  msg: (document.querySelector("#a_avmsg") || {}).textContent || "",
}));
avUp.v.startsWith("data:image/") && avUp.len <= 120000 && avUp.imgs === 2 && avUp.nav && avUp.del && avUp.alt.includes("프로필 사진") && /저장/.test(avUp.msg)
  ? ok(`프로필 사진 등록: 256×256으로 줄여 저장(${Math.round(avUp.len / 1024)}KB) · 마이페이지·상단 표시`)
  : bad(`프로필 사진 등록 이상 ${JSON.stringify(avUp)}`);
await ap.setInputFiles("#a_av", { name: "note.txt", mimeType: "text/plain", buffer: Buffer.from("not image") });
await ap.waitForTimeout(600);
const avBad = await ap.evaluate(() => ({ msg: (document.querySelector("#a_avmsg") || {}).textContent || "", cls: (document.querySelector("#a_avmsg") || {}).className || "", keep: String(ls.get("av", "")).slice(0, 11) }));
/이미지 파일만/.test(avBad.msg) && /err/.test(avBad.cls) && avBad.keep === "data:image/"
  ? ok("프로필 사진: 이미지가 아닌 파일은 친절한 오류 안내(기존 사진 유지)")
  : bad(`프로필 사진 오류 처리 이상 ${JSON.stringify(avBad)}`);
const avNewPage = await actx.newPage();
await avNewPage.goto(base + "/#/", { waitUntil: "load" });
await avNewPage.waitForTimeout(600);
(await avNewPage.evaluate(() => String(ls.get("av", "")).slice(0, 11))) === "data:image/"
  ? ok("프로필 사진: 새로고침(새 창) 후에도 유지")
  : bad("프로필 사진이 새로고침 후 사라졌습니다");
await avNewPage.close();
for (let i = 0; i < 4; i++) {
  await ap.evaluate(() => {
    SESS = { user: { id: "00000000-0000-0000-0000-000000000000", email: "tester@example.com", created_at: "2026-11-01T00:00:00Z" } };
    ME = { email: "tester@example.com", role: "user" }; MEE = true;
    location.hash = "#/account"; KEEP = true; route();
  });
  await ap.waitForTimeout(400);
  if (await ap.evaluate(() => !!document.querySelector('[data-auth="avdel"]'))) break;
}
await ap.click('[data-auth="avdel"]');
await ap.waitForTimeout(700);
const avDel = await ap.evaluate(() => ({ v: ls.get("av", "X"), imgs: document.querySelectorAll(".acct-av img").length, nav: !!document.querySelector("#nav img.av-n"), hidden: document.querySelector('[data-auth="avdel"]').hidden, vis: getComputedStyle(document.querySelector('[data-auth="avdel"]')).display, msg: (document.querySelector("#a_avmsg") || {}).textContent || "" }));
avDel.v === "" && avDel.imgs === 0 && !avDel.nav && avDel.hidden && avDel.vis === "none" && /삭제/.test(avDel.msg)
  ? ok("프로필 사진 삭제: 기본 이니셜로 복귀·삭제 버튼 숨김")
  : bad(`프로필 사진 삭제 이상 ${JSON.stringify(avDel)}`);
const avDelPage = await actx.newPage();
await avDelPage.goto(base + "/#/", { waitUntil: "load" });
await avDelPage.waitForTimeout(600);
(await avDelPage.evaluate(() => ls.get("av", "X"))) === ""
  ? ok("프로필 사진 삭제: 새로고침(새 창) 후에도 삭제 상태 유지")
  : bad("삭제한 프로필 사진이 새로고침 후 다시 나타났습니다");
await avDelPage.close();
const sw = await ap.evaluate(() => {
  localStorage.setItem("nexora_uid", "22222222-2222-2222-2222-222222222222");
  ls.set("prof", { sc: "9" }); ls.set("sv", ["서울대학교"]); ls.set("rc", ["검색"]); ls.set("dn", "이전사용자");
  checkSwitch("11111111-1111-1111-1111-111111111111");
  return { p: ls.get("prof", null), s: (ls.get("sv", []) || []).length, r: (ls.get("rc", []) || []).length, d: ls.get("dn", ""), uid: localStorage.getItem("nexora_uid") };
});
sw.p === null && sw.s === 0 && sw.r === 0 && sw.d === "" && String(sw.uid).startsWith("1111")
  ? ok("계정 전환 시 이전 계정 로컬 데이터 초기화")
  : bad(`계정 전환 초기화 이상 ${JSON.stringify(sw)}`);
const devGuard = await ap.evaluate(() => devPage());
/접근 차단/.test(devGuard) && /최고 권한이 없습니다/.test(devGuard)
  ? ok("개발자 콘솔: 일반 회원 접근 차단")
  : bad("일반 회원에게 개발자 콘솔이 열림");

/* 권한 표시: 프로필 로드 전·로드 실패·최고 권한 계정 */
const roleUI = await ap.evaluate(() => {
  const out = {};
  ME = null; MEE = false; MEERR = "";
  out.loading = accountPage();
  ME = null; MEE = false; MEERR = "timeout";
  out.failed = accountPage(); out.failedDev = devPage();
  ME = { email: "tester@example.com", role: "admin" }; MEE = true; MEERR = "";
  out.admin = accountPage(); DEV.loaded = true; out.adminDev = devPage();
  return out;
});
/권한 확인 중/.test(roleUI.loading) && !/학생 회원/.test(roleUI.loading)
  ? ok("프로필 로드 전: '권한 확인 중' 표시(학생 회원으로 단정하지 않음)")
  : bad(`프로필 로드 전 표시 이상 ${roleUI.loading.slice(0, 200)}`);
/권한 다시 확인/.test(roleUI.failed) && /권한 다시 확인/.test(roleUI.failedDev) && !/접근 차단/.test(roleUI.failedDev)
  ? ok("프로필 로드 실패: 안내·다시 확인(콘솔을 접근 차단으로 표시하지 않음)")
  : bad(`프로필 로드 실패 표시 이상 ${roleUI.failed.slice(0, 200)}`);
/최고 권한 개발자/.test(roleUI.admin) && /Developer Console/.test(roleUI.adminDev) && !/접근 차단/.test(roleUI.adminDev)
  ? ok("최고 권한 계정: '최고 권한 개발자' 표시·개발자 콘솔 열림")
  : bad(`최고 권한 표시 이상 ${roleUI.admin.slice(0, 200)}`);

/* 2026-12-04 P0~P2: 로그인 확인 전 노출 방지·안전한 복귀·로그아웃 정리·마이페이지 대시보드 */
const gateUI = await ap.evaluate(() => {
  const keep = SBREADY; SBREADY = false; SESS = null;
  const html = accountPage(); SBREADY = keep;
  return { pending: /로그인 상태를 확인하는 중/.test(html), form: /id="a_email"/.test(html), busy: /aria-busy="true"/.test(html) };
});
gateUI.pending && !gateUI.form && gateUI.busy
  ? ok("로그인 확인 전 계정 화면: 개인 화면·로그인 폼 대신 확인 중 표시(깜빡임 방지)")
  : bad(`로그인 확인 전 표시 이상 ${JSON.stringify(gateUI)}`);
const nextTest = await ap.evaluate(() => {
  const now = () => sessionStorage.setItem("nexora_next_at", String(Date.now()));
  sessionStorage.setItem("nexora_next", "#/dev"); now();
  const a = safeNextPeek(); const b = takeNext(); const after = sessionStorage.getItem("nexora_next");
  sessionStorage.setItem("nexora_next", "https://evil.example/x"); now(); const c = safeNextPeek();
  sessionStorage.setItem("nexora_next", "#/account#access_token=abc"); now(); const d = safeNextPeek();
  sessionStorage.setItem("nexora_next", "javascript:alert(1)"); now(); const e = safeNextPeek();
  sessionStorage.setItem("nexora_next", "#/dev"); sessionStorage.setItem("nexora_next_at", String(Date.now() - 11 * 60 * 1000)); const f = safeNextPeek();
  sessionStorage.removeItem("nexora_next"); sessionStorage.removeItem("nexora_next_at");
  return { a, b, after, c, d, e, f };
});
nextTest.a === "#/dev" && nextTest.b === "#/dev" && nextTest.after === null && nextTest.c === "" && nextTest.d === "" && nextTest.e === "" && nextTest.f === ""
  ? ok("로그인 후 복귀: 허용된 앱 경로만 10분 안에서 기억(외부 주소·토큰 주소·만료 차단)")
  : bad(`복귀 경로 검사 이상 ${JSON.stringify(nextTest)}`);
const prot = await ap.evaluate(async () => {
  const s = SESS; SESS = null; location.hash = "#/dev"; KEEP = true; route();
  await new Promise((r) => setTimeout(r, 300));
  const t = document.querySelector("#app").innerText;
  const savedNext = sessionStorage.getItem("nexora_next");
  SESS = s; return { notice: /로그인이 필요한 화면입니다/.test(t), login: !!document.querySelector("#a_email"), savedNext };
});
prot.notice && prot.login && prot.savedNext === "#/dev"
  ? ok("보호 화면 비로그인 접근: 로그인 안내·원래 경로 기억")
  : bad(`보호 화면 안내 이상 ${JSON.stringify(prot)}`);
const logoutTest = await ap.evaluate(async () => {
  SBREADY = true;
  SESS = { user: { id: "00000000-0000-0000-0000-000000000000", email: "tester@example.com" } };
  ME = { email: "tester@example.com", role: "user" }; MEE = true;
  ls.set("sv", ["서울대학교"]); ls.set("prof", { sc: "9" }); ls.set("rf", [{ h: "#/grades", t: "내신 분석" }]);
  ls.set("av", "data:image/webp;base64,AAAA");
  localStorage.setItem("nexora_uid", "00000000-0000-0000-0000-000000000000");
  handleAuth("SIGNED_OUT", null);
  await new Promise((r) => setTimeout(r, 120));
  return { sv: (ls.get("sv", []) || []).length, prof: ls.get("prof", null), rf: (ls.get("rf", []) || []).length, av: localStorage.getItem("av"), uid: localStorage.getItem("nexora_uid"), msg: AMSG };
});
logoutTest.sv === 0 && logoutTest.prof === null && logoutTest.rf === 0 && logoutTest.av === null && logoutTest.uid === null && /정리/.test(logoutTest.msg)
  ? ok("로그아웃·세션 만료: 이 기기의 성적·관심·최근 기능·프로필 사진 삭제")
  : bad(`로그아웃 정리 이상 ${JSON.stringify(logoutTest)}`);
/* 대시보드: 9개 바로가기·아이콘·역할·맞춤 안내·개발 예정 표시 */
async function dash(role) {
  await ap.evaluate((role) => {
    SBREADY = true;
    SESS = { user: { id: "00000000-0000-0000-0000-000000000000", email: "tester@example.com", created_at: "2026-11-01T00:00:00Z", last_sign_in_at: "2026-12-04T01:00:00Z" } };
    ME = { email: "tester@example.com", role }; MEE = true; MEERR = "";
    ls.set("sv", ["서울대학교", "행정학과"]); ls.set("rc", ["간대"]); ls.set("rv", ["경희대학교"]); ls.set("dn", "지윤");
    ls.set("rf", [{ h: "#/grades", t: "내신 분석", at: "2026-12-04T01:00:00Z" }]);
    location.hash = "#/account"; KEEP = true; route();
  }, role);
  await ap.waitForTimeout(450);
  return ap.evaluate(() => ({
    text: document.querySelector("#app").innerText,
    tiles: document.querySelectorAll(".acct-tile").length,
    links: [...document.querySelectorAll(".acct-tile")].filter((a) => a.tagName === "A" ? a.getAttribute("href") : a.dataset.scrollto).length,
    icons: document.querySelectorAll("#app svg.ico").length,
    chip: (document.querySelector(".rolechip") || {}).innerText || "",
    soon: (document.querySelector(".soon") || {}).innerText || "",
    bc: !!document.querySelector(".bcw .bc-ol"), back: !!document.querySelector("[data-goback]"),
  }));
}
const dUser = await dash("user");
const userNeeds = ["대학 찾기", "학과 찾기", "관심 대학", "관심 학과", "최근 검색", "최근 본 대학", "성적 관리", "입시 분석", "계정 설정"];
dUser.tiles === 9 && dUser.links === 9 && userNeeds.every((x) => dUser.text.includes(x))
  ? ok("마이페이지: 주요 기능 9개 바로가기(모두 실제 화면)")
  : bad(`마이페이지 바로가기 이상 tiles=${dUser.tiles} links=${dUser.links}`);
dUser.icons >= 9 && dUser.bc && dUser.back ? ok(`아이콘·경로 안내(아이콘 ${dUser.icons}개, 뒤로가기 포함)`) : bad(`아이콘·경로 이상 ${JSON.stringify(dUser)}`);
dUser.text.includes("맞춤 안내") && dUser.text.includes("합격 가능성을 단정하지 않습니다") && dUser.soon === "개발 예정" && dUser.chip.includes("학생 회원") && dUser.text.includes("학생용 화면")
  ? ok("마이페이지: 맞춤 안내·학생 화면·개발 예정 표시")
  : bad(`마이페이지 안내 이상 ${JSON.stringify({ chip: dUser.chip, soon: dUser.soon })}`);
const dTeacher = await dash("teacher");
dTeacher.chip.includes("교사 회원") && dTeacher.text.includes("교사용 화면") && dTeacher.text.includes("담당 학급") && dTeacher.text.includes("학급 성적 분석")
  ? ok("권한별 마이페이지: 교사 회원 화면 분리")
  : bad(`교사 화면 이상 ${JSON.stringify({ chip: dTeacher.chip })}`);
const dAdmin = await dash("admin");
dAdmin.chip.includes("최고 권한 개발자") ? ok("권한별 마이페이지: 최고 권한 개발자 표시") : bad(`최고 권한 표시 이상 ${dAdmin.chip}`);
/* 390px 모바일에서 계정 대시보드 가로 넘침 */
await ap.setViewportSize({ width: 390, height: 844 });
await ap.waitForTimeout(300);
const mAcc = await ap.evaluate(() => ({ sx: document.documentElement.scrollWidth - document.documentElement.clientWidth, cols: getComputedStyle(document.querySelector(".acct-grid")).gridTemplateColumns.split(" ").length }));
await ap.setViewportSize({ width: 1280, height: 900 });
mAcc.sx <= 2 && mAcc.cols === 2 ? ok("마이페이지 390px: 가로 넘침 없음(2열 배치)") : bad(`마이페이지 모바일 이상 ${JSON.stringify(mAcc)}`);
/* 계정 화면 접근성 */
try {
  const axeSrc2 = await (await ap.request.get("https://cdn.jsdelivr.net/npm/axe-core@4.10.2/axe.min.js")).text();
  await dash("user");
  await ap.addScriptTag({ content: axeSrc2 });
  const av = await ap.evaluate(async () => { const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] } }); return r.violations.map((x) => `${x.id}(${x.nodes.length}: ${x.nodes.map((n) => { const el = document.querySelector(n.target[0]); const cs = el ? getComputedStyle(el) : {}; return (n.target || []).join(" ") + " :: " + String(n.html).slice(0, 70) + " [c=" + cs.color + " bg=" + cs.backgroundColor + " fs=" + cs.fontSize + " w=" + cs.fontWeight + " theme=" + document.documentElement.dataset.theme + "]"; }).slice(0, 2).join(" / ")})`); });
  av.length ? bad(`접근성 마이페이지: ${av.join(", ")}`) : ok("접근성 마이페이지 위반 0");
} catch (e) { warn("마이페이지 접근성을 건너뜁니다: " + String(e).slice(0, 60)); }
/* 경로 안내: 다른 화면에서도 현재 위치가 보입니다. */
await ap.goto(base + "/#/grades", { waitUntil: "load", timeout: 45000 });
await ap.waitForTimeout(1400);
const bcGrades = await ap.evaluate(() => ({ bc: (document.querySelector(".bcw") || {}).innerText || "", own: !!document.querySelector("#app .bc") }));
/홈/.test(bcGrades.bc) && /내신 분석/.test(bcGrades.bc) ? ok("현재 위치(경로) 안내") : bad(`경로 안내 이상 ${JSON.stringify(bcGrades)}`);
/* 로그인 화면: 보호 화면에서 넘어왔을 때 안내 + Enter 제출 */
const loginNext = await ap.evaluate(async () => {
  sessionStorage.setItem("nexora_next", "#/saved"); SESS = null; location.hash = "#/login"; KEEP = true; route();
  await new Promise((r) => setTimeout(r, 300));
  const t = document.querySelector("#app").innerText;
  const af = document.activeElement && document.activeElement.id;
  const ek = (document.querySelector("#a_pw") || {}).getAttribute && document.querySelector("#a_pw").getAttribute("enterkeyhint");
  sessionStorage.removeItem("nexora_next"); return { notice: /로그인이 필요한 화면입니다/.test(t), af, ek };
});
loginNext.notice && loginNext.ek === "go" ? ok("로그인 화면: 보호 화면 안내·모바일 키보드 완료 키") : bad(`로그인 안내 이상 ${JSON.stringify(loginNext)}`);
await ap.evaluate(() => { SESS = { user: { id: "00000000-0000-0000-0000-000000000000", email: "tester@example.com" } }; ME = { email: "tester@example.com", role: "user" }; MEE = true; });
/* 권한 확인 데드락: Auth 콜백 안에서 프로필 조회가 영원히 멈춰도 '확인 중'에 갇히지 않고
   세션 토큰으로 REST를 직접 불러 권한을 받아와야 합니다(2026-12-03 실서버 신고 재현). */
const dl = await ap.evaluate(async () => {
  const origFrom = SBC.from, origFetch = window.fetch;
  let direct = 0;
  SBC.from = () => ({ select() { return this; }, eq() { return this; }, maybeSingle() { return new Promise(() => {}); } });
  window.fetch = (u, o) => {
    if (String(u).indexOf("/rest/v1/profiles") >= 0) {
      direct++;
      return Promise.resolve(new Response(JSON.stringify([{ id: "33333333-3333-3333-3333-333333333333", email: "tester@example.com", role: "admin" }]), { status: 200, headers: { "Content-Type": "application/json" } }));
    }
    return origFetch(u, o);
  };
  try {
    ME = null; MEE = false; MEERR = ""; MEP = null;
    const sess = { access_token: "test-token", user: { id: "33333333-3333-3333-3333-333333333333", email: "tester@example.com" } };
    const t0 = performance.now();
    const ret = handleAuth("SIGNED_IN", sess);
    const cbMs = performance.now() - t0;
    const syncReturn = !(ret && typeof ret.then === "function");
    const notYet = !MEE;                       // 콜백 안에서 서버 응답을 기다리지 않음(‘확인 중’ 상태로 바로 반환)
    const t1 = performance.now();
    while (!MEE && performance.now() - t1 < 20000) await new Promise((r) => setTimeout(r, 200));
    return { cbMs, syncReturn, notYet, mee: MEE, role: (ME && ME.role) || "", err: MEERR, direct, gotMs: performance.now() - t1 };
  } finally {
    SBC.from = origFrom; window.fetch = origFetch; SESS = null; ME = null; MEE = false; MEERR = ""; MEP = null;
  }
});
dl.syncReturn && dl.cbMs < 150 && dl.notYet
  ? ok(`Auth 상태 변경 콜백은 서버 조회를 기다리지 않고 즉시 반환(${Math.round(dl.cbMs)}ms)`)
  : bad(`Auth 콜백이 서버 조회를 기다림 ${JSON.stringify(dl)}`);
dl.mee && dl.role === "admin" && dl.direct > 0
  ? ok(`프로필 조회가 멈춰도 직접 REST로 권한 확인(${Math.round(dl.gotMs)}ms)`)
  : bad(`권한 조회 타임아웃·직접 REST 폴백 실패 ${JSON.stringify(dl)}`);
await actx.close();

/* 검색: 지우기 버튼·기록 끄기·저장 */
await go("#/t/학과", 1200);
await page.fill("#sq", "행정");
await page.waitForTimeout(300);
const clrVis = await page.evaluate(() => !document.querySelector("#sqx").hidden);
await page.click("#sqx");
await page.waitForTimeout(250);
const clrVal = await page.evaluate(() => document.querySelector("#sq").value);
clrVis && clrVal === "" ? ok("검색어 지우기 버튼") : bad(`검색어 지우기 이상 ${clrVis}/${clrVal}`);
await page.evaluate(() => { setPref("rc", 0); ls.set("rc", []); });
await go("#/", 900);
await page.evaluate(() => go("테스트검색어"));
await page.waitForTimeout(600);
(await page.evaluate(() => (ls.get("rc", []) || []).length)) === 0 ? ok("최근 검색어 저장 끄기") : bad("검색어 저장 끄기가 동작하지 않음");
await page.evaluate(() => setPref("rc", 1));
await go("#/d/행정학과", 1400);
await page.click("#app .st");
await page.waitForTimeout(500);
const saved1 = await page.evaluate(() => (ls.get("sv", []) || []).includes("행정학과"));
await page.click("#app .st");
await page.waitForTimeout(500);
const saved2 = await page.evaluate(() => (ls.get("sv", []) || []).includes("행정학과"));
saved1 && !saved2 ? ok("상세 화면에서 관심 저장·해제") : bad(`관심 저장 토글 이상 ${saved1}/${saved2}`);

/* 8-5. 2026-12-04 서비스 개선 — 지시서 10가지 시나리오 ------------------ */
await page.goto(base + "/#/", { waitUntil: "load" });
await page.evaluate(() => { try { localStorage.clear(); localStorage.setItem("nxs", "{}"); } catch (e) {} });
await go("#/", 1400);

/* (1) 첫 화면: 브랜드·검색 통합·핵심 기능 4개·빠른 메뉴·더 둘러보기 */
const nHome = await page.evaluate(() => {
  const paths = [...document.querySelectorAll(".path-card")];
  const txt = (el) => ((el || {}).textContent || "").replace(/\s+/g, " ").trim();
  const srow = document.querySelector("#srow");
  return {
    h1: txt(document.querySelector("#app h1")),
    sub: txt(document.querySelector("#app .hero-sub")),
    kicker: txt(document.querySelector("#app .hero-kicker")),
    t: (document.querySelector("#app") || {}).innerText || "",
    hq: !!document.querySelector("#hsf #hq"),
    hqPh: (document.querySelector("#hq") || {}).placeholder || "",
    headerSearch: !!srow && getComputedStyle(srow).display !== "none",
    cards: paths.map((x) => ({ h: txt(x.querySelector("h2")), href: x.getAttribute("href"), tag: x.tagName, d: txt(x.querySelector("p")), btn: txt(x.querySelector(".path-cta")), btns: x.querySelectorAll(".path-cta").length, note: txt(x.querySelector(".path-note")) })),
    quick: document.querySelectorAll(".quick-card").length,
    quickNames: [...document.querySelectorAll(".quick-card b")].map((x) => x.textContent.trim()),
    more: [...document.querySelectorAll(".home-more .mmitem")].map((x) => ({ n: txt(x.querySelector("b")), d: txt(x.querySelector("small")) })),
    recentShown: !!document.querySelector("[data-rchome-clr]"),
    popChips: document.querySelectorAll(".home-term .kwchip").length,
  };
});
nHome.h1 === "NEXORA" && !nHome.sub && !nHome.kicker ? ok("첫 화면 브랜드: NEXORA만 남기고 부제·장식 문구 제거") : bad(`브랜드 영역 이상 "${nHome.h1}"/"${nHome.sub}"/"${nHome.kicker}"`);
nHome.hq && nHome.hqPh === "대학 · 학과 · 입시 정보를 검색하세요" ? ok("메인 검색창이 중심(안내 문구 일치)") : bad(`메인 검색창 이상 ${nHome.hq}/${nHome.hqPh}`);
!nHome.headerSearch ? ok("검색 인터페이스 통합: 첫 화면은 메인 검색만(헤더 검색 숨김)") : bad("첫 화면에 검색 인터페이스가 중복됨");
const wantCards = ["내 성적으로 대학 찾기", "관심 학과 및 진로 탐색", "대학 및 학과 비교", "입시 정보 확인"];
nHome.cards[0] && /참고용 분석/.test(nHome.cards[0].note || "")
  ? ok(`성적 분석 카드에 주의 문구: "${nHome.cards[0].note}"`)
  : bad(`성적 분석 카드 주의 문구 없음 ${JSON.stringify(nHome.cards[0])}`);
JSON.stringify(nHome.cards.map((c) => c.h)) === JSON.stringify(wantCards) ? ok(`핵심 기능 4개 우선 배치(${nHome.cards.map((c) => c.h).join(" · ")})`) : bad(`핵심 기능 카드 이상 ${JSON.stringify(nHome.cards.map((c) => c.h))}`);
nHome.cards.every((c) => c.tag === "A" && /^#\//.test(c.href || "") && c.btn && c.btns === 1)
  ? ok("카드 전체 클릭 가능 · 행동 버튼 1개")
  : bad(`카드 클릭/버튼 이상 ${JSON.stringify(nHome.cards.map((c) => [c.tag, c.href, c.btns]))}`);
nHome.cards.every((c) => c.d.length > 10 && c.d.length <= 95)
  ? ok(`카드 설명 1~2문장(최대 ${Math.max(...nHome.cards.map((c) => c.d.length))}자)`)
  : bad(`카드 설명 길이 이상 ${JSON.stringify(nHome.cards.map((c) => c.d.length))}`);
JSON.stringify(nHome.quickNames) === JSON.stringify(["대학 탐색", "학과 및 계열 탐색", "입시 분석", "진로 및 활동"])
  ? ok("빠른 메뉴 4개(대학·학과·입시 분석·진로 활동)")
  : bad(`빠른 메뉴 이상 ${JSON.stringify(nHome.quickNames)}`);
nHome.more.length >= 6 && nHome.more.every((m) => m.n && m.d.length > 5)
  ? ok(`더 둘러보기: 전문 메뉴 ${nHome.more.length}개 + 짧은 설명`)
  : bad(`더 둘러보기 이상 ${JSON.stringify(nHome.more).slice(0, 120)}`);
!nHome.recentShown ? ok("최근 검색어 없으면 영역 숨김") : bad("최근 검색어가 없는데 영역이 보임");
nHome.popChips >= 5 ? ok(`인기 검색어 칩 ${nHome.popChips}개`) : bad(`인기 검색어 칩 ${nHome.popChips}개`);

/* (1-2) 최근 검색어가 있으면 보이고, 누르면 검색 결과로 이동 */
await page.evaluate(() => ls.set("rc", ["간호학과", "고려대학교"]));
await go("#/t/학과", 900);
await go("#/", 1200);
const nRecent = await page.evaluate(() => ({
  shown: !!document.querySelector("[data-rchome-clr]"),
  labels: [...document.querySelectorAll(".home-term>b")].map((x) => x.textContent.trim()),
  chips: [...document.querySelectorAll(".home-term .kwchip")].map((x) => x.textContent.trim()),
  scroll: (() => { const c = document.querySelector(".kwchips"); return c ? { sw: c.scrollWidth, cw: c.clientWidth } : null; })(),
}));
nRecent.shown && nRecent.labels[0] === "최근 검색어" && nRecent.chips.includes("간호학과")
  ? ok(`최근 검색어 ${nRecent.chips.length}개 노출`)
  : bad(`최근 검색어 이상 ${JSON.stringify(nRecent)}`);
await page.click(".home-term .kwchip");
await page.waitForTimeout(1200);
const nChipNav = await page.evaluate(() => ({ hash: decodeURIComponent(location.hash), h1: ((document.querySelector("#app h1") || {}).textContent || "").trim() }));
/#\/s\//.test(nChipNav.hash) ? ok(`검색어 칩 클릭 → 검색 결과(${nChipNav.h1.slice(0, 18)})`) : bad(`검색어 칩 클릭 이동 이상 ${JSON.stringify(nChipNav)}`);
await page.evaluate(() => ls.set("rc", []));

/* (1-3) 첫 화면 활동 영역: 요약 수치·카드 구성·마감순 정렬·중복/잘못된 마감일 방지 */
await go("#/", 1400);
const nFeed = await page.evaluate(() => {
  const rows = [...document.querySelectorAll(".actrow")];
  const txt = (el) => ((el || {}).textContent || "").replace(/\s+/g, " ").trim();
  const A = ACT();
  const soon = A.filter((e) => { const b = dueB(e); return b && b.c === "is-soon"; }).length;
  const deOf = (n) => (A.find((e) => e.n === n) || {}).de || "";
  const des = rows.map((r) => deOf(txt(r.querySelector(".actrow-title"))));
  return {
    n: rows.length,
    sum: txt(document.querySelector(".actsum")),
    soon, total: A.length,
    /* 첫 화면 카드 수는 '마감일이 있는 살아 있는 활동'을 3건까지만 보여 줍니다.
       활동 데이터는 날짜가 지나면 줄어들므로, 기대값을 데이터에서 계산합니다(하드코딩 금지).
       home() 과 같은 규칙: 마감일 있음 · 마감<시작 제외 · 이름 중복 1건으로. */
    dated: (() => { const seen = new Set(); return A.filter((e) => { if (!e.de || (e.ds && e.de < e.ds) || seen.has(e.n)) return false; seen.add(e.n); return true; }).length; })(),
    states: rows.map((r) => txt(r.querySelector(".actstate"))),
    dues: rows.map((r) => txt(r.querySelector(".actdue"))),
    targets: rows.map((r) => /대상/.test(txt(r.querySelector(".actrow-meta")))),
    btns: rows.map((r) => [...r.querySelectorAll(".actrow-act a")].map((a) => a.textContent.trim())),
    heavy: rows.some((r) => /주최|참가 팁|해시태그|개최 일정|참가 비용/.test(r.innerText)),
    src: rows.map((r) => { const a = r.querySelector(".actrow-meta a"); return a ? { t: a.textContent.trim(), h: a.getAttribute("href") || "", x: !!a.target } : null; }),
    checkDay: rows.map((r) => /마지막 확인일\s*\d{4}-\d{2}-\d{2}/.test(txt(r.querySelector(".actrow-meta")))),
    sumTag: rows.map((r) => /요약/.test(txt(r.querySelector(".actrow-desc")))),
    cta: rows.map((r) => txt(r.querySelector(".actrow-act a"))),
    sorted: des.every((d, i) => i === 0 || (des[i - 1] && d && des[i - 1] <= d)),
    dupData: (() => { const seen = new Set(), names = A.filter((e) => e.de).map((e) => e.n); const d = names.filter((n) => (seen.has(n) ? true : (seen.add(n), false))); return d.length; })(),
    badDate: A.filter((e) => e.de && e.ds && e.de < e.ds).length,
  };
});
nFeed.sum.includes(`마감 임박 ${nFeed.soon}건`) && nFeed.sum.includes(`전체 ${nFeed.total}건`)
  ? ok(`활동 요약 동적 계산 "${nFeed.sum}"`)
  : bad(`활동 요약 이상 "${nFeed.sum}" (마감 임박 ${nFeed.soon} · 전체 ${nFeed.total})`);
const wantFeedCards = Math.min(3, nFeed.dated);
nFeed.n === wantFeedCards && nFeed.states.every(Boolean) && nFeed.dues.every(Boolean) && nFeed.targets.every(Boolean)
  ? ok(`활동 카드 ${nFeed.n}개(마감 있는 활동 ${nFeed.dated}건 중 최대 3건): 상태 ${nFeed.states.join("/")} · 마감 ${nFeed.dues.join("/")} · 대상 표시`)
  : bad(`활동 카드 이상 ${JSON.stringify({ n: nFeed.n, want: wantFeedCards, dated: nFeed.dated, s: nFeed.states, d: nFeed.dues, t: nFeed.targets })}`);
nFeed.btns.every((b) => b.length === 2) ? ok(`활동 카드 버튼 2개(${nFeed.btns[0].join(" / ")})`) : bad(`활동 카드 버튼 이상 ${JSON.stringify(nFeed.btns)}`);
!nFeed.heavy ? ok("활동 카드 간소화: 상세 정보는 상세 화면으로 분리") : bad("활동 카드에 상세 정보가 남아 있음");
/마감 임박 \d+건 · 전체 \d+건/.test(nFeed.sum)
  ? ok(`활동 요약: 전체 대비 마감 임박 관계 표시 "${nFeed.sum}"`)
  : bad(`활동 요약이 전체·임박 관계를 드러내지 않음 "${nFeed.sum}"`);
nFeed.src.every((x) => x && x.t && /^https:\/\//.test(x.h) && x.x) && nFeed.checkDay.every(Boolean) && nFeed.sumTag.every(Boolean)
  ? ok(`활동 카드마다 출처(${nFeed.src[0].t})·마지막 확인일·요약 표시`)
  : bad(`활동 카드 출처·확인일·요약 이상 ${JSON.stringify({ src: nFeed.src, day: nFeed.checkDay, tag: nFeed.sumTag })}`);
nFeed.cta.every((t) => t === "공식 공고 보기")
  ? ok("활동 카드 첫 버튼이 '공식 공고 보기'로 구분됨")
  : bad(`활동 카드 버튼 이름 이상 ${JSON.stringify(nFeed.cta)}`);
nFeed.sorted && nFeed.dupData === 0 && nFeed.badDate === 0
  ? ok("활동: 마감 임박 순 정렬 · 중복/잘못된 마감일 0")
  : bad(`활동 정렬/자료 이상 ${JSON.stringify({ sorted: nFeed.sorted, dup: nFeed.dupData, badDate: nFeed.badDate })}`);

/* (1-4) 헤더 메뉴: 폭별로 글자 잘림·겹침·가로 스크롤이 없는지 */
const navIssues = [];
for (const w of [360, 390, 768, 1024, 1280, 1536]) {
  await page.setViewportSize({ width: w, height: 800 });
  for (const route of ["#/", "#/explore"]) {
    await go(route, 700);
    const r = await page.evaluate(() => {
      const de = document.documentElement;
      const nav = document.querySelector("#nav");
      const nb = nav.getBoundingClientRect();
      const items = [...nav.querySelectorAll("a.m")].filter((a) => a.getBoundingClientRect().width > 0);
      const cut = items.filter((a) => { const b = a.getBoundingClientRect(); return b.left < nb.left - 0.5 || b.right > nb.right + 0.5; }).map((a) => a.textContent.trim());
      const overlap = items.filter((a, i) => i && a.getBoundingClientRect().left < items[i - 1].getBoundingClientRect().right - 0.5).length;
      return { sx: de.scrollWidth - de.clientWidth, n: items.length, cut, overlap };
    });
    if (r.sx > 1 || r.cut.length || r.overlap) navIssues.push(`${w}px ${route} ${JSON.stringify(r)}`);
  }
}
await page.setViewportSize({ width: 1280, height: 900 });
navIssues.length === 0
  ? ok("헤더 메뉴: 360·390·768·1024·1280·1536px(홈·내부 화면) 잘림·겹침·가로 스크롤 없음")
  : bad(`헤더 메뉴 폭별 점검 이상 ${navIssues.join(" · ")}`);

/* (2) 성적 기반 경로: 프로필 → 분석 → 대학·전형 상세 */
await page.evaluate(() => {
  const p = { yr: "2", cur: "2022", sc: "5", sem: { "1-1": "1.8", "1-2": "1.7", "2-1": "1.6" }, sub: {}, mo: {}, pv: {}, cs: [], su: {}, pref: "any", mn: "any", iv: "any" };
  ls.set("prof", p);
  ls.set("pf", { dp: ["행정학과"], fi: ["사회"], rg: [], jb: [], ac: [], in: [] });
});
await go("#/analysis", 1800);
const nAnalysis = await page.evaluate(() => {
  const t = document.querySelector("#app").innerText;
  return {
    t,
    summary: t.includes("5등급제"),
    result: t.includes("내 성적으로 갈 수 있는 대학") || t.includes("판단 보류") || t.includes("상향"),
    next: t.includes("다음 단계") && t.includes("대학 상세에서 전형 확인"),
    noMix: t.includes("5등급제 성적과 바로 비교할 수 있는 공개 입결이 없습니다") || t.includes("판단 보류") || t.includes("상향"),
  };
});
nAnalysis.summary && nAnalysis.result ? ok("성적 경로: 프로필 반영·분석 결과") : bad("성적 경로: 프로필·분석 결과 누락");
/합격 가능성을 보장하지 않습니다/.test(nAnalysis.t) && /입학처 공식 자료를 확인하세요/.test(nAnalysis.t)
  ? ok("성적 경로: 참고용 분석·합격 미보장·공식 자료 확인 안내 표시")
  : bad("성적 경로: 참고용 분석 주의 문구 없음");
nAnalysis.next ? ok("성적 경로: 다음 단계 안내") : bad("성적 경로: 다음 단계 안내 없음");
nAnalysis.noMix ? ok("성적 경로: 5등급제·9등급제 비환산 처리") : bad("성적 경로: 등급제 혼합 처리 안내 없음");
await go("#/d/경희대학교", 1900);
const nUniv = await page.evaluate(() => ({ admLink: [...document.querySelectorAll("#app a")].some((a) => { try { return decodeURIComponent(a.getAttribute("href") || "").indexOf("/adm/경희대학교") >= 0; } catch (e) { return false; } }), depts: document.querySelectorAll("#udlist [data-ud]").length }));
nUniv.admLink && nUniv.depts > 30 ? ok(`성적 경로: 대학 상세 → 전형 상세 링크(학과 ${nUniv.depts}개)`) : bad(`대학 상세 전형 링크 이상 ${JSON.stringify(nUniv)}`);

/* (3) 관심 분야 기반 진로 경로: 계열 → 학과 → 상세 → 개설 대학·직업 → 활동 */
await go("#/explore", 1500);
const nExplore = await page.evaluate(() => ({
  steps: document.querySelectorAll(".steprail li").length,
  depts: document.querySelectorAll(".deptcard").length,
  fields: document.querySelectorAll('#app a[href^="#/f/"]').length,
  mine: document.querySelector("#ex-mine") ? document.querySelector("#ex-mine").innerText : "",
  relUni: document.querySelectorAll('#ex-mine a[href^="#/d/"]').length,
}));
nExplore.steps === 6 && nExplore.depts >= 10 && nExplore.fields >= 6
  ? ok(`진로 경로: 6단계·학과 ${nExplore.depts}개·계열 ${nExplore.fields}개`)
  : bad(`진로 경로 허브 이상 ${JSON.stringify(nExplore)}`);
/행정학과/.test(nExplore.mine) && nExplore.relUni > 0
  ? ok("진로 경로: 내 관심 학과·개설 대학 연결")
  : bad("진로 경로: 관심 학과 연결 없음");
await page.click(".deptcard");
await page.waitForTimeout(1500);
const nDept = await page.evaluate(() => {
  const t = document.querySelector("#app").innerText;
  return { h1: (document.querySelector("#app h1") || {}).textContent || "", t, sec: ["교육 목표", "배우는 전공 과목", "졸업 후 진로", "개설 대학 확인"].filter((x) => t.includes(x)) };
});
nDept.h1 && nDept.sec.length === 4 ? ok(`진로 경로: 학과 상세(${nDept.sec.length}/4 항목)`) : bad(`학과 상세 항목 누락 ${JSON.stringify(nDept.sec)}`);

/* (4) 입시 정보 신뢰성: 항목·자료 없음·출처·기준일·필터 */
await go("#/adm", 1900);
const nAdm = await page.evaluate(() => {
  const c = document.querySelector(".adm-card");
  const labels = c ? [...c.querySelectorAll(".adm-field dt")].map((x) => x.textContent) : [];
  const t = document.querySelector("#app").innerText;
  return { n: document.querySelectorAll(".adm-card").length, labels, t, links: [...document.querySelectorAll(".adm-card .adm-foot a")].map((a) => a.href) };
});
const needF = ["적용 학년도", "모집 단위·학과", "전형명", "전형 유형", "모집 인원", "경쟁률", "학생부 반영", "수능 최저", "면접", "입시 결과", "공개 기준", "자료 기준일"];
needF.every((x) => nAdm.labels.includes(x)) ? ok(`전형 카드 항목 ${needF.length}개`) : bad(`전형 카드 항목 누락: ${needF.filter((x) => !nAdm.labels.includes(x)).join(", ")}`);
/자료 없음|공식 모집요강 확인/.test(nAdm.t) && /공식 출처/.test(nAdm.t) ? ok("전형 카드: 미확인 항목·출처 표시") : bad("전형 카드: 미확인 표시 없음");
nAdm.links.some((x) => /^https:\/\//.test(x)) ? ok("전형 카드: 원문 링크") : bad("전형 카드: 원문 링크 없음");
await page.selectOption('[data-admf="u"]', "경희대학교");
await page.waitForTimeout(1300);
const nAdmU = await page.evaluate(() => ({ names: [...document.querySelectorAll(".adm-card h3")].map((x) => x.textContent), count: document.querySelector("#app").innerText.match(/조건에 맞는 자료 [\d,]+건/)?.[0] }));
nAdmU.names.length > 0 && nAdmU.names.every((x) => x === "경희대학교") ? ok(`전형 카드 대학 필터(${nAdmU.count})`) : bad(`대학 필터 이상 ${JSON.stringify(nAdmU.names.slice(0, 3))}`);

/* (5) 대학군 비교: 자체 분류 고지·실질 비교 기준 */
await page.evaluate(() => { const q = JSON.parse(localStorage.getItem("prof") || "{}"); q.sc = "9"; localStorage.setItem("prof", JSON.stringify(q)); });
await go("#/grp/중경외시", 1900);
const nGrp = await page.evaluate(() => ({
  t: document.querySelector("#app").innerText,
  heads: [...document.querySelectorAll("#app table.cmp thead th")].map((x) => x.textContent),
  links: [...document.querySelectorAll('#app table.cmp a[target="_blank"]')].length,
}));
/자체 분류/.test(nGrp.t) && /공식 대학 순위가 아니며/.test(nGrp.t) ? ok("대학군: 참고용 자체 분류 고지") : bad("대학군: 자체 분류 고지 없음");
["지역·설립", "경쟁률(교과·종합)", "모집 인원", "공식 자료"].every((x) => nGrp.heads.includes(x))
  ? ok(`대학군: 비교 항목 ${nGrp.heads.length}개`)
  : bad(`대학군 비교 항목 누락: ${JSON.stringify(nGrp.heads)}`);
nGrp.links > 0 ? ok("대학군: 대학 공식 자료 링크") : bad("대학군: 공식 링크 없음");

/* (6) 공모전·체험 카드: 필수 항목·상태 버튼·필터 */
await go("#/act", 1700);
const nAct = await page.evaluate(() => {
  const c = document.querySelector(".card");
  return {
    labels: c ? [...c.querySelectorAll(".meta3 dt")].map((x) => x.textContent) : [],
    t: document.querySelector("#app").innerText,
    btns: c ? [...c.querySelectorAll(".card-actions a")].map((x) => x.textContent) : [],
    ext: c ? c.querySelectorAll('.card-actions a[target="_blank"]').length : 0,
  };
});
["주최", "대상", "신청 기간", "개최 일정", "장소·방식", "참가 비용"].every((x) => nAct.labels.includes(x))
  ? ok(`활동 카드 필수 항목 ${nAct.labels.length}개`)
  : bad(`활동 카드 항목 누락: ${JSON.stringify(nAct.labels)}`);
nAct.btns.length >= 2 && nAct.ext >= 1 ? ok(`활동 카드 상태 버튼(${nAct.btns.join(" / ")})`) : bad(`활동 카드 버튼 이상 ${JSON.stringify(nAct.btns)}`);
/일정 확인 필요/.test(nAct.t) ? ok("활동 카드: 미확인 일정 표시") : bad("활동 카드: 일정 확인 필요 표시 없음");
await page.click('[data-actf="st:unknown"]');
await page.waitForTimeout(900);
const nActF = await page.evaluate(() => ({
  on: !!document.querySelector('[data-actf="st:unknown"].on'),
  cards: document.querySelectorAll(".card").length,
  t: document.querySelector("#app").innerText,
}));
nActF.on && nActF.cards > 0 && /일정 확인 필요/.test(nActF.t) ? ok(`활동 필터: 일정 확인 필요 ${nActF.cards}건`) : bad(`활동 필터 이상 ${JSON.stringify(nActF)}`);

/* (7) 모바일 390px: 첫 화면·구간 바로가기·표 넘김 안내·터치 크기 */
const nctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const np = await nctx.newPage();
await np.goto(base + "/#/", { waitUntil: "load" });
await np.waitForTimeout(1600);
const nMobile = await np.evaluate(() => {
  const p = document.querySelector(".path-card");
  const chips = document.querySelector(".kwchips");
  const srow = document.querySelector("#srow");
  return {
    sx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    top: Math.round(p.getBoundingClientRect().top),
    w: Math.round(p.getBoundingClientRect().width),
    cards: document.querySelectorAll(".path-card").length,
    colX: new Set([...document.querySelectorAll(".path-card")].map((x) => Math.round(x.getBoundingClientRect().left))).size,
    chipsScroll: chips ? chips.scrollWidth > chips.clientWidth + 4 : false,
    chipX: chips ? getComputedStyle(chips).overflowX : "",
    sbtn: !!document.querySelector("#hsb") && getComputedStyle(document.querySelector("#hsb")).display !== "none",
    srowHidden: !srow || getComputedStyle(srow).display === "none",
    minBtn: Math.min(...[...document.querySelectorAll("#app .btn,#app .quick-card,#hq,.actrow-act a")].map((x) => Math.round(x.getBoundingClientRect().height)).filter(Boolean)),
  };
});
nMobile.sx <= 2 && nMobile.top < 844 && nMobile.cards === 4 && nMobile.colX === 1
  ? ok(`모바일 첫 화면: 넘침 없음 · 핵심 카드 4개(한 줄 배치, ${nMobile.top}px에서 시작)`)
  : bad(`모바일 첫 화면 이상 ${JSON.stringify(nMobile)}`);
nMobile.minBtn >= 44 ? ok(`모바일 터치 영역(최소 ${nMobile.minBtn}px)`) : bad(`모바일 터치 영역 ${nMobile.minBtn}px`);
nMobile.chipsScroll && nMobile.chipX === "auto" ? ok("모바일 인기 검색어: 가로 스크롤") : bad(`모바일 인기 검색어 스크롤 이상 ${JSON.stringify({ s: nMobile.chipsScroll, x: nMobile.chipX })}`);
!nMobile.sbtn && nMobile.srowHidden ? ok("모바일 첫 화면: 검색 아이콘·헤더 검색 숨김(메인 검색만)") : bad(`모바일 첫 화면 검색 요소 이상 ${JSON.stringify({ b: nMobile.sbtn, h: nMobile.srowHidden })}`);
await np.goto(base + "/#/adm", { waitUntil: "load" });
await np.waitForTimeout(1600);
const nMobile2 = await np.evaluate(() => ({
  sx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  secnav: document.querySelectorAll(".secnav button").length,
  fields: document.querySelectorAll(".adm-field").length,
}));
nMobile2.sx <= 2 && nMobile2.secnav >= 2 && nMobile2.fields > 10 ? ok(`모바일 전형 상세: 넘침 없음 · 바로가기 ${nMobile2.secnav}개`) : bad(`모바일 전형 상세 이상 ${JSON.stringify(nMobile2)}`);
await np.goto(base + "/#/adm", { waitUntil: "load" });
await np.waitForTimeout(1200);
await np.click("#adm-list details.fold > summary").catch(() => {});
await np.waitForTimeout(600);
const nMobile3 = await np.evaluate(() => ({ hint: document.querySelectorAll(".scrollhint").length, tab: [...document.querySelectorAll(".cmpw")].every((w) => w.getAttribute("tabindex") === "0"), sx: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
nMobile3.hint > 0 && nMobile3.tab && nMobile3.sx <= 2 ? ok(`모바일 표 넘김 안내 ${nMobile3.hint}곳`) : bad(`모바일 표 안내 이상 ${JSON.stringify(nMobile3)}`);
/* 모바일 다른 화면: 헤더 검색은 아이콘으로 펼침 */
await np.goto(base + "/#/t/학과", { waitUntil: "load" });
await np.waitForTimeout(1400);
const nMobileS = await np.evaluate(() => ({
  btn: !!document.querySelector("#hsb") && getComputedStyle(document.querySelector("#hsb")).display !== "none",
  hidden: getComputedStyle(document.querySelector("#srow")).display === "none",
  sx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
}));
nMobileS.btn && nMobileS.hidden && nMobileS.sx <= 2 ? ok("모바일 다른 화면: 검색 아이콘(접힌 상태)") : bad(`모바일 검색 아이콘 이상 ${JSON.stringify(nMobileS)}`);
await np.click("#hsb");
await np.waitForTimeout(400);
const nMobileS2 = await np.evaluate(() => {
  const srow = document.querySelector("#srow");
  const i = document.querySelector("#sq");
  return { open: getComputedStyle(srow).display !== "none", exp: document.querySelector("#hsb").getAttribute("aria-expanded"), focus: document.activeElement === i, sx: document.documentElement.scrollWidth - document.documentElement.clientWidth };
});
nMobileS2.open && nMobileS2.exp === "true" && nMobileS2.focus && nMobileS2.sx <= 2
  ? ok("모바일 다른 화면: 검색 아이콘 → 검색창 펼침·포커스")
  : bad(`모바일 검색 펼침 이상 ${JSON.stringify(nMobileS2)}`);
await np.fill("#sq", "간호");
await np.waitForTimeout(500);
const nMobileS3 = await np.evaluate(() => ({ items: document.querySelectorAll("#dd .si").length, txt: (document.querySelector("#dd") || {}).innerText || "" }));
nMobileS3.items > 0 && /전체 결과/.test(nMobileS3.txt) ? ok(`모바일 검색 자동완성 ${nMobileS3.items}개`) : bad(`모바일 자동완성 이상 ${JSON.stringify(nMobileS3).slice(0, 120)}`);
await nctx.close();

/* (8) 테마: 다크·시스템 유지, 새 카드도 어두운 면 */
await go("#/", 1200);
await page.evaluate(() => setPref("theme", "dark"));
await page.waitForTimeout(400);
const nDark = await page.evaluate(() => ({
  th: document.documentElement.dataset.theme,
  body: getComputedStyle(document.body).backgroundColor,
  card: getComputedStyle(document.querySelector(".path-card")).backgroundColor,
  saved: (JSON.parse(localStorage.getItem("nxs") || "{}") || {}).theme,
}));
nDark.th === "dark" && nDark.body === "rgb(13, 21, 36)" && nDark.card !== "rgb(255, 255, 255)" && nDark.saved === "dark"
  ? ok("테마: 다크 적용·저장·새 카드 반영") : bad(`테마 다크 이상 ${JSON.stringify(nDark)}`);
await page.reload({ waitUntil: "load" });
await page.waitForTimeout(1200);
(await page.evaluate(() => document.documentElement.dataset.theme)) === "dark" ? ok("테마: 새로고침 유지") : bad("테마: 새로고침 후 풀림");
await page.evaluate(() => resetPrefs());
await page.waitForTimeout(300);

/* (9) 통합 검색: 첫 화면 자동완성·전체 결과·분야·최근·인기·필터·빈 결과 */
await go("#/", 1200);
await page.fill("#hq", "행정");
await page.waitForSelector("#hdd .si", { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(400);
const nSearch = await page.evaluate(() => ({
  txt: (document.querySelector("#hdd") || {}).innerText || "",
  items: document.querySelectorAll("#hdd .si").length,
}));
/전체 결과 \d+건/.test(nSearch.txt) && /분야별 결과/.test(nSearch.txt) && nSearch.items > 2
  ? ok(`메인 검색 자동완성: 전체 결과·분야 ${nSearch.items}개`) : bad(`메인 검색 자동완성 이상 ${nSearch.txt.slice(0, 80)}`);
await page.press("#hq", "Enter");
await page.waitForSelector("#app .tabs a", { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(500);
const nRes = await page.evaluate(() => ({
  tabs: document.querySelectorAll("#app .tabs a").length,
  sort: !!document.querySelector("#so"),
  h1: (document.querySelector("#app h1") || {}).textContent || "",
}));
nRes.tabs >= 2 && nRes.sort ? ok(`검색 결과: 분류 ${nRes.tabs}개·정렬`) : bad(`검색 결과 화면 이상 ${JSON.stringify(nRes)}`);
await page.evaluate(() => setPref("rc", 1));
await go("#/", 1200);
const nSugg = await page.evaluate(() => ({
  home: [...document.querySelectorAll("#app .home-term>b")].map((x) => x.textContent.trim()),
  sub: [...document.querySelectorAll(".kwrow.sbx")].map((x) => x.textContent.slice(0, 6)),
}));
nSugg.home.includes("인기 검색어") ? ok("첫 화면: 인기 검색어 칩 영역") : bad(`첫 화면 인기 검색어 없음 ${JSON.stringify(nSugg.home)}`);
await go("#/s/행정/", 1400);
const nSugg2 = await page.evaluate(() => [...document.querySelectorAll(".kwrow.sbx")].map((x) => x.textContent).join(" "));
/최근 검색어/.test(nSugg2) && /인기 검색어/.test(nSugg2) ? ok("검색 결과 화면: 최근·인기 검색어 유지") : bad("검색 결과 화면: 최근·인기 검색어 없음");
await go("#/s/없는검색어테스트/", 1000);
const nEmpty = await page.evaluate(() => document.querySelector("#app").innerText);
/유사 검색어/.test(nEmpty) && /카테고리/.test(nEmpty) ? ok("검색: 결과 없음 다음 행동 제안") : bad("검색: 결과 없음 제안 없음");

/* (10) 예외 처리: 필터 결과 없음·없는 정보·자료 없음 유지 */
await go("#/adm", 1600);
await page.selectOption('[data-admf="ty"]', "교과");
await page.waitForTimeout(700);
await page.fill('[data-admq]', "없는학과명테스트");
await page.press('[data-admq]', "Enter");
await page.waitForTimeout(1000);
const nEmptyAdm = await page.evaluate(() => ({
  t: document.querySelector("#app").innerText,
  reset: !!document.querySelector("[data-admreset]"),
}));
/조건에 맞는 공개 자료가 없습니다/.test(nEmptyAdm.t) && nEmptyAdm.reset ? ok("예외: 전형 필터 결과 없음·초기화") : bad("예외: 전형 필터 빈 결과 처리 없음");
await go("#/d/없는학과명테스트", 900);
const nNoDept = await page.evaluate(() => document.querySelector("#app").innerText);
/정보 없음/.test(nNoDept) ? ok("예외: 없는 학과 안내") : bad("예외: 없는 학과 안내 없음");
await page.evaluate(() => { ls.set("prof", null); ls.set("pf", null); ls.set("cp", {}); resetPrefs(); });


/* (11) 2026-12-04: 미디어커뮤니케이션 특수 표시 제거 · 최근 점검일 · 학과 개설 여부 */
{
  await go("#/", 1400);
  const menu = await page.evaluate(() => ({
    nav: [...document.querySelectorAll("#nav a.m")].map((a) => a.textContent.trim()),
    foot: (document.querySelector("#ft") || {}).innerText || "",
    body: (document.querySelector("#app") || {}).innerText || "",
  }));
  !menu.nav.includes("미커 학과") && !menu.nav.some((x) => /미커/.test(x))
    ? ok(`메뉴에서 미디어커뮤니케이션 전용 항목 제거(상단 ${menu.nav.length}개)`)
    : bad(`메뉴에 미디어커뮤니케이션 전용 항목이 남아 있음: ${menu.nav.filter((x) => /미커/.test(x)).join(",")}`);
  !/미커 개설|미커 학과/.test(menu.foot + menu.body)
    ? ok("푸터·첫 화면에서 미디어커뮤니케이션 전용 링크 제거")
    : bad("첫 화면·푸터에 미디어커뮤니케이션 전용 링크가 남아 있습니다");

  const srch = await page.evaluate(() => ({ a: (search("미컴") || []).length, b: (search("미디어커뮤니케이션") || []).length }));
  srch.a > 0 && srch.b > 0
    ? ok(`검색은 다른 학과와 동일하게 동작('미컴' ${srch.a}건 · '미디어커뮤니케이션' ${srch.b}건)`)
    : bad(`미디어커뮤니케이션 검색 이상 ${JSON.stringify(srch)}`);

  const fresh = await page.evaluate(() => ({
    stats: (document.querySelector(".home-stats") || {}).innerText || "",
    foot: (document.querySelector("#ft") || {}).innerText || "",
  }));
  fresh.stats.replace(/\s+/g, " ").includes(`최근 점검일 ${CHECKED}`) && fresh.foot.includes(`최근 점검일 ${CHECKED}`)
    ? ok(`첫 화면·푸터에 원자료 기준일과 함께 최근 점검일(${CHECKED}) 표시`)
    : bad(`최근 점검일 표시 이상: ${fresh.stats.replace(/\n/g, " ")} / ${/최근 점검일/.test(fresh.foot)}`);

  await go("#/d/" + encodeURIComponent("미디어커뮤니케이션학과"), 2400);
  await page.waitForSelector(".opbox", { timeout: 12000 }).catch(() => {});
  const opened = await page.evaluate(() => {
    const b = document.querySelector(".opbox");
    return { t: b ? b.innerText : "", rows: document.querySelectorAll(".opbox tbody tr").length, links: document.querySelectorAll('.opbox tbody tr a[href^="#/d/"]').length };
  });
  /개설됨/.test(opened.t) && opened.rows >= 10 && opened.links >= 10
    ? ok(`학과 상세 개설 여부: 개설됨 · 개설 대학 ${opened.rows}곳(모집단위 이름 표시)`)
    : bad(`학과 개설 여부 표시 이상(행 ${opened.rows}, 링크 ${opened.links})`);

  await go("#/d/" + encodeURIComponent("뷰티디자인과"), 2200);
  await page.waitForSelector(".opbox", { timeout: 12000 }).catch(() => {});
  const noneOpen = await page.evaluate(() => (document.querySelector(".opbox") || {}).innerText || "");
  /원자료 기준 미수록/.test(noneOpen) && /개설되지 않았다는 뜻은 아니며/.test(noneOpen)
    ? ok("학과 상세 개설 여부: 원자료 미수록과 그 이유를 함께 표시")
    : bad(`개설 여부 미수록 안내가 없습니다: ${noneOpen.slice(0, 90).replace(/\s+/g, " ")}`);

  await go("#/act", 2000);
  const act = await page.evaluate(() => ({
    head: (document.querySelector("#app .meta") || {}).textContent || "",
    chips: [...document.querySelectorAll(".card .chips")].map((x) => x.innerText).join(" "),
  }));
  act.head.includes(`최근 점검일 ${CHECKED}`) && act.chips.includes(`점검 ${CHECKED}`)
    ? ok("공모전 화면: 최근 점검일과 카드별 점검일 표시")
    : bad(`공모전 점검일 표시 이상(${act.head.slice(0, 40)} / ${act.chips.includes(`점검 ${CHECKED}`)})`);

  await go("#/admission", 2000);
  const chk = await page.evaluate(() => ({
    sec: (document.querySelector("#adm-check") || {}).innerText || "",
    rows: document.querySelectorAll("#adm-check .chkrow").length,
  }));
  /자료 점검 현황/.test(chk.sec) && chk.rows >= 5
    ? ok(`입시 정보: 자료 점검 현황 ${chk.rows}행`)
    : bad(`자료 점검 현황 표 이상(${chk.rows}행)`);
}

/* 2026-12-05: 직업 상세·학과 공시 정보 보강 ----------------------------- */
await go("#/d/" + encodeURIComponent("공무원"), 2200);
const jobUI = await page.evaluate(() => {
  const t = document.querySelector("#app").innerText;
  return {
    h2: [...document.querySelectorAll("#app h2")].map((x) => x.textContent.trim()),
    cards: document.querySelectorAll("#app .deptcard").length,
    chips: document.querySelectorAll("#app .chip").length,
    text: t,
  };
});
["이 직업으로 이어지는 학과", "학과에서 배우는 전공 과목", "필요한 역량", "졸업 후 진출 분야", "관련 자격증", "고교에서 준비하기", "관련 직업", "출처"].every((x) => jobUI.h2.some((h) => h.includes(x))) && jobUI.cards >= 1 && jobUI.chips >= 5 && jobUI.text.includes("임금·고용 전망처럼 원자료에서 확인되지 않은 수치는 넣지 않았습니다")
  ? ok(`직업 상세 보강: 학과 카드 ${jobUI.cards}개 · 전공 과목·필요 역량·자격·준비 과목·관련 직업`)
  : bad(`직업 상세 보강 이상 ${JSON.stringify({ h2: jobUI.h2, cards: jobUI.cards, chips: jobUI.chips })}`);
await go("#/d/" + encodeURIComponent("행정학과"), 2400);
await page.waitForSelector("[data-dpub] table", { timeout: 9000 }).catch(() => {});
const depUI = await page.evaluate(() => {
  const b = document.querySelector("[data-dpub]");
  return { text: b ? b.innerText : "", rows: b ? b.querySelectorAll("tbody tr").length : 0, h2: [...document.querySelectorAll("#app h2")].map((x) => x.textContent.trim()).join("|") };
});
/공시 개설 대학/.test(depUI.text) && /단과대학/.test(depUI.text) && depUI.rows >= 8 && /공시 개설 현황/.test(depUI.h2)
  ? ok(`학과 상세 보강: 대학알리미 공시 표 ${depUI.rows}행 · 개설 대학·단과대학·학위·수업연한`)
  : bad(`학과 공시 정보 이상 ${JSON.stringify({ rows: depUI.rows, text: depUI.text.slice(0, 80) })}`);

/* 8-7. 2026-12-07: D-day·마감 상태는 기기 시간대와 무관하게 한국 날짜(KST) 기준 --
   기기 시간대가 UTC·해외면 하루 늦게(D-1) 계산되던 문제의 재발 방지.
   시계를 KST 자정 직후·정오로 고정해 자정 경계·마감 당일·마감 다음날을 확인합니다. */
const KST_TODAY = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
const kstIso = (dayOffset, hms) => new Date(Date.parse(KST_TODAY + "T00:00:00Z") + dayOffset * 864e5).toISOString().slice(0, 10) + "T" + hms + "+09:00";
const feedAt = async (tz, iso) => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: tz, locale: "ko-KR" });
  const pg = await c.newPage();
  await pg.addInitScript((fixed) => {
    const R = Date;
    class F extends R { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } }
    window.Date = F;
  }, Date.parse(iso));
  await pg.goto(base + "/#/", { waitUntil: "load", timeout: 45000 });
  await pg.waitForSelector(".actrow, .actempty", { timeout: 15000 }).catch(() => {});
  await pg.waitForTimeout(900);
  const out = await pg.evaluate(() => {
    const t = (x) => ((x || {}).textContent || "").replace(/\s+/g, " ").trim();
    const rows = [...document.querySelectorAll(".actrow")];
    return {
      today: typeof TODAY !== "undefined" ? TODAY : "",
      sum: t(document.querySelector(".actsum")),
      rows: rows.map((r) => t(r.querySelector(".actrow-top"))),
      dates: rows.map((r) => (/마감\s*(\d{4}\.\d{2}\.\d{2})/.exec(t(r.querySelector(".actrow-meta"))) || [])[1] || ""),
    };
  });
  await c.close();
  return out;
};
const fNoon = await feedAt("Asia/Seoul", kstIso(0, "12:00:00"));
const fMid = await feedAt("Asia/Seoul", kstIso(0, "00:00:30"));
const fUtc = await feedAt("UTC", kstIso(0, "00:00:30"));
const fNext = await feedAt("Asia/Seoul", kstIso(1, "00:00:30"));
fNoon.today === KST_TODAY && fUtc.today === KST_TODAY && fNext.today !== KST_TODAY
  ? ok(`날짜 기준: 기기 시간대와 무관하게 KST 날짜(${KST_TODAY})로 계산`)
  : bad(`날짜 기준이 기기 시간대를 따름 ${JSON.stringify({ noon: fNoon.today, utc: fUtc.today, next: fNext.today })}`);
JSON.stringify(fMid.rows) === JSON.stringify(fNoon.rows) && JSON.stringify(fUtc.rows) === JSON.stringify(fNoon.rows) && fMid.sum === fNoon.sum && fUtc.sum === fNoon.sum
  ? ok(`자정 경계: KST 00:00 직후·정오·UTC 브라우저의 D-day가 모두 같음(${fNoon.rows[0] || "항목 없음"})`)
  : bad(`자정 경계 D-day 불일치 ${JSON.stringify({ noon: fNoon.rows, mid: fMid.rows, utc: fUtc.rows })}`);
const sameDay = fNoon.rows.find((r, i) => fNoon.dates[i] === KST_TODAY.replace(/-/g, "."));
sameDay
  ? /오늘 마감/.test(sameDay) ? ok(`마감 당일(${KST_TODAY}) 활동은 "오늘 마감" 표시`) : bad(`마감 당일 표시 이상 "${sameDay}"`)
  : ok(`마감 당일 항목 없음 · 표시된 마감일 ${fNoon.dates.filter(Boolean).length}건 모두 오늘 이후`);
/* 마감 다음날 화면에서 확인할 것은 두 가지입니다.
   ① 마감이 지난 활동은 목록에서 빠진다 ② "오늘 마감"은 그날이 마감일인 활동에만 붙는다.
   자료에 마감일이 바로 다음 날인 활동이 있으면(예: 2026-12-13 마감) 그 화면에서는
   "오늘 마감"이 남는 것이 정상이므로, 표시가 사라졌는지가 아니라 어느 활동에 붙었는지 봅니다. */
const NEXT_DAY = kstIso(1, "00:00:00").slice(0, 10);
const nextDay = NEXT_DAY.replace(/-/g, ".");
const dueNext = fNext.rows.filter((r, i) => fNext.dates[i] === nextDay);
fNext.today === NEXT_DAY && fNext.dates.filter(Boolean).every((d) => d >= nextDay) &&
  fNext.rows.every((r, i) => !/오늘 마감/.test(r) || fNext.dates[i] === nextDay) &&
  dueNext.every((r) => /오늘 마감/.test(r))
  ? ok(`마감 다음날(${fNext.today}): 지난 마감은 목록에서 빠지고 "오늘 마감"은 그날 마감 ${dueNext.length}건에만 표시`)
  : bad(`마감 다음날 처리 이상 ${JSON.stringify({ today: fNext.today, expect: NEXT_DAY, dates: fNext.dates, rows: fNext.rows })}`);
await go("#/", 1200);
const dBound = await page.evaluate(() => {
  if (typeof KSTDAY !== "function") return null;
  return {
    before: KSTDAY(Date.UTC(2027, 0, 31, 14, 59, 59)), after: KSTDAY(Date.UTC(2027, 0, 31, 15, 0, 0)),
    same: dday("2026-12-07", "2026-12-07"), plus1: dday("2026-12-07", "2026-12-08"), minus1: dday("2026-12-08", "2026-12-07"),
  };
});
dBound && dBound.before === "2027-01-31" && dBound.after === "2027-02-01" && dBound.same === 0 && dBound.plus1 === 1 && dBound.minus1 === -1
  ? ok(`날짜 계산: 자정 경계(${dBound.before}→${dBound.after})와 같은 날 D-0·다음 날 D-1·지난 날 -1`)
  : bad(`날짜 계산 이상 ${JSON.stringify(dBound)}`);

/* 8-8. 2026-12-07: 지역별 대학 합계·공시 자료 기준·저장 정보 안내 ------------- */
await go("#/", 1400);
const nGeo = await page.evaluate(() => {
  const t = (x) => ((x || {}).textContent || "").replace(/\s+/g, " ").trim();
  const total = D.filter((e) => e.t === "대학").length;
  const links = [...document.querySelectorAll('.home-more a[href^="#/s/"]')].filter((a) => { try { return decodeURIComponent(a.getAttribute("href") || "").includes("대학"); } catch (e) { return false; } });
  const sum = links.reduce((n, a) => n + (+(t(a).match(/(\d+)$/) || [0, 0])[1] || 0), 0);
  return {
    total, links: links.length, sum,
    ps: t([...document.querySelectorAll("#app .meta")].find((x) => /공시 경쟁률/.test(x.textContent || ""))),
  };
});
nGeo.sum === nGeo.total && nGeo.links >= 15
  ? ok(`지역별 대학 ${nGeo.links}개 지역 합계 ${nGeo.sum}곳 = 전체 ${nGeo.total}곳`)
  : bad(`지역별 대학 합계 불일치 ${JSON.stringify(nGeo)}`);
/2026·2025학년도/.test(nGeo.ps) && /2026-12-04/.test(nGeo.ps) && /대학알리미/.test(nGeo.ps)
  ? ok("공시 경쟁률: 기준 학년도·자료 갱신일·출처 표시")
  : bad(`공시 경쟁률 기준 표시 이상 "${(nGeo.ps || "").slice(0, 60)}"`);
await go("#/profile", 1600);
const nStore = await page.evaluate(() => {
  const d = document.querySelector("#app details");
  const t = (x) => ((x || {}).textContent || "").replace(/\s+/g, " ");
  return { det: t(d), priv: !!document.querySelector('#app a[href="privacy.html"]') };
});
/성적/.test(nStore.det) && /보존 기간/.test(nStore.det) && /성적 초기화/.test(nStore.det) && nStore.priv
  ? ok("진학 프로필: 저장 항목·보존 기간·삭제 방법과 개인정보 처리방침 링크")
  : bad(`저장 정보 안내 이상 ${JSON.stringify(nStore).slice(0, 160)}`);

/* 9. 접근성(axe) --------------------------------------------------------- */
try {
  const axeSrc = await (await page.request.get("https://cdn.jsdelivr.net/npm/axe-core@4.10.2/axe.min.js")).text();
  for (const h of ["#/", "#/d/행정학과", "#/admission", "#/feedback", "#/analysis", "#/grades", "#/teacher", "#/susi", "#/sources", "#/compare", "#/settings", "#/login"]) {
    await go(h, 1200);
    await page.waitForTimeout(600);
    await page.addScriptTag({ content: axeSrc });
    const v = await page.evaluate(async () => {
      const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] } });
      return r.violations.map((x) => `${x.id}(${x.nodes.length}: ${x.nodes.map((n) => { const el = document.querySelector(n.target[0]); const cs = el ? getComputedStyle(el) : {}; return (n.target || []).join(" ") + " :: " + String(n.html).slice(0, 70) + " [c=" + cs.color + " bg=" + cs.backgroundColor + " fs=" + cs.fontSize + " w=" + cs.fontWeight + " theme=" + document.documentElement.dataset.theme + "]"; }).slice(0, 2).join(" / ")})`);
    });
    v.length ? bad(`접근성 ${h}: ${v.join(", ")}`) : ok(`접근성 ${h} 위반 0`);
  }
  await page.goto(base + "/university/seoul-national-university/", { waitUntil: "load" });
  await page.addScriptTag({ content: axeSrc });
  const sv = await page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] } });
    return r.violations.map((x) => `${x.id}(${x.nodes.length}: ${x.nodes.map((n) => { const el = document.querySelector(n.target[0]); const cs = el ? getComputedStyle(el) : {}; return (n.target || []).join(" ") + " :: " + String(n.html).slice(0, 70) + " [c=" + cs.color + " bg=" + cs.backgroundColor + " fs=" + cs.fontSize + " w=" + cs.fontWeight + " theme=" + document.documentElement.dataset.theme + "]"; }).slice(0, 2).join(" / ")})`);
  });
  sv.length ? bad(`접근성 정적 페이지: ${sv.join(", ")}`) : ok("접근성 정적 페이지 위반 0");
  // 다크 모드에서도 대비·이름·역할 위반이 없는지 확인합니다.
  await page.goto(base + "/#/", { waitUntil: "load" });
  await page.waitForTimeout(900);
  await page.evaluate(() => setPref("theme", "dark"));
  for (const h of ["#/", "#/settings", "#/login"]) {
    await go(h, 1200);
    await page.addScriptTag({ content: axeSrc });
    const dv = await page.evaluate(async () => {
      const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] } });
      return r.violations.map((x) => `${x.id}(${x.nodes.length}: ${x.nodes.map((n) => { const el = document.querySelector(n.target[0]); const cs = el ? getComputedStyle(el) : {}; return (n.target || []).join(" ") + " :: " + String(n.html).slice(0, 70) + " [c=" + cs.color + " bg=" + cs.backgroundColor + " fs=" + cs.fontSize + " w=" + cs.fontWeight + " theme=" + document.documentElement.dataset.theme + "]"; }).slice(0, 2).join(" / ")})`);
    });
    dv.length ? bad(`다크 접근성 ${h}: ${dv.join(", ")}`) : ok(`다크 접근성 ${h} 위반 0`);
  }
  await page.evaluate(() => resetPrefs());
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
