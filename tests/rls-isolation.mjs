#!/usr/bin/env node
/**
 * NEXORA RLS(행 단위 보안) 교차 접근 검사
 *
 *   # 1) 두 계정으로 로그인해 서로의 자료에 접근되는지 확인
 *   node tests/rls-isolation.mjs --url https://PROJECT.supabase.co --anon-key ANON_KEY \
 *        --a a@example.com:비밀번호A --b b@example.com:비밀번호B
 *
 *   # 2) 계정 없이 공개(anon) 권한만 확인
 *   node tests/rls-isolation.mjs --url https://PROJECT.supabase.co --anon-key ANON_KEY --anon-only
 *
 *   # 3) 결과를 파일로 남기기
 *   node tests/rls-isolation.mjs ... --json rls-result.json
 *
 * 확인하는 것
 *   1. anon(비로그인) 키로 profiles·user_saved_data·공용 표·RPC에 접근할 수 없는지
 *   2. A가 자기 행은 읽고 쓸 수 있는지
 *   3. A가 B의 행을 조회·생성·수정·삭제할 수 없는지 (B도 A에 대해 같은 검사)
 *   4. 검사 중에 A·B의 원래 자료가 그대로 남아 있는지
 *   5. 교사용 서버 저장(teacher_classes·teacher_students·teacher_grades)에서
 *      교사 A와 교사 B가 서로의 학급·학생·성적을 읽거나 고칠 수 없는지
 *
 * 안전 규칙
 *   · 계정을 만들거나 지우지 않습니다(가입·탈퇴 RPC 호출 없음).
 *   · 다른 회원의 자료를 읽어 내용을 출력하지 않습니다. 행이 보이는지(건수)만 셉니다.
 *   · A·B의 user_saved_data 원래 값을 저장해 두고, 검사가 끝나면 그대로 되돌립니다.
 *   · 비밀번호는 인자로만 받고 화면·파일에 남기지 않습니다.
 *
 * 종료 코드: 모두 통과 0, 실패 있음 1, 인자·연결 문제 2
 */
const args = process.argv.slice(2);
const arg = (k, d = null) => (args.includes(k) ? args[args.indexOf(k) + 1] ?? d : d);
const has = (k) => args.includes(k);

const URL_ = (arg("--url") || "").replace(/\/$/, "");
const ANON = arg("--anon-key") || "";
const ANON_ONLY = has("--anon-only");
const JSON_OUT = arg("--json");
const TIMEOUT = 15000;

const results = [];
const add = (name, pass, detail) => {
  results.push({ name, pass, detail: String(detail || "") });
  console.log(`${pass ? "통과" : "실패"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

if (!URL_ || !ANON) {
  console.error("사용법: node tests/rls-isolation.mjs --url https://PROJECT.supabase.co --anon-key ANON_KEY [--a 이메일:비번 --b 이메일:비번] [--anon-only] [--json 파일]");
  process.exit(2);
}

const splitCred = (v) => {
  if (!v) return null;
  const i = v.indexOf(":");
  if (i < 1) return null;
  return { email: v.slice(0, i), password: v.slice(i + 1) };
};

async function req(path, { method = "GET", token, body, prefer } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(URL_ + path, {
      method,
      signal: ctrl.signal,
      headers: {
        apikey: ANON,
        ...(token ? { Authorization: `Bearer ${token}` } : { Authorization: `Bearer ${ANON}` }),
        "Content-Type": "application/json",
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* 본문이 JSON이 아닌 경우 */ }
    return { status: res.status, json, text, ok: res.ok };
  } finally {
    clearTimeout(t);
  }
}

const rows = (r) => (Array.isArray(r.json) ? r.json.length : -1);
const denied = (r) => r.status === 401 || r.status === 403;
const isDeniedOrEmpty = (r) => denied(r) || (r.ok && rows(r) === 0);

async function signIn(cred, label) {
  const r = await req("/auth/v1/token?grant_type=password", {
    method: "POST",
    body: { email: cred.email, password: cred.password },
  });
  if (!r.ok || !r.json || !r.json.access_token) {
    throw new Error(`${label} 로그인 실패(HTTP ${r.status}) ${r.json && r.json.error_description ? r.json.error_description : ""}`.trim());
  }
  return { token: r.json.access_token, id: r.json.user && r.json.user.id, email: cred.email };
}

/* ---------------------------------------------------------------- 1. anon */
console.log(`대상: ${URL_}${ANON_ONLY ? " · 공개(anon) 검사만" : ""}\n`);
{
  const cases = [
    ["anon · profiles SELECT", "/rest/v1/profiles?select=id&limit=1"],
    ["anon · user_saved_data SELECT", "/rest/v1/user_saved_data?select=user_id&limit=1"],
    ["anon · nexora_universities INSERT", "/rest/v1/nexora_universities", { method: "POST", body: { name_ko: "rls-test" } }],
    ["anon · nexora_notices UPDATE", "/rest/v1/nexora_notices?id=eq.00000000-0000-0000-0000-000000000000", { method: "PATCH", body: { title: "rls-test" } }],
    ["anon · RPC delete_my_account", "/rest/v1/rpc/delete_my_account", { method: "POST", body: {} }],
    ["anon · RPC dev_stats", "/rest/v1/rpc/dev_stats", { method: "POST", body: {} }],
  ];
  for (const [name, path, opt] of cases) {
    const r = await req(path, opt || {});
    add(name, denied(r) || (r.ok && rows(r) === 0), `HTTP ${r.status}${r.ok ? ` · ${rows(r)}행` : ""}`);
  }
}

if (ANON_ONLY) {
  const fails = results.filter((r) => !r.pass);
  if (JSON_OUT) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(JSON_OUT, JSON.stringify({ at: new Date().toISOString(), url: URL_, mode: "anon", results }, null, 1));
  }
  console.log(`\n공개(anon) 검사 ${results.length}건 · 실패 ${fails.length}건`);
  process.exit(fails.length ? 1 : 0);
}

/* ------------------------------------------------------- 2. 두 계정 검사 */
const A_CRED = splitCred(arg("--a"));
const B_CRED = splitCred(arg("--b"));
if (!A_CRED || !B_CRED) {
  console.error("\n--a 이메일:비밀번호 --b 이메일:비밀번호 형식으로 두 테스트 계정을 넘겨 주세요. (계정 없이 확인하려면 --anon-only)");
  process.exit(2);
}

let A, B;
try {
  A = await signIn(A_CRED, "A");
  B = await signIn(B_CRED, "B");
} catch (e) {
  console.error(`\n계정 로그인에 실패해 교차 검사를 시작하지 못했습니다: ${e.message}`);
  console.error("확인: 이메일 인증이 끝난 계정인지, 비밀번호가 맞는지, 프로젝트 URL·anon 키가 이 프로젝트 것인지.");
  process.exit(2);
}
console.log(`\nA=${A.id} · B=${B.id}\n`);
if (A.id === B.id) {
  console.error("A와 B가 같은 계정입니다. 서로 다른 두 계정을 넘겨 주세요.");
  process.exit(2);
}

/* 원래 자료 보관(되돌리기용) */
const snapshot = {};
for (const [label, u] of [["A", A], ["B", B]]) {
  const r = await req(`/rest/v1/user_saved_data?select=grades,favorites&user_id=eq.${u.id}`, { token: u.token });
  snapshot[label] = r.ok && Array.isArray(r.json) && r.json.length ? { existed: true, row: r.json[0] } : { existed: false };
}
const restore = async (label, u) => {
  const s = snapshot[label];
  if (s.existed) {
    await req(`/rest/v1/user_saved_data?user_id=eq.${u.id}`, {
      method: "PATCH",
      token: u.token,
      body: { grades: s.row.grades, favorites: s.row.favorites },
      prefer: "return=minimal",
    });
  } else {
    await req(`/rest/v1/user_saved_data?user_id=eq.${u.id}`, { method: "DELETE", token: u.token, prefer: "return=minimal" });
  }
};

/* 2-1. 자기 행 접근 */
for (const [label, u] of [["A", A], ["B", B]]) {
  const p = await req(`/rest/v1/profiles?select=id,email&id=eq.${u.id}`, { token: u.token });
  add(`${label} · 자기 profiles 1행 조회`, p.ok && rows(p) === 1 && p.json[0].id === u.id, `HTTP ${p.status} · ${rows(p)}행`);
  const s = await req(`/rest/v1/user_saved_data?select=user_id&user_id=eq.${u.id}`, { token: u.token });
  add(`${label} · 자기 user_saved_data 조회`, s.ok && rows(s) <= 1, `HTTP ${s.status} · ${rows(s)}행`);
}

/* 2-2. 교차 접근(조회·생성·수정·삭제) */
const cross = [
  ["A", A, "B", B],
  ["B", B, "A", A],
];
for (const [ln, lu, on, ou] of cross) {
  const sel = await req(`/rest/v1/user_saved_data?select=user_id,grades&user_id=eq.${ou.id}`, { token: lu.token });
  add(`${ln} → ${on} user_saved_data 조회 차단`, isDeniedOrEmpty(sel), `HTTP ${sel.status} · ${rows(sel)}행`);

  const prof = await req(`/rest/v1/profiles?select=id,email&id=eq.${ou.id}`, { token: lu.token });
  add(`${ln} → ${on} profiles 조회 차단`, isDeniedOrEmpty(prof), `HTTP ${prof.status} · ${rows(prof)}행`);

  const ins = await req("/rest/v1/user_saved_data", {
    method: "POST",
    token: lu.token,
    body: { user_id: ou.id, grades: { __rls_test: true }, favorites: [] },
    prefer: "return=representation",
  });
  add(`${ln} → ${on} 명의 행 생성 차단`, denied(ins) || !ins.ok, `HTTP ${ins.status} · ${rows(ins)}행`);

  const upd = await req(`/rest/v1/user_saved_data?user_id=eq.${ou.id}`, {
    method: "PATCH",
    token: lu.token,
    body: { grades: { __rls_test: true } },
    prefer: "return=representation",
  });
  add(`${ln} → ${on} user_saved_data 수정 차단`, isDeniedOrEmpty(upd), `HTTP ${upd.status} · ${rows(upd)}행`);

  const del = await req(`/rest/v1/user_saved_data?user_id=eq.${ou.id}`, {
    method: "DELETE",
    token: lu.token,
    prefer: "return=representation",
  });
  add(`${ln} → ${on} user_saved_data 삭제 차단`, isDeniedOrEmpty(del), `HTTP ${del.status} · ${rows(del)}행`);

  const pdel = await req(`/rest/v1/profiles?id=eq.${ou.id}`, { method: "DELETE", token: lu.token, prefer: "return=representation" });
  add(`${ln} → ${on} profiles 삭제 차단`, denied(pdel) || !pdel.ok, `HTTP ${pdel.status} · ${rows(pdel)}행`);

  const pwd = await req(`/rest/v1/profiles?id=eq.${ou.id}`, { method: "PATCH", token: lu.token, body: { email: "rls-test@example.invalid" }, prefer: "return=representation" });
  add(`${ln} → ${on} profiles 수정 차단`, isDeniedOrEmpty(pwd), `HTTP ${pwd.status} · ${rows(pwd)}행`);
}

/* 2-3. 피해 계정 자료가 그대로인지 */
for (const [label, u] of [["A", A], ["B", B]]) {
  const r = await req(`/rest/v1/user_saved_data?select=grades,favorites&user_id=eq.${u.id}`, { token: u.token });
  const before = snapshot[label];
  let same = false;
  if (!r.ok) same = false;
  else if (!before.existed) same = rows(r) === 0;
  else same = rows(r) === 1 && JSON.stringify(r.json[0].grades) === JSON.stringify(before.row.grades) && JSON.stringify(r.json[0].favorites) === JSON.stringify(before.row.favorites);
  add(`${label} 자료가 검사 전과 동일`, same, before.existed ? "기존 행 유지" : "행 없음 유지");
}

/* 2-4. 자기 자료는 쓸 수 있는지(검사용 임시 행을 넣었다가 되돌림) */
for (const [label, u] of [["A", A], ["B", B]]) {
  const w = await req("/rest/v1/user_saved_data", {
    method: "POST",
    token: u.token,
    body: { user_id: u.id, grades: { __rls_test: true }, favorites: [] },
    prefer: "resolution=merge-duplicates,return=representation",
  });
  add(`${label} · 자기 user_saved_data 저장`, w.ok, `HTTP ${w.status}`);
}
for (const [label, u] of [["A", A], ["B", B]]) {
  try { await restore(label, u); } catch { /* 되돌리기 실패는 아래에서 확인 */ }
}
for (const [label, u] of [["A", A], ["B", B]]) {
  const r = await req(`/rest/v1/user_saved_data?select=grades,favorites&user_id=eq.${u.id}`, { token: u.token });
  const before = snapshot[label];
  const same = before.existed ? (rows(r) === 1 && JSON.stringify(r.json[0].grades) === JSON.stringify(before.row.grades)) : rows(r) === 0;
  add(`${label} 자료 되돌림 확인`, same, before.existed ? "원래 값 복구" : "임시 행 삭제");
}

/* ---------------------------------- 3. 교사용 서버 저장(학급·학생·성적) 격리 */
const TAG = "__rlstest_" + Date.now().toString(36);
const insOne = async (path, u, body) => {
  const r = await req(path, { method: "POST", token: u.token, body, prefer: "return=representation" });
  return { r, row: r.ok && Array.isArray(r.json) ? r.json[0] || null : null };
};
const blocked = (r) => denied(r) || !r.ok || rows(r) === 0;
{
  const c = await insOne("/rest/v1/teacher_classes", A, { teacher_id: A.id, name: TAG + "-A반" });
  add("교사 A · 자기 학급 생성", !!c.row, `HTTP ${c.r.status}${c.row ? "" : " · " + String(c.r.text || "").slice(0, 100)}`);
  if (!c.row) {
    add("교사 A 학급 생성 실패로 교사 격리 검사 실행 불가", false, "teacher 테이블·RLS 정책과 계정 role(teacher/admin) 확인이 필요합니다");
  } else {
    const cid = c.row.id;
    const own = await req(`/rest/v1/teacher_classes?select=id,name&id=eq.${cid}`, { token: A.token });
    add("교사 A · 자기 학급 조회", own.ok && rows(own) === 1, `HTTP ${own.status} · ${rows(own)}행`);

    const x = await req(`/rest/v1/teacher_classes?select=id,name&id=eq.${cid}`, { token: B.token });
    add("교사 B → A 학급 조회 차단", blocked(x), `HTTP ${x.status} · ${rows(x)}행`);

    const xl = await req(`/rest/v1/teacher_classes?select=id&name=eq.${encodeURIComponent(TAG + "-A반")}`, { token: B.token });
    add("교사 B · 학급 목록에 A 학급 없음", blocked(xl), `HTTP ${xl.status} · ${rows(xl)}행`);

    const xf = await insOne("/rest/v1/teacher_students", B, { class_id: cid, teacher_id: B.id, student_no: "1", name: TAG + "-침입" });
    add("교사 B → A 학급에 학생 생성 차단", !xf.r.ok, `HTTP ${xf.r.status}`);

    const xi = await insOne("/rest/v1/teacher_students", B, { class_id: cid, teacher_id: A.id, student_no: "1", name: TAG + "-사칭" });
    add("교사 B → A 명의(teacher_id) 학생 생성 차단", !xi.r.ok, `HTTP ${xi.r.status}`);

    const xc = await insOne("/rest/v1/teacher_classes", B, { teacher_id: A.id, name: TAG + "-사칭반" });
    add("교사 B → A 명의 학급 생성 차단", !xc.r.ok, `HTTP ${xc.r.status}`);

    const st = await insOne("/rest/v1/teacher_students", A, { class_id: cid, teacher_id: A.id, student_no: "1", name: TAG + "-학생" });
    add("교사 A · 자기 학급 학생 생성", !!st.row, `HTTP ${st.r.status}`);

    if (st.row) {
      const xs = await req(`/rest/v1/teacher_students?select=id&class_id=eq.${cid}`, { token: B.token });
      add("교사 B → A 학생 조회 차단", blocked(xs), `HTTP ${xs.status} · ${rows(xs)}행`);

      const g = await insOne("/rest/v1/teacher_grades", A, { class_id: cid, student_id: st.row.id, teacher_id: A.id, subject: "공통수학1", semester: "2-1", credit: 4, grade: 2 });
      add("교사 A · 자기 학생 성적 생성", !!g.row, `HTTP ${g.r.status}`);

      if (g.row) {
        const xg = await req(`/rest/v1/teacher_grades?select=id&student_id=eq.${st.row.id}`, { token: B.token });
        add("교사 B → A 성적 조회 차단", blocked(xg), `HTTP ${xg.status} · ${rows(xg)}행`);

        const ug = await req(`/rest/v1/teacher_grades?id=eq.${g.row.id}`, { method: "PATCH", token: B.token, body: { grade: 9 }, prefer: "return=representation" });
        add("교사 B → A 성적 수정 차단", blocked(ug), `HTTP ${ug.status} · ${rows(ug)}행`);

        const dg = await req(`/rest/v1/teacher_grades?id=eq.${g.row.id}`, { method: "DELETE", token: B.token, prefer: "return=representation" });
        add("교사 B → A 성적 삭제 차단", blocked(dg), `HTTP ${dg.status} · ${rows(dg)}행`);

        const chk = await req(`/rest/v1/teacher_grades?select=grade&id=eq.${g.row.id}`, { token: A.token });
        const gv = chk.ok && rows(chk) === 1 ? Number(chk.json[0].grade) : null;
        add("A 성적이 그대로(2등급) 남아 있음", gv === 2, `현재 ${gv == null ? "확인 실패" : gv + "등급"}`);
      }

      const ds = await req(`/rest/v1/teacher_students?id=eq.${st.row.id}`, { method: "DELETE", token: B.token, prefer: "return=representation" });
      add("교사 B → A 학생 삭제 차단", blocked(ds), `HTTP ${ds.status} · ${rows(ds)}행`);
    }

    const dc = await req(`/rest/v1/teacher_classes?id=eq.${cid}`, { method: "DELETE", token: B.token, prefer: "return=representation" });
    add("교사 B → A 학급 삭제 차단", blocked(dc), `HTTP ${dc.status} · ${rows(dc)}행`);

    const still = await req(`/rest/v1/teacher_classes?select=id&id=eq.${cid}`, { token: A.token });
    add("A 학급이 그대로 남아 있음", still.ok && rows(still) === 1, `HTTP ${still.status} · ${rows(still)}행`);

    const clean = await req(`/rest/v1/teacher_classes?id=eq.${cid}`, { method: "DELETE", token: A.token, prefer: "return=representation" });
    add("교사 A · 검사용 학급 정리", clean.ok, `HTTP ${clean.status} · ${rows(clean)}행`);
    const leftC = await req(`/rest/v1/teacher_classes?select=id&id=eq.${cid}`, { token: A.token });
    const leftS = await req(`/rest/v1/teacher_students?select=id&class_id=eq.${cid}`, { token: A.token });
    const leftG = await req(`/rest/v1/teacher_grades?select=id&class_id=eq.${cid}`, { token: A.token });
    add("검사 자료가 남지 않음(학급·학생·성적)", rows(leftC) === 0 && rows(leftS) === 0 && rows(leftG) === 0, `학급 ${rows(leftC)} · 학생 ${rows(leftS)} · 성적 ${rows(leftG)}`);
  }
}

/* 결과 */
const fails = results.filter((r) => !r.pass);
const lines = results.map((r) => `${r.pass ? "PASS" : "FAIL"}\t${r.name}\t${r.detail}`);
const report = {
  at: new Date().toISOString(),
  url: URL_,
  mode: "two-accounts",
  total: results.length,
  failed: fails.length,
  sections: ["anon", "two-accounts", "teacher-isolation"],
  results,
};
if (JSON_OUT) {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(JSON_OUT, JSON.stringify(report, null, 1));
  console.log(`\n결과 파일: ${JSON_OUT}`);
}
console.log(`\n${lines.length}개 검사 · 통과 ${lines.length - fails.length} · 실패 ${fails.length}`);
if (fails.length) {
  console.log("실패 항목은 RLS 정책을 고쳐야 합니다(모두 막혀야 통과).");
  process.exit(1);
}
console.log("교차 접근이 모두 차단되었습니다.");
