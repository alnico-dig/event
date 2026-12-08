/* ============================================================
   #DIGspotlight vol.3 — 全ページ共通の設定（ここだけ書き換えればOK）
   ------------------------------------------------------------
   ENTRY_OPEN      : 応募受付中なら true。
                     false の間は 応募/編集ボタンを無効化し、register/edit は「受付前」表示、
                     参加タイトル一覧・スケジュールは GAS / スプレッドシートを読みに行かない。
   GAS_URL         : 第3回用 GAS Web アプリの /exec URL（gas_script.js 冒頭の手順でデプロイ）
   PUBLIC_SHEET_ID : 第3回用の公開スプレッドシートID（gas_script.js の CONFIG.publicSheetId と同じ）
   ============================================================ */
window.DIG_CONFIG = {
  ENTRY_OPEN: false,
  GAS_URL: '',
  PUBLIC_SHEET_ID: ''
};

// 受付前はページ全体に .entry-closed を付ける（stylesheet.css でボタン無効化・案内の出し分け）
if (!window.DIG_CONFIG.ENTRY_OPEN) document.documentElement.classList.add('entry-closed');
