#!/usr/bin/env node
/**
 * NEXORA 「최근 점검일」·공모전 마감 상태 갱신
 *
 * 매일 아침 운영 점검(scheduled-actions/🌐-nexora-운영-점검-입학처-공지)에서
 *  1) scripts/check-nexora.mjs 결과(서비스·4개 대학 입학처 공지)를 받아
 *  2) 공모전·대외활동 공식 페이지를 직접 열어 보고
 *  3) 실제로 확인된 항목만 data/freshness.json 의 checkedAt(최근 점검일)과 마감 상태를 갱신합니다.
 *
 * 원칙
 *  - 어디가·커리어넷 같은 원자료의 기준일(data/*.json _meta)은 이 스크립트가 건드리지 않습니다.
 *    원자료가 새로 공개되지 않는 한 바뀌지 않아야 하기 때문입니다.
 *  - 접속에 실패했거나 마감일을 확인하지 못한 항목은 이전 확인일을 그대로 두고 이유를 적습니다.
 *    확인하지 못한 것을 '확인됨'으로 올리지 않습니다.
 *
 * 사용:
 *   node scripts/update-freshness.mjs                       오늘(한국 시간) 기준으로 확인·갱신
 *   node scripts/update-freshness.mjs --check <json>        check-nexora.mjs --json 결과를 함께 반영
 *   node scripts/update-freshness.mjs --date 2026-12-04     날짜 지정(시험용)
 *   node scripts/update-freshness.mjs --dry                 파일을 쓰지 않고 결과만 출력
 *   node scripts/update-freshness.mjs --no-net              네트워크 확인 없이 check 결과만 반영
 *
 * 종료 코드: 0 갱신 완료(일부 실패 포함) · 1 저장 오류 · 2 사용법 오류
 * 외부 의존성 없음. Node.js 18 이상.
 */
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const FRESH_PATH = path.join(ROOT, "data/freshness.json");
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36 NexoraFreshness/1.0";

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const DRY = args.includes("--dry");
const NO_NET = args.includes("--no-net");
const DATE = opt("--date") || new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
const CHECK_PATH =
  opt("--check") || "/workspace/work/nexora_research/phase3/check-latest.json";

if (!/^\d{4}-\d{2}-\d{2}$/.test(DATE)) {
  console.error("--date 는 YYYY-MM-DD 형식이어야 합니다.");
  process.exit(2);
}

const kstDate = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(+d) ? "" : d.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
};
const dday = (a, b) => Math.round((new Date(b + "T00:00:00+09:00") - new Date(a + "T00:00:00+09:00")) / 86400000);

/* ---------------------------------------------------------------- 읽기 */

let prev = { _meta: {}, targets: [], activities: [] };
if (existsSync(FRESH_PATH)) {
  try {
    prev = JSON.parse(await readFile(FRESH_PATH, "utf8"));
  } catch (e) {
    console.error(`data/freshness.json 을 읽지 못했습니다: ${e.message}`);
  }
}
const prevTarget = (id) => (prev.targets || []).find((t) => t.id === id) || null;
const prevActivity = (name) => (prev.activities || []).find((a) => a.name === name) || null;

let check = null;
if (existsSync(CHECK_PATH)) {
  try {
    check = JSON.parse(await readFile(CHECK_PATH, "utf8"));
  } catch (e) {
    console.warn(`점검 결과를 읽지 못했습니다(${CHECK_PATH}): ${e.message}`);
  }
}

/* ---------------------------------------------------- index.html 활동 목록 */

const html = await readFile(path.join(ROOT, "index.html"), "utf8");
const activities = [];
const QUOTED = /"((?:[^"\\]|\\.)*)"/g;
for (const line of html.split("\n")) {
  if (!/^B\("(기회|체험|지원|자기계발)"/.test(line)) continue;
  const q = [...line.matchAll(QUOTED)].map((x) => x[1]);
  /* B(유형, 이름, 설명, 출처, 주소, 키워드, {기간·대상·안내}) — 앞 6개 인용 문자열만 씁니다. */
  const [, name, , , url] = q;
  const meta = line.slice(line.indexOf('",{') + 2);
  if (!name || !url || !/^https?:\/\//.test(url)) continue;
  const ds = (meta.match(/ds:"([^"]+)"/) || [])[1] || "";
  const de = (meta.match(/de:"([^"]+)"/) || [])[1] || "";
  activities.push({ name, url, ds, de });
}
const parsedActivityNames = new Set(activities.map((a) => a.name));

/* ------------------------------------------------------------- 확인 도구 */

async function open(url) {
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,*/*;q=0.8" },
      signal: AbortSignal.timeout(20000),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    let body = "";
    for (const enc of ["utf-8", "euc-kr"]) {
      try {
        body = new TextDecoder(enc).decode(buf);
        break;
      } catch {
        body = "";
      }
    }
    return { status: res.status, ok: res.ok, body };
  } catch (e) {
    return { status: 0, ok: false, error: e?.name === "TimeoutError" ? "시간 초과" : String(e?.message || e), body: "" };
  }
}
/** 공고 본문에서 마감일(월.일 · 월/일 · 월월 일일 등) 표기를 찾습니다. */
function deadlineIn(body, iso) {
  if (!body || !iso) return false;
  const [, , m, d] = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/) || [];
  if (!m) return false;
  const mm = +m, dd = +d;
  const text = body.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
  const pats = [
    `${mm}.${dd}`, `${mm}.${d}`, `${mm}/${dd}`, `${mm}/${d}`, `${mm}월 ${dd}일`, `${mm}월 ${d}일`,
    iso, iso.replace(/-/g, "."), `${mm}. ${dd}.`, `${mm}. ${d}.`,
  ];
  return pats.some((p) => text.includes(p));
}
function actStatus(a, today) {
  if (!a.de) return "일정 확인 필요";
  if (today < a.ds) return "신청 예정";
  if (today > a.de) return "마감됨";
  return dday(today, a.de) <= 7 ? "마감 임박" : "신청 가능";
}

/* ------------------------------------------------------------- 대상 구성 */

const targets = [];
const failed = [];

if (check) {
  const checkDate = kstDate(check.checkedAt);
  const http = Array.isArray(check.http) ? check.http : [];
  const okHttp = http.filter((x) => x.ok).length;
  const fresh = checkDate === DATE;
  const svcPrev = prevTarget("site");
  const svc = {
    id: "site",
    name: "NEXORA 실서버 주요 화면",
    kind: "service",
    url: check.base || "https://nexora-blue-eight.vercel.app/",
    checkedAt: fresh ? DATE : svcPrev?.checkedAt || "",
    status: http.length && okHttp === http.length ? "정상" : http.length ? "일부 실패" : "확인 불가",
    detail: http.length
      ? `${okHttp}/${http.length} 경로 응답${okHttp === http.length ? "" : " · " + http.filter((x) => !x.ok).map((x) => x.path).join(", ")}`
      : "응답 기록 없음",
    evidence: fresh ? `check-nexora.mjs ${checkDate} 실행 결과` : `점검 결과 날짜(${checkDate || "없음"})가 오늘(${DATE})과 달라 확인일을 올리지 않았습니다`,
  };
  if (!fresh) failed.push("site");
  targets.push(svc);

  for (const n of check.notices || []) {
    const id = `adm-${n.id}`;
    const p = prevTarget(id);
    const top = (n.titles || [])[0];
    const ok = !!n.ok;
    if (!ok) failed.push(id);
    targets.push({
      id,
      name: `${n.name} 입학처 공지`,
      kind: "admission",
      url: n.url,
      checkedAt: ok && fresh ? DATE : p?.checkedAt || "",
      status: ok ? "정상" : "확인 실패",
      detail: ok
        ? `${n.totalFound || (n.titles || []).length}건 확인${top ? ` · 최신 ${top.title} (${top.date || "날짜 없음"})` : ""}`
        : n.error || "접속 실패",
      evidence: ok && fresh ? `check-nexora.mjs ${checkDate} 실행 결과` : `확인하지 못해 이전 확인일 유지${checkDate ? ` (점검 결과 ${checkDate})` : ""}`,
    });
  }
} else {
  for (const t of prev.targets || []) targets.push({ ...t, evidence: "이번 실행에서 점검 결과 없음 · 이전 확인일 유지" });
  if (!(prev.targets || []).length) console.warn(`점검 결과 파일이 없습니다: ${CHECK_PATH}`);
}

/* --------------------------------------------------------- 공모전 확인 */

const actOut = [];
for (const a of activities) {
  const p = prevActivity(a.name);
  const base = { name: a.name, url: a.url, start: a.ds || "", deadline: a.de || "" };
  if (NO_NET) {
    actOut.push(p ? { ...p } : { ...base, checkedAt: "", status: "일정 확인 필요", deadlineConfirmed: false, evidence: "네트워크 확인 생략" });
    continue;
  }
  const r = await open(a.url);
  if (!r.ok) {
    failed.push(`act-${a.name}`);
    actOut.push({
      ...base,
      checkedAt: p?.checkedAt || "",
      status: p?.status || (a.de ? actStatus(a, DATE) : "일정 확인 필요"),
      deadlineConfirmed: p?.deadlineConfirmed || false,
      evidence: `공식 페이지 접속 실패(${r.error || "응답 " + r.status}) · 이전 확인일 유지`,
    });
    continue;
  }
  const found = deadlineIn(r.body, a.de);
  actOut.push({
    ...base,
    checkedAt: DATE,
    status: actStatus(a, DATE),
    deadlineConfirmed: found,
    evidence: found
      ? "공식 페이지에서 마감일 표기 확인"
      : a.de
        ? "공식 페이지 응답 확인 · 본문에서 마감일 표기를 찾지 못함(공고 직접 확인)"
        : "마감일이 공개되지 않은 상시·수시 프로그램 · 공식 페이지 응답 확인",
  });
}
/* 이전 기록에만 있던 활동은 그대로 남깁니다(화면에서 빠졌더라도 확인 이력 유지). */
for (const p of prev.activities || []) if (!parsedActivityNames.has(p.name)) actOut.push(p);

/* ------------------------------------------------------------- 전체 점검일 */

/* 전체 점검일을 올리는 기준: 실서버·입학처 5곳이 모두 정상이고, 마감일이 있는 공모전을 모두 확인했을 때만. */
const datedActs = actOut.filter((a) => a.deadline);
const actOk = datedActs.every((a) => a.checkedAt === DATE);
const allOk = targets.length >= 5 && targets.every((t) => t.status === "정상") && actOk;
const checkedAt = allOk ? DATE : prev._meta?.checkedAt || "";

const out = {
  _meta: {
    note:
      "화면의 '최근 점검일'은 NEXORA가 매일 아침 실서버·4개 대학 입학처 공지·공모전 공식 페이지를 실제로 확인한 날짜입니다. " +
      "어디가·커리어넷 같은 원자료의 기준일은 원자료가 새로 공개되지 않는 한 바뀌지 않으며, 확인하지 못한 항목은 이전 확인일을 그대로 둡니다.",
    checkedAt,
    updated: DATE,
    targetCount: targets.length,
    activityCount: actOut.length,
    failed: failed.length ? failed : [],
    sourceDates: {
      admission: "어디가 2026·2025학년도 전형 평가기준 및 전년도 결과공개",
      departments: "어디가 학과정보 2027학년도 설치학과",
      careers: "커리어넷 학과·직업 요약",
      activities: "각 기관 공식 공고",
    },
  },
  targets,
  activities: actOut,
};

/* ---------------------------------------------------------------- 저장 */

if (DRY) {
  console.log(JSON.stringify(out, null, 2));
} else {
  try {
    await writeFile(FRESH_PATH, JSON.stringify(out, null, 2) + "\n", "utf8");
  } catch (e) {
    console.error(`data/freshness.json 저장 실패: ${e.message}`);
    process.exit(1);
  }
}

const okN = targets.filter((t) => t.status === "정상").length;
console.log(
  `NEXORA 최근 점검일 ${checkedAt || "(갱신 없음)"} · 확인 ${okN}/${targets.length}곳 · 공모전 ${actOut.length}건` +
    (failed.length ? ` · 확인 실패 ${failed.length}건(${failed.join(", ")})` : "") +
    (DRY ? " · 미리보기(파일 저장 안 함)" : ` · data/freshness.json 저장`)
);
