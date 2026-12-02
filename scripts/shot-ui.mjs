#!/usr/bin/env node
/**
 * NEXORA 화면 캡처 — 390 / 768 / 1440 전체 페이지 PNG
 *
 *   node scripts/shot-ui.mjs                                  운영 URL 기준
 *   node scripts/shot-ui.mjs --base http://localhost:8080     로컬 미리보기 기준
 *   node scripts/shot-ui.mjs --out downloads --only 390       폭 하나만
 *
 * 홈(#/)을 각 폭에서 열어 스크롤 없는 전체 페이지 PNG로 저장합니다.
 * 폭마다 배율(DSF)을 달리 두는 이유: 크롬은 한 장의 캡처 면적에 상한이 있어
 * 긴 모바일 페이지를 2배로 한 번에 찍으면 실패합니다.
 */
import { chromium } from "playwright";
import path from "node:path";
import { mkdir } from "node:fs/promises";

const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const BASE = opt("--base", "https://nexora-blue-eight.vercel.app").replace(/\/$/, "");
const OUT = path.resolve(opt("--out", "downloads"));
const ONLY = opt("--only", "");
const PLAN = [
  [390, 1.4],
  [768, 1.4],
  [1440, 1.15],
].filter(([w]) => !ONLY || String(w) === String(ONLY));

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
let fail = 0;
for (const [w, dsf] of PLAN) {
  const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, isMobile: w < 768, hasTouch: w < 768, deviceScaleFactor: dsf });
  const page = await ctx.newPage();
  try {
    await page.goto(BASE + "/#/", { waitUntil: "load", timeout: 60000 });
    await page.waitForTimeout(2400);
    const info = await page.evaluate(() => ({ h: document.documentElement.scrollHeight, sx: document.documentElement.scrollWidth - document.documentElement.clientWidth, h1: document.querySelectorAll("h1").length }));
    const file = path.join(OUT, `nexora-ui-${w}.png`);
    try {
      await page.screenshot({ path: file, fullPage: true });
    } catch {
      // 캡처 면적 상한에 걸리면 1배로 한 번 더 시도합니다.
      await page.screenshot({ path: file, fullPage: true, scale: "css" });
    }
    console.log(`${w}px · 높이 ${info.h} · 가로 넘침 ${info.sx} · H1 ${info.h1} → ${file}`);
    if (info.sx > 2) fail++;
  } catch (e) {
    console.log(`${w}px 캡처 실패: ${e.message}`);
    fail++;
  }
  await ctx.close();
}
await browser.close();
process.exit(fail ? 1 : 0);
