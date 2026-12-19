/* ============================================================
   #DIGspotlight vol.3 — 全ページ共通の設定（ここだけ書き換えればOK）
   ------------------------------------------------------------
   ENTRY_OPEN      : 応募受付中なら true。
                     false の間は 応募/編集ボタンを無効化し、register/edit は「受付前」表示、
                     参加タイトル一覧・スケジュールは GAS / スプレッドシートを読みに行かない。
   GAS_URL         : 第3回用 GAS Web アプリの /exec URL（gas_script.js 冒頭の手順でデプロイ）
   PUBLIC_SHEET_ID : 第3回用の公開スプレッドシートID（gas_script.js の CONFIG.publicSheetId と同じ）
   EVENT_START / EVENT_END : 開催期間。必ず日本時間（+09:00）で書く。
                     この間だけ本部ミラー配信へのボタンを表示する（終了時刻ちょうどに非表示）
   ============================================================ */
window.DIG_CONFIG = {
  ENTRY_OPEN: false,
  GAS_URL: '',
  PUBLIC_SHEET_ID: '',
  EVENT_START: '2027-06-25T00:00:00+09:00',
  EVENT_END: '2027-06-27T23:00:00+09:00'
};

// 受付前はページ全体に .entry-closed を付ける（stylesheet.css でボタン無効化・案内の出し分け）
if (!window.DIG_CONFIG.ENTRY_OPEN) document.documentElement.classList.add('entry-closed');

// 開催期間中はページ全体に .event-live を付ける（stylesheet.css の .event-live-only で出し分け）。
// 開きっぱなしのページでも切り替わるよう30秒ごとに判定し直す。
// 表示確認：コンソールで syncEventLive(Date.parse('2027-06-25T00:00:00+09:00')) のように任意の日時を渡せる
window.syncEventLive = function (now) {
  var c = window.DIG_CONFIG;
  var live = now >= Date.parse(c.EVENT_START) && now < Date.parse(c.EVENT_END);
  document.documentElement.classList.toggle('event-live', live);
};
syncEventLive(Date.now());
setInterval(function () { syncEventLive(Date.now()); }, 30000);
