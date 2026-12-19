/* ============================================================
   #DIGspotlight vol.2 — 開催期間の設定（index.html / schedule.html 共通）
   ------------------------------------------------------------
   EVENT_START / EVENT_END : 開催期間。必ず日本時間（+09:00）で書く。
                             この間だけ本部ミラー配信へのボタンを表示する（終了時刻ちょうどに非表示）
   ============================================================ */
window.DIG_CONFIG = {
  EVENT_START: '2026-12-18T00:00:00+09:00',
  EVENT_END: '2026-12-20T23:00:00+09:00'
};

// 開催期間中はページ全体に .event-live を付ける（stylesheet.css の .event-live-only で出し分け）。
// 開きっぱなしのページでも切り替わるよう30秒ごとに判定し直す。
// 表示確認：コンソールで syncEventLive(Date.parse('2026-12-20T23:00:00+09:00')) のように任意の日時を渡せる
window.syncEventLive = function (now) {
  var c = window.DIG_CONFIG;
  var live = now >= Date.parse(c.EVENT_START) && now < Date.parse(c.EVENT_END);
  document.documentElement.classList.toggle('event-live', live);
};
syncEventLive(Date.now());
setInterval(function () { syncEventLive(Date.now()); }, 30000);
