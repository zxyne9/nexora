#!/usr/bin/env node
/**
 * 교육부 「대학알리미 신입생 충원 현황_대학_학과별」 → NEXORA 공식 모집·지원·경쟁률 자료
 *
 *   node scripts/import-public-stats.mjs
 *   node scripts/import-public-stats.mjs --check
 *
 * 입력
 *   data/raw/academyinfo-freshman-2026.csv   (공시연도 2011~2026, 317,154행, 83MB)
 *   받는 곳: https://www.data.go.kr/data/15163924/fileData.do 의 다운로드
 *     파일 데이터는 로그인 없이 내려받을 수 있습니다(포털 안내).
 *     내려받기 주소는 페이지의 fn_fileDataDown('15163924', …) → /tcs/dss/selectFileDataDownload.do 가
 *     돌려주는 atchFileId 로 /cmm/cmm/fileDownload.do 를 호출합니다. 원본이 커서 저장소에는 넣지 않습니다.
 *   식별자 15163924 · 제공기관 교육부 · 이용허락범위 공공저작물 출처표시(공공누리 제1유형) · 기준연도 2026
 *
 * 출력
 *   data/pubstats/index.json      대학별 행 수·합계 요약
 *   data/pubstats/{학교코드}.json  한 대학의 2025·2026학년도 학과별 모집인원·지원자·경쟁률·충원율
 *
 * 원칙
 *   - 원자료의 경쟁률·충원율 값을 그대로 씁니다. 계산해 만든 값은 따로 표시합니다(합계 경쟁률).
 *   - 모집인원과 지원자가 모두 0인 행은 넣지 않습니다.
 *   - 본교(본분교명 '본교') 행만 넣습니다. 캠퍼스가 분리된 대학은 본교 기준입니다.
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const ROOT = path.resolve(import.meta.dirname, "..");
const CSV = path.join(ROOT, "data/raw/academyinfo-freshman-2026.csv");
const OUT = path.join(ROOT, "data/pubstats");
const CHECK = process.argv.includes("--check");
const YEARS = ["2026", "2025"];
const DATASET_ID = "15163924";

/* ---- 작은 CSV 파서(따옴표 처리) ---- */
function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

if (!existsSync(CSV)) {
  console.error(`원본 CSV가 없습니다: ${path.relative(ROOT, CSV)}`);
  console.error("data.go.kr 15163924(교육부_대학알리미_신입생 충원 현황_대학_학과별)에서 내려받아 이 경로에 두세요.");
  process.exit(1);
}

const idx = JSON.parse(await readFile(path.join(ROOT, "data/pubdept/index.json"), "utf8"));
const codeOf = new Map(idx.schools.map((s) => [s.code, s.n]));
const nameOf = new Map(idx.schools.map((s) => [s.n, s]));
const raw = await readFile(CSV);
const sha = createHash("sha256").update(raw).digest("hex");
const text = raw.toString("utf8").replace(/^\uFEFF/, "");

const lines = text.split(/\r?\n/);
const head = parseCsvLine(lines[0]);
const H = Object.fromEntries(head.map((h, i) => [h, i]));
const need = ["공시연도", "학교코드", "학교명", "본분교명", "단과대학", "학과코드", "학과명", "모집인원_정원내", "지원자_정원내", "경쟁률", "정원내 신입생 충원율"];
for (const k of need) if (H[k] == null) { console.error(`원본에 '${k}' 열이 없습니다(원본 형식이 바뀌었는지 확인)`); process.exit(1); }

const bySchool = new Map(); // code -> rows
let used = 0, skippedYear = 0, skippedCampus = 0, skippedZero = 0, skippedSchool = 0;
for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line) continue;
  const r = parseCsvLine(line);
  const year = r[H["공시연도"]];
  if (!YEARS.includes(year)) { skippedYear++; continue; }
  const code = r[H["학교코드"]];
  if (!codeOf.has(code)) { skippedSchool++; continue; }
  if (r[H["본분교명"]] !== "본교") { skippedCampus++; continue; }
  const quota = Number(r[H["모집인원_정원내"]] || 0);
  const apps = Number(r[H["지원자_정원내"]] || 0);
  if (!quota && !apps) { skippedZero++; continue; }
  const rate = r[H["경쟁률"]] === "" ? null : Number(r[H["경쟁률"]]);
  const fillRaw = r[H["정원내 신입생 충원율"]] === "" ? null : Number(r[H["정원내 신입생 충원율"]]);
  /* 원자료의 충원율이 500%를 넘는 행(모집인원 1명인 계열 단위 등)은 값이 왜곡되어 보여 주지 않고 비웁니다. */
  const fill = fillRaw != null && Number.isFinite(fillRaw) && fillRaw >= 0 && fillRaw <= 500 ? fillRaw : null;
  if (!bySchool.has(code)) bySchool.set(code, []);
  bySchool.get(code).push([
    r[H["학과명"]] || "",
    r[H["단과대학"]] || "",
    Number(year),
    quota,
    apps,
    Number.isFinite(rate) ? rate : null,
    fill,
  ]);
  used++;
}

const files = new Map();
const index = {
  _meta: {
    title: "대학알리미 신입생 충원 현황(학과별) — 모집인원·지원자·경쟁률",
    provider: "교육부(자료 원천: 한국대학교육협의회 대학정보공시센터)",
    sourceName: "교육부_대학알리미_신입생 충원 현황_대학_학과별",
    datasetId: DATASET_ID,
    sourceUrl: `https://www.data.go.kr/data/${DATASET_ID}/fileData.do`,
    license: "공공저작물 출처표시(공공누리 제1유형)",
    attribution: "출처: 교육부·한국대학교육협의회 대학정보공시센터 「신입생 충원 현황(학과별)」",
    years: YEARS,
    collectedAt: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }),
    sourceSha256: sha,
    note: "정원내 모집인원·지원자 기준입니다. 경쟁률·충원율은 원자료 값을 그대로 씁니다. 합계 경쟁률(rate)만 지원자 합 ÷ 모집인원 합으로 계산합니다. 본교 행만 넣었습니다.",
    schools: 0,
    rows: 0,
  },
  schools: [],
};

const codes = [...bySchool.keys()].sort();
for (const code of codes) {
  const rows = bySchool.get(code).sort((a, b) => (b[2] - a[2]) || a[0].localeCompare(b[0], "ko"));
  const sum = {};
  for (const y of YEARS) {
    const rs = rows.filter((r) => r[2] === Number(y));
    const quota = rs.reduce((n, r) => n + r[3], 0);
    const apps = rs.reduce((n, r) => n + r[4], 0);
    sum[y] = { depts: rs.length, quota, apps, rate: quota ? Math.round((apps / quota) * 10) / 10 : null };
  }
  const body = {
    n: codeOf.get(code),
    code,
    years: YEARS,
    cols: ["학과명", "단과대학", "연도", "모집인원(정원내)", "지원자(정원내)", "경쟁률(원자료)", "충원율(원자료)"],
    sum,
    datasetId: DATASET_ID,
    rows,
  };
  files.set(`${code}.json`, JSON.stringify(body) + "\n");
  index.schools.push({ n: body.n, code, rows: rows.length, rate2026: sum["2026"].rate, file: `${code}.json` });
  index._meta.schools++;
  index._meta.rows += rows.length;
}

files.set("index.json", JSON.stringify(index, null, 1) + "\n");
files.set("aliases.json", JSON.stringify({ _meta: { note: "NEXORA 대학 이름 → 대학알리미 학교코드(공시 학과와 같은 코드)" }, map: Object.fromEntries(idx.schools.map((s) => [s.n, s.code])) }, null, 1) + "\n");

if (CHECK) {
  const diff = [];
  for (const [name, content] of files) {
    const abs = path.join(OUT, name);
    if (!existsSync(abs)) { diff.push(name); continue; }
    if ((await readFile(abs, "utf8")) !== content) diff.push(name);
  }
  const extra = existsSync(OUT) ? (await readdir(OUT)).filter((f) => f.endsWith(".json") && !files.has(f)) : [];
  if (diff.length || extra.length) {
    console.error(`공시 경쟁률 자료가 원본과 다릅니다: ${diff.length}건, 남은 파일 ${extra.length}건`);
    process.exit(1);
  }
  console.log(`공시 경쟁률 최신 상태 · 대학 ${index._meta.schools}곳 · 행 ${index._meta.rows.toLocaleString()}개`);
  process.exit(0);
}

const { mkdir } = await import("node:fs/promises");
await mkdir(OUT, { recursive: true });
for (const [name, content] of files) await writeFile(path.join(OUT, name), content, "utf8");
console.log(`변환 완료 · 대학 ${index._meta.schools}곳 · 행 ${index._meta.rows.toLocaleString()}개 · 파일 ${files.size}개`);
console.log(`건너뜀: 학년도 ${skippedYear.toLocaleString()} · 다른 대학 ${skippedSchool.toLocaleString()} · 분교 ${skippedCampus.toLocaleString()} · 모집0 ${skippedZero.toLocaleString()}`);
