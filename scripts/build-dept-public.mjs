#!/usr/bin/env node
/**
 * NEXORA 학과별 공시 개설 현황 요약 만들기
 *
 *   node scripts/build-dept-public.mjs            data/dept-public.json 생성·갱신
 *   node scripts/build-dept-public.mjs --check    저장소 파일이 원자료와 같은지 확인(다르면 종료 코드 1)
 *
 * 입력
 *   data/pubdept/*.json   대학알리미 「학교별 학부·과(전공) 리스트」 (2024-10-07 기준)
 *                         공공데이터포털 식별자 15139338, 이용허락범위 제한 없음
 *   data/uni-depts.json    어디가 2027 설치학과(모집단위) 이름 — 10곳 이상 대학에 있는 학과
 *   index.html             NEXORA가 학과 상세 화면을 가진 학과(P( · A("학과") 이름
 *
 * 출력
 *   data/dept-public.json  학과 이름 → 대학별 공시 값(대학, 모집단위, 대계열, 학위과정,
 *                          수업연한, 주야간, 단과대학, 학과상태)을 그대로 담은 요약
 *
 * 원칙
 *   - 원자료에 있는 값만 옮깁니다. 없는 값은 빈 문자열로 두고 추측해 채우지 않습니다.
 *   - 화면에 쓰는 학과만 담습니다(전체 4,700여 이름을 다 넣으면 2MB가 넘어 모바일에서 느립니다).
 *   - 학과 이름은 index.html과 같은 규칙(괄호·공백·가운뎃점 제거)으로 묶습니다.
 *   - 폐지 학과는 import-public-depts.mjs에서 이미 빠져 있습니다.
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const CHECK = process.argv.includes("--check");
const OUT = path.join(ROOT, "data/dept-public.json");
const PD = path.join(ROOT, "data/pubdept");
const BUILT = "2026-12-05";

/* index.html의 DK와 같은 규칙입니다. */
const DK = (s) =>
  String(s || "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\s/g, "")
    .replace(/[·・ㆍ∙]/g, "");

const cut = (s, n = 40) => String(s || "").slice(0, n);

/* ------------------------------------------------------------ 대상 학과 */
const uniDepts = JSON.parse(await readFile(path.join(ROOT, "data/uni-depts.json"), "utf8"));
const uniCount = new Map();
for (const u of Object.keys(uniDepts)) {
  for (const d of String(uniDepts[u]).split("|")) {
    if (!d) continue;
    const k = DK(d);
    if (!uniCount.has(k)) uniCount.set(k, new Set());
    uniCount.get(k).add(u);
  }
}
const names = new Set([...uniCount].filter(([, v]) => v.size >= 10).map(([k]) => k));

const html = await readFile(path.join(ROOT, "index.html"), "utf8");
for (const line of html.split("\n")) {
  const p = /^P\("([^"]+)"/.exec(line);
  if (p) names.add(DK(p[1]));
  const a = /^A\("학과","([^"]+)"/.exec(line);
  if (a) names.add(DK(a[1]));
}

/* ------------------------------------------------------------ 공시 자료 */
const groups = new Map();
const files = (await readdir(PD)).filter((f) => /^\d+\.json$/.test(f));
for (const f of files) {
  const d = JSON.parse(await readFile(path.join(PD, f), "utf8"));
  for (const r of d.depts || []) {
    const k = DK(r[0]);
    if (!names.has(k)) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push([
      d.n, // 대학
      cut(r[0], 60), // 모집단위 이름
      cut(r[2], 20), // 대계열
      cut(r[5], 10), // 학위과정
      cut(r[6], 10), // 수업연한
      cut(r[7], 10), // 주야간
      cut(r[8], 40), // 단과대학
      cut(r[9], 20), // 학과상태
    ]);
  }
}

const depts = {};
let rows = 0;
for (const k of [...groups.keys()].sort((a, b) => a.localeCompare(b, "ko"))) {
  const list = groups.get(k).sort((a, b) => a[0].localeCompare(b[0], "ko") || a[1].localeCompare(b[1], "ko"));
  depts[k] = {
    n: k,
    uni: new Set(list.map((r) => r[0])).size,
    rows: list,
  };
  rows += list.length;
}

const out = {
  _meta: {
    title: "학과별 대학알리미 공시 개설 현황",
    sourceName: "교육부_대학알리미_학교별 학부_학과(전공) 리스트",
    provider: "교육부·한국대학교육협의회 대학정보공시센터",
    datasetId: "15139338",
    sourceUrl: "https://www.data.go.kr/data/15139338/fileData.do",
    referenceDate: "2024-10-07",
    license: "이용허락범위 제한 없음(공공데이터포털 등록 기준)",
    attribution: "출처: 한국대학교육협의회 대학정보공시센터(대학알리미) 학교별 학부·과(전공) 리스트, 자료기준일 2024-10-07",
    builtAt: BUILT,
    depts: Object.keys(depts).length,
    rows,
    note: "화면에 학과 상세가 있는 학과(10곳 이상 대학 설치 + NEXORA 학과 소개 학과)만 담았습니다. 값은 원자료 그대로이고, 없는 값은 빈 문자열입니다.",
  },
  depts,
};

const text = JSON.stringify(out);
const prev = await readFile(OUT, "utf8").catch(() => "");
if (CHECK) {
  const same = prev && JSON.stringify(JSON.parse(prev)) === text;
  console.log(`${same ? "ok  " : "FAIL"} data/dept-public.json · 학과 ${out._meta.depts}개 · ${rows.toLocaleString()}행`);
  if (!same) console.log("     node scripts/build-dept-public.mjs 로 다시 만드세요.");
  process.exit(same ? 0 : 1);
}
await writeFile(OUT, text);
console.log(`ok  data/dept-public.json · 학과 ${out._meta.depts}개 · ${rows.toLocaleString()}행 · ${Math.round(text.length / 1024)}KB`);
