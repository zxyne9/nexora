/* Nexora service worker. 같은 출처 GET만 처리: 네트워크 우선, 실패 시 캐시.
   서버(Supabase)·글꼴 등 외부 요청과 POST는 건드리지 않아 회원 데이터가 캐시되지 않음. */
const V = "nexora-v40";
const SHELL = ["./", "index.html", "offline.html", "manifest.webmanifest", "favicon.svg", "icons/icon-192.png", "icons/icon-512.png",
  "vendor/supabase.min.js", "data/uni-depts.json", "data/deep-programs.json", "data/entry-results.json", "data/entry-links.json", "data/sources.json", "data/freshness.json", "data/rights.json", "data/pubdept/index.json",
  "biz-info.js", "billing-terms.html", "data/dept-public.json"];
/* 새 버전은 기다리지 않고 바로 활성화합니다(2026-12-03). 권한 확인 수정본이 캐시 때문에 늦게 적용되지 않도록. */
self.addEventListener("install", e => { e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("message", e => { if (e.data === "skipWaiting") self.skipWaiting(); });
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET") return;
  const u = new URL(r.url);
  if (u.origin !== self.location.origin) return;
  e.respondWith(
    fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); } return res; })
      .catch(() => caches.match(r).then(x => x || (r.mode === "navigate" ? caches.match("index.html") : null) || caches.match("offline.html")))
  );
});
