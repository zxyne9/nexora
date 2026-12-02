/* NEXORA 사업자 정보 — 단일 원본.
 *
 * 유료 서비스·광고를 시작하기 전에는 active:false 이며,
 * 사업자등록번호·주소·전화번호 같은 값이 화면에 절대 나오지 않습니다.
 * 값이 하나라도 비었거나 형식이 틀리면 active 값이 true 이더라도 무료 운영 안내로 되돌립니다.
 *
 * 값을 채운 뒤 active 값을 true 로 바꾸면 index.html 푸터·서비스 안내·약관·개인정보 처리방침·
 * 유료 서비스 안내가 같은 값으로 함께 바뀝니다.
 */
(function () {
  var BIZ = {
    active: false,                     // 사업자등록 완료 후 true
    name: "넥스로라",                    // 상호
    brand: "NEXORA",
    representative: "",                // 대표자(보호자) 성명
    bizNo: "",                         // 사업자등록번호 (숫자 3-2-5자리)
    mailOrderNo: "",                   // 통신판매업 신고번호
    mailOrderExempt: false,            // 간이과세자로 신고 면제이면 true
    mailOrderAgency: "울산광역시 남구청",
    address: "",                       // 사업장 주소
    tel: "",                           // 고객센터 전화
    email: "nexora.help.kr@gmail.com",
    privacyOfficer: "",                // 개인정보 보호책임자
    privacyContact: "nexora.help.kr@gmail.com",
    hosting: "Vercel Inc.",
    updated: ""                        // 확인일 YYYY-MM-DD
  };

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function t(s) { return String(s == null ? "" : s).trim(); }

  function valid() {
    if (!BIZ.active) return false;
    var ok =
      t(BIZ.name).length > 0 &&
      t(BIZ.representative).length >= 2 &&
      /^\d{3}-\d{2}-\d{5}$/.test(t(BIZ.bizNo)) &&
      t(BIZ.address).length >= 10 &&
      /^0\d{1,2}-\d{3,4}-\d{4}$/.test(t(BIZ.tel)) &&
      t(BIZ.email).indexOf("@") > 0 &&
      t(BIZ.privacyOfficer).length >= 2 &&
      t(BIZ.hosting).length > 0 &&
      (t(BIZ.mailOrderNo).length > 0 || BIZ.mailOrderExempt === true);
    if (ok === false && BIZ.active && window.console && console.warn) {
      console.warn("[NEXORA] BIZ_INFO 활성화 값이 올바르지 않아 무료 운영 안내로 표시합니다. representative·bizNo·address·tel·privacyOfficer·(mailOrderNo 또는 mailOrderExempt)를 확인하세요.");
    }
    return ok;
  }

  function rows() {
    var r = [], k;
    r.push(["상호", esc(t(BIZ.name)) + (t(BIZ.brand) && t(BIZ.brand) !== t(BIZ.name) ? " (" + esc(t(BIZ.brand)) + ")" : "")]);
    if (t(BIZ.representative)) r.push(["대표자", esc(t(BIZ.representative))]);
    if (t(BIZ.bizNo)) r.push(["사업자등록번호", esc(t(BIZ.bizNo))]);
    if (t(BIZ.mailOrderNo)) r.push(["통신판매업", esc(t(BIZ.mailOrderNo)) + (t(BIZ.mailOrderAgency) ? " (신고기관: " + esc(t(BIZ.mailOrderAgency)) + ")" : "")]);
    else if (BIZ.mailOrderExempt === true) r.push(["통신판매업", "신고 면제(간이과세자)"]);
    if (t(BIZ.address)) r.push(["사업장 주소", esc(t(BIZ.address))]);
    k = [];
    if (t(BIZ.tel)) k.push(esc(t(BIZ.tel)));
    if (t(BIZ.email)) k.push('<a href="mailto:' + esc(t(BIZ.email)) + '">' + esc(t(BIZ.email)) + "</a>");
    if (k.length) r.push(["고객센터", k.join(" · ")]);
    if (t(BIZ.privacyOfficer)) {
      var pc = t(BIZ.privacyContact);
      r.push(["개인정보 보호책임자", esc(t(BIZ.privacyOfficer)) + (pc && pc !== t(BIZ.email) ? ' (<a href="mailto:' + esc(pc) + '">' + esc(pc) + "</a>)" : "")]);
    }
    if (t(BIZ.hosting)) r.push(["호스팅 제공자", esc(t(BIZ.hosting))]);
    if (t(BIZ.updated)) r.push(["정보 확인일", esc(t(BIZ.updated))]);
    return r;
  }

  function full() {
    if (!valid()) {
      return '<div class="bizbox"><p><b>현재 무료로 운영하고 있습니다.</b> NEXORA는 광고와 유료 결제를 받지 않습니다. 유료 서비스나 광고를 시작할 때 사업자 정보(상호·대표자·사업자등록번호·사업장 주소·연락처·통신판매업 신고번호·개인정보 보호책임자)를 이 자리에 표시합니다.</p>' +
        '<p class="meta">운영 문의 <a href="mailto:' + esc(BIZ.email) + '">' + esc(BIZ.email) + "</a></p></div>";
    }
    var list = rows().map(function (x) {
      return "<tr><th>" + x[0] + "</th><td>" + x[1] + "</td></tr>";
    }).join("");
    return '<div class="bizbox"><table class="cmp biz"><tbody>' + list + "</tbody></table></div>";
  }

  function line() {
    if (!valid()) {
      return '<span class="bizline">무료로 운영 중 · 사업자 정보는 유료·광고 개시 전 등록</span>';
    }
    var parts = [esc(t(BIZ.name))];
    if (t(BIZ.representative)) parts.push("대표 " + esc(t(BIZ.representative)));
    if (t(BIZ.bizNo)) parts.push("사업자등록번호 " + esc(t(BIZ.bizNo)));
    if (t(BIZ.mailOrderNo)) parts.push("통신판매업 " + esc(t(BIZ.mailOrderNo)));
    else if (BIZ.mailOrderExempt === true) parts.push("통신판매업 신고 면제");
    return '<span class="bizline">' + parts.join(" · ") + "</span>";
  }

  var API = { info: BIZ, valid: valid, rows: rows, full: full, line: line, esc: esc };
  window.NEXORA_BIZ = API;

  function mount() {
    var nodes = document.querySelectorAll("[data-biz]");
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].innerHTML = nodes[i].getAttribute("data-biz") === "full" ? full() : line();
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount);
  else mount();
})();
