#!/usr/bin/env node
/**
 * 대학알리미 공시 「학교별 학부·과(전공) 리스트」 → NEXORA 공식 학과 자료 변환
 *
 *   node scripts/import-public-depts.mjs
 *   node scripts/import-public-depts.mjs --check   (자료가 원본과 같은지만 확인)
 *
 * 입력
 *   data/raw/academyinfo-dept-2024.xlsx
 *     출처: 대학알리미 자료실 「2024년 하반기 기준 학교별 학부/과(전공) 리스트」
 *           https://www.academyinfo.go.kr/brd/brd0520/selectDetail.do?ntce_sntc_sno=160&bbs_gubun=rfbr&no=19
 *           공공데이터포털 「교육부_대학알리미_학교별 학부_학과(전공) 리스트」 식별자 15139338 (이용허락범위 제한 없음)
 *     자료기준일 2024-10-07
 *
 * 출력
 *   data/pubdept/index.json        대학별 요약(학교코드·본분교·지역·학과 수·파일 이름)
 *   data/pubdept/{학교코드}.json    대학 한 곳의 공시 학과 목록
 *   data/pubdept/aliases.json      NEXORA 대학 이름 → 공시 학교코드 (이름이 다른 경우)
 *
 * 원칙
 *   - 폐지·변경[폐지]·통합[폐지]·분리[폐지] 학과는 넣지 않습니다(현재 개설 학과만).
 *   - 대학·전문대학의 학사·전문학사 과정만 넣습니다(대학원 제외).
 *   - 값이 없는 칸은 빈 문자열로 두고 추측해 채우지 않습니다.
 *   - 원본 엑셀을 읽는 데 외부 패키지를 쓰지 않습니다(zip + XML 직접 해석).
 */
import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { createHash } from "node:crypto";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRC = path.join(ROOT, "data/raw/academyinfo-dept-2024.xlsx");
const OUT = path.join(ROOT, "data/pubdept");
const CHECK = process.argv.includes("--check");
const REF_DATE = "2024-10-07";
const DATASET_ID = "15139338";

/* ------------------------------------------------------------- zip 읽기 */
function readZip(buf) {
  // End of central directory (EOCD) 찾기: 뒤에서부터 signature 0x06054b50
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("xlsx(zip) 구조를 찾지 못했습니다");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("zip 중앙 디렉터리 손상");
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    // 로컬 헤더: 이름·extra 길이를 다시 읽어 데이터 시작점을 구한다
    const lnameLen = buf.readUInt16LE(localOff + 26);
    const lextraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lnameLen + lextraLen;
    const raw = buf.subarray(dataStart, dataStart + csize);
    files.set(name, { method, raw });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return {
    names: [...files.keys()],
    text(name) {
      const f = files.get(name);
      if (!f) return null;
      const data = f.method === 0 ? f.raw : zlib.inflateRawSync(f.raw);
      return data.toString("utf8");
    },
  };
}

const unxml = (s) =>
  s
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

function sharedStrings(xml) {
  if (!xml) return [];
  const out = [];
  for (const si of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    let s = "";
    for (const t of si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) s += unxml(t[1]);
    out.push(s);
  }
  return out;
}

function sheetRows(xml, sst) {
  const rows = [];
  for (const rm of xml.matchAll(/<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[2].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>|<c([^>]*)\/>/g)) {
      const attrs = cm[1] || cm[3] || "";
      const body = cm[2] || "";
      const ref = /r="([A-Z]+)\d+"/.exec(attrs);
      if (!ref) continue;
      let col = 0;
      for (const ch of ref[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
      col -= 1;
      const type = /t="([^"]+)"/.exec(attrs)?.[1];
      let v = "";
      if (type === "inlineStr") {
        const t = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body);
        v = t ? unxml(t[1]) : "";
      } else {
        const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
        v = vm ? vm[1] : "";
        if (type === "s") v = sst[+v] ?? "";
        else v = unxml(v);
      }
      row[col] = v.trim();
    }
    rows.push(row);
  }
  return rows;
}

/* -------------------------------------------------------------- 변환 */
const DEAD = new Set(["폐지", "변경[폐지]", "통합[폐지]", "분리[폐지]"]);
const COLS = {
  year: "조사년도", name: "학교명", code: "학교코드", kind: "대학구분", campus: "본분교",
  region: "(대학)지역", college: "단과대학명", deptCode: "학교별학과코드", dept: "학부·과(전공)명",
  day: "주야간구분", feature: "학과특성", status: "학과상태", big: "대계열분류", mid: "중계열분류",
  small: "소계열분류", own: "대학자체대계열", years: "수업연한", degree: "학위과정", area: "(학과)소재지",
};

function parseWorkbook(buf) {
  const zip = readZip(buf);
  const sst = sharedStrings(zip.text("xl/sharedStrings.xml"));
  const sheetName = zip.names.find((n) => /^xl\/worksheets\/sheet1\.xml$/.test(n)) || zip.names.find((n) => /^xl\/worksheets\/.*\.xml$/.test(n));
  if (!sheetName) throw new Error("워크시트를 찾지 못했습니다");
  return sheetRows(zip.text(sheetName), sst);
}

function build(rows) {
  // 머리글 행 찾기
  let hi = rows.findIndex((r) => r.includes(COLS.year) && r.includes(COLS.dept));
  if (hi < 0) throw new Error("머리글 행(조사년도·학부·과(전공)명)을 찾지 못했습니다");
  const head = rows[hi];
  const idx = {};
  for (const [k, label] of Object.entries(COLS)) idx[k] = head.indexOf(label);

  const schools = new Map(); // code -> {code,n,campus,kind,region,depts[]}
  let total = 0, skippedStatus = 0, skippedDegree = 0, skippedKind = 0;
  for (const r of rows.slice(hi + 1)) {
    const name = r[idx.name];
    if (!name) continue;
    const kind = r[idx.kind] || "";
    const degree = r[idx.degree] || "";
    const status = r[idx.status] || "";
    if (!/^(대학|전문대학)$/.test(kind)) { skippedKind++; continue; }
    if (!/^(학사|전문학사)$/.test(degree)) { skippedDegree++; continue; }
    if (DEAD.has(status)) { skippedStatus++; continue; }
    const code = r[idx.code] || "";
    const campus = r[idx.campus] || "";
    let s = schools.get(code);
    if (!s) {
      s = { code, n: name, campus, kind, region: r[idx.region] || "", depts: [] };
      schools.set(code, s);
    }
    s.depts.push([
      r[idx.dept] || "",
      r[idx.deptCode] || "",
      r[idx.big] || "",
      r[idx.mid] || "",
      r[idx.small] || "",
      degree,
      r[idx.years] || "",
      r[idx.day] || "",
      r[idx.college] || "",
      status,
    ]);
    total++;
  }
  for (const s of schools.values()) {
    s.depts.sort((a, b) => a[0].localeCompare(b[0], "ko"));
    s.depts = s.depts.filter((d, i, arr) => !i || d[0] !== arr[i - 1][0] || d[1] !== arr[i - 1][1]);
  }
  return { schools: [...schools.values()], total, skippedStatus, skippedDegree, skippedKind };
}

/* ---------------------------------------------------------- NEXORA 이름 맞추기 */
const siteNames = [...new Set([
  ...Object.keys(JSON.parse(await readFile(path.join(ROOT, "data/uni-depts.json"), "utf8"))),
  ...(JSON.parse(await readFile(path.join(ROOT, "data/seo-meta.json"), "utf8")).unis || []).map((u) => u.n),
])].sort((a, b) => a.localeCompare(b, "ko"));
const base = (n) => n.replace(/\(.*?\)/g, "").replace(/\s+/g, "").trim();
const ALIAS = {
  "공주대학교": "국립공주대학교",
  "부경대학교": "국립부경대학교",
  "영진전문대학": "영진전문대학교",
  KAIST: "한국과학기술원",
  GIST: "광주과학기술원",
  UNIST: "울산과학기술원",
  DGIST: "대구경북과학기술원",
};

function matchSchools(schools) {
  const byBase = new Map();
  for (const s of schools) {
    const k = base(s.n);
    if (!byBase.has(k)) byBase.set(k, []);
    byBase.get(k).push(s);
  }
  const map = {};       // NEXORA 이름 -> 공시 학교
  const missing = [];
  for (const name of siteNames) {
    const direct = schools.find((s) => s.n === name && s.campus === "본교");
    let hit = direct || null;
    if (!hit) {
      const alias = ALIAS[name];
      if (alias) hit = schools.find((s) => s.n === alias) || null;
    }
    if (!hit) {
      const cand = byBase.get(base(name)) || [];
      hit = cand.find((s) => s.campus === "본교") || cand[0] || null;
    }
    if (hit) map[name] = hit.code;
    else missing.push(name);
  }
  return { map, missing };
}

/* --------------------------------------------------------------- 실행 */
if (!existsSync(SRC)) {
  console.error(`원본 파일이 없습니다: ${path.relative(ROOT, SRC)}`);
  console.error("대학알리미 자료실에서 「학교별 교육편제단위 정보」 엑셀을 받아 이 경로에 두세요.");
  process.exit(1);
}
const buf = await readFile(SRC);
const sha = createHash("sha256").update(buf).digest("hex");
const { schools, total, skippedStatus, skippedDegree, skippedKind } = build(parseWorkbook(buf));
const { map, missing } = matchSchools(schools);

const targets = Object.entries(map).map(([site, code]) => ({ site, s: schools.find((x) => x.code === code) }));
targets.sort((a, b) => a.site.localeCompare(b.site, "ko"));

const index = {
  _meta: {
    title: "대학알리미 공시 학교별 학부·과(전공) 목록",
    provider: "한국대학교육협의회 대학정보공시센터",
    sourceName: "교육부_대학알리미_학교별 학부_학과(전공) 리스트",
    datasetId: DATASET_ID,
    sourceUrl: "https://www.data.go.kr/data/15139338/fileData.do",
    downloadUrl: "https://www.academyinfo.go.kr/brd/brd0520/selectDetail.do?ntce_sntc_sno=160&bbs_gubun=rfbr&no=19",
    license: "이용허락범위 제한 없음(공공데이터포털 등록 기준) · 대학알리미 공공데이터 이용정책: 영리목적 이용 포함 자유 활용",
    attribution: "출처: 한국대학교육협의회 대학정보공시센터(대학알리미) 학교별 학부·과(전공) 리스트, 자료기준일 2024-10-07",
    referenceDate: REF_DATE,
    academicYear: "2024",
    collectedAt: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" }),
    sourceSha256: sha,
    schools: targets.length,
    departments: targets.reduce((n, t) => n + t.s.depts.length, 0),
    note: "폐지 학과와 대학원 과정은 넣지 않았습니다. 학과명은 공시 교육편제단위 이름이라 실제 모집단위 이름과 다를 수 있습니다.",
  },
  schools: targets.map((t) => ({
    n: t.site,
    officialName: t.s.n,
    code: t.s.code,
    campus: t.s.campus,
    kind: t.s.kind,
    region: t.s.region,
    depts: t.s.depts.length,
    file: `${t.s.code}.json`,
  })),
  unmatched: missing,
};

const files = new Map();
files.set("index.json", JSON.stringify(index, null, 1) + "\n");
files.set("aliases.json", JSON.stringify({ _meta: { note: "NEXORA 대학 이름 → 대학알리미 학교코드" }, map: Object.fromEntries(targets.map((t) => [t.site, t.s.code])), unmatched: missing }, null, 1) + "\n");
for (const t of targets) {
  const body = {
    n: t.site,
    officialName: t.s.n,
    code: t.s.code,
    campus: t.s.campus,
    kind: t.s.kind,
    region: t.s.region,
    ref: REF_DATE,
    datasetId: DATASET_ID,
    cols: ["학과명", "학과코드", "대계열", "중계열", "소계열", "학위과정", "수업연한", "주야간", "단과대학", "학과상태"],
    depts: t.s.depts,
  };
  files.set(`${t.s.code}.json`, JSON.stringify(body) + "\n");
}

if (CHECK) {
  let same = 0, diff = [];
  for (const [name, content] of files) {
    const abs = path.join(OUT, name);
    if (!existsSync(abs)) { diff.push(name); continue; }
    if ((await readFile(abs, "utf8")) !== content) diff.push(name);
    else same++;
  }
  const extra = existsSync(OUT) ? (await readdir(OUT)).filter((f) => f.endsWith(".json") && !files.has(f)) : [];
  if (diff.length || extra.length) {
    console.error(`공시 학과 자료가 원본과 다릅니다: 바뀜/없음 ${diff.length}건, 남은 파일 ${extra.length}건`);
    process.exit(1);
  }
  console.log(`공시 학과 자료 최신 상태 · 대학 ${index._meta.schools}곳 · 학과 ${index._meta.departments.toLocaleString()}개 · 파일 ${same}개`);
  process.exit(0);
}

await mkdir(OUT, { recursive: true });
for (const f of existsSync(OUT) ? await readdir(OUT) : []) {
  if (f.endsWith(".json") && !files.has(f)) await writeFile(path.join(OUT, f), "");
}
for (const [name, content] of files) await writeFile(path.join(OUT, name), content, "utf8");

console.log(`변환 완료 · 대학 ${index._meta.schools}곳 · 학과 ${index._meta.departments.toLocaleString()}개 · 파일 ${files.size}개`);
console.log(`원본 행 처리: 대학원·기타 제외 ${skippedKind.toLocaleString()} · 학위과정 제외 ${skippedDegree.toLocaleString()} · 폐지 제외 ${skippedStatus.toLocaleString()}`);
if (missing.length) console.log(`공시 자료에서 찾지 못한 NEXORA 대학 ${missing.length}곳: ${missing.join(", ")}`);
