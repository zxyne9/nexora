#!/usr/bin/env node
/**
 * NEXORA 자료 백업·복구 검증
 *
 *   node scripts/backup-data.mjs <출력경로.json>        자료와 저장소 상태를 한 파일로 백업
 *   node scripts/backup-data.mjs --verify <백업파일>    백업이 지금 자료와 같은지(복구 가능한지) 검사
 *
 * 백업에 담는 것
 *   · data/ 아래 JSON 전체(내용 + sha256 + 바이트 수)
 *   · index.html·약관·개인정보·서비스워커 등 사이트 파일의 sha256과 크기(내용은 git에 있음)
 *   · git 커밋 해시, 운영 주소, 백업 시각
 *
 * 담지 않는 것
 *   · Supabase 표 안의 회원 데이터(브라우저에서 service_role 키를 쓸 수 없고, 쓰지 않는 것이 원칙)
 *   · 성적·관심 목록 같은 브라우저 저장 값
 */
import { readFile, writeFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { existsSync } from "node:fs";

const ROOT = path.resolve(import.meta.dirname, "..");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
// data/adm-rows.json은 2026-12-08에 공개 저장소에서 뺐습니다. 로컬에 있을 때만 함께 담습니다.
const DATA_FILES = ["data/uni-depts.json", "data/adm-rows.json", "data/deep-programs.json", "data/seo-meta.json"];
const SITE_FILES = ["index.html", "privacy.html", "terms.html", "404.html", "offline.html", "sw.js", "sitemap.xml", "robots.txt", "manifest.webmanifest", "vercel.json"];

const args = process.argv.slice(2);
const verifyIdx = args.indexOf("--verify");

if (verifyIdx >= 0) {
  const file = args[verifyIdx + 1];
  if (!file) { console.error("백업 파일 경로가 필요합니다"); process.exit(2); }
  const backup = JSON.parse(await readFile(file, "utf8"));
  let bad = 0, checked = 0;
  for (const [rel, rec] of Object.entries(backup.files || {})) {
    const abs = path.join(ROOT, rel);
    if (!existsSync(abs)) { console.log(`x 없음: ${rel}`); bad++; continue; }
    const buf = await readFile(abs);
    checked++;
    if (sha(buf) !== rec.sha256) { console.log(`x 내용 다름: ${rel}`); bad++; }
  }
  for (const [rel, rec] of Object.entries(backup.site || {})) {
    const abs = path.join(ROOT, rel);
    if (!existsSync(abs)) { console.log(`x 없음: ${rel}`); bad++; continue; }
    checked++;
    if (sha(await readFile(abs)) !== rec.sha256) { console.log(`! 배포 후 달라짐: ${rel}`); }
  }
  console.log(`복구 검증 · 확인 ${checked}개 · 불일치 ${bad}개`);
  process.exit(bad ? 1 : 0);
}

const out = args[0] || "downloads/nexora-backup.json";
const git = (a) => { try { return execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim(); } catch { return ""; } };

const files = {};
const missing = [];
for (const rel of DATA_FILES) {
  const abs = path.join(ROOT, rel);
  if (!existsSync(abs)) { missing.push(rel); continue; }
  const buf = await readFile(abs);
  files[rel] = { sha256: sha(buf), bytes: buf.length, json: JSON.parse(buf.toString("utf8")) };
}
const site = {};
for (const rel of SITE_FILES) {
  const abs = path.join(ROOT, rel);
  if (!existsSync(abs)) continue;
  const buf = await readFile(abs);
  site[rel] = { sha256: sha(buf), bytes: buf.length };
}
const pages = { university: 0, department: 0 };
for (const dir of ["university", "department"]) {
  const abs = path.join(ROOT, dir);
  if (existsSync(abs)) pages[dir] = (await readdir(abs, { withFileTypes: true })).filter((d) => d.isDirectory()).length;
}

const backup = {
  _meta: {
    name: "NEXORA 자료 백업",
    created_at: new Date().toISOString(),
    base_url: "https://nexora-blue-eight.vercel.app",
    github: "https://github.com/zxyne9/nexora",
    commit: git(["rev-parse", "HEAD"]),
    branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
    note: "data/ JSON은 내용까지, 사이트 파일은 sha256과 크기만 담습니다(내용은 git 커밋에 있음). Supabase 표의 회원 데이터는 service_role 키 없이 내보낼 수 없고, 성적·관심 목록은 원래 서버로 보내지 않습니다.",
    restore: "node scripts/backup-data.mjs --verify <이 파일> 로 복구 가능 여부를 확인한 뒤, data/ JSON을 같은 경로에 덮어씁니다.",
    counts: {
      universities: Object.keys(JSON.parse(await readFile(path.join(ROOT, "data/uni-depts.json"), "utf8"))).length,
      admission_rows: (() => {
        const p = path.join(ROOT, "data/adm-rows.json");
        if (!existsSync(p)) return 0;
        const a = JSON.parse(execFileSync("cat", [p], { encoding: "utf8" }));
        return a.row.length + a.row6.length;
      })(),
      static_pages: pages,
    },
  },
  files,
  site,
};

await writeFile(path.join(ROOT, out), JSON.stringify(backup, null, 1), "utf8");
console.log(`백업 저장: ${out} · 자료 ${Object.keys(files).length}개 · 사이트 파일 ${Object.keys(site).length}개 · 정적 페이지 ${pages.university}+${pages.department}`);
if (missing.length) console.log(`빠진 자료(저장소에 없음): ${missing.join(", ")}`);
