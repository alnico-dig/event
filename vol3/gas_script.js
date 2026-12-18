// ============================================================
// #DIGspotlight vol.3 — Google Apps Script（登録・編集・Steam検索中継）
// ============================================================
// このファイルはローカルコピー。実体は「第3回用の新しいスプレッドシート」の
// Apps Script プロジェクトに貼り付けて使う。第1回・第2回のスプレッドシートには触らない。
// ※ スクリプトプロパティ TWITCH_CLIENT_SECRET も第2回と同じ値を設定すること（NowLive 用）
//
// 【セットアップ手順】
// 1. 新しい Google スプレッドシートを作成し、その ID を CONFIG.spreadsheetId に設定
// 2. このコードを Apps Script エディタに貼り付けて保存
// 3. setup_init() を1回実行（entries シートをヘッダー付きで作成）
// 4. デプロイ → 新しいデプロイ →「ウェブアプリ」
//      - 次のユーザーとして実行：自分
//      - アクセスできるユーザー：全員
// 5. 発行された /exec URL を config.js の GAS_URL に設定（全ページ共通）
//
// 【公開用スプレッドシート（一覧の高速表示用・任意だが強く推奨）】
// GAS の /exec 経由（?list=1）は Google 側の内部リダイレクトが稀に失敗し、体感の遅さ・
// 読み込み失敗の原因になる（doGet自体は正常終了するため実行数ログにも残らない）。
// index.html/schedule.html/credits.htmlは代わりにスプレッドシートの直CSVエクスポートを読む
// ことでこれを回避する（vol1と同じ方式）。手順：
// 1. 新しい空の Google スプレッドシートを作成
// 2. 共有設定を「リンクを知っている全員」「閲覧者」にする
// 3. URL 中の spreadsheet ID を CONFIG.publicSheetId と config.js の PUBLIC_SHEET_ID に設定
// 4. manualSyncPublicSheet() を1回手動実行（既存データを流し込む。以降は自動同期）
// 5. デプロイを新バージョンで再デプロイ
//
// 【定期実行トリガー（ウォームアップ＋Steam情報の埋め直し）】
// setup_triggers() を1回手動実行（periodic() が5分ごとに動く）。イベント終了後は
// remove_triggers() を実行して止める。失敗は同じスプレッドシートの「log」シートに残る。
//
// 【エンドポイント】
//   GET  ?q=<term>            → Steam ゲーム検索の中継     { items:[{id,name,tiny_image}] }
//   GET  ?token=<twitchToken> → 自分の応募一覧（edit.html）  { ok, login, entries:[...] }
//   GET  ?list=1              → 参加者一覧（フォールバック用。通常は公開スプレッドシートのCSVを使う） { entries:[...] }
//   GET  ?live=1              → 今 Twitch で配信中の参加者（schedule.html） { live:[{login,name,icon,title}] }
//   GET  ?app=<appId>         → ゲームの正式名・ヘッダー画像（register.html のプレビュー） { game, header }
//   POST {action:"register"}  → 応募の新規登録 / 上書き
//   POST {action:"update"}    → 応募内容の編集（edit.html）
//   POST {action:"delete"}    → 応募の削除（edit.html）
//   ※ POST は Content-Type: text/plain で送ること（CORS プリフライト回避）
// ============================================================

const CONFIG = {
  // 第3回用スプレッドシート（未作成：作成したらIDを入れる）
  spreadsheetId: '',
  // 公開用スプレッドシート（PUBLIC_COLSのみを同期・「リンクを知っている全員が閲覧可」で共有し
  // index.html/schedule.html/credits.htmlが直CSVエクスポートで読む。setup_public_sheet()参照
  publicSheetId: '',
  twitchClientId: 'kp13odpytkan0tqo6xmgj5509h4104',
  entriesSheet: 'entries',
  // イベント開催期間（JST・yyyyMMdd）。NowLive パネルを「配信タイトルに DIGspotlight を含む配信だけ」に
  // 絞るのはこの期間だけ。期間外は絞らず全 live を返す（本番前テスト用）。
  eventStart: '20270625',
  eventEnd: '20270627',
};

// entries シートの列（この順序で固定。index.html / edit.html が名前で参照する）
const HEADERS = [
  'Timestamp', 'TwitchId', 'TwitchLogin', 'Streamer', 'TwitchUrl', 'IconUrl',
  'AppId', 'Game', 'SteamUrl', 'HeaderImage', 'Developer',
  'Day1', 'Day2', 'Day3', 'DatesTBD', 'Comment', 'X'
];

// Day1/Day2/Day3 に入りうる時間帯。複数選択可なので保存時は "," 区切り。
// '未定' = その日は配信するが時間未定。空文字 = その日は配信しない。
// 表示ラベルはフロント側で「時間未定」等に出し分ける（格納値は '未定' のまま）。
// 並び順は「深夜」を先頭に＝当日0時台〜3時頃（未明）を各日の最初の枠として扱う
// （夜の続き扱いにすると開催最終日の深夜が開催終了時刻をまたいでしまうため、この並びで統一。cleanSlots はこの順で正規化する）
const SLOTS = ['深夜', '朝', '昼', '夜', '未定'];

// ============================================================
// セットアップ（初回のみ）
// ============================================================
function setup_init() {
  const ss = SpreadsheetApp.openById(CONFIG.spreadsheetId);
  let sheet = ss.getSheetByName(CONFIG.entriesSheet);
  if (!sheet) sheet = ss.insertSheet(CONFIG.entriesSheet);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  Logger.log('entries シート準備完了');
}

// ============================================================
// GET エンドポイント
// ============================================================
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.q !== undefined) return handleSearch(p.q);
  if (p.token) return handleMyEntries(p.token);
  if (p.list) return handlePublicList();
  if (p.live) return handleNowLive();
  if (p.app) return handleAppInfo(p.app);
  return respond({ error: 'no_params' });
}

// ---- 1ゲームの正式名・ヘッダー画像（register.html のプレビュー差し替え用） ----
// URL 由来の暫定名や推定画像URL（新しめのアプリだと 404）を、選択直後に正しい値へ置き換える。
function handleAppInfo(appId) {
  appId = String(appId || '').replace(/\D/g, '');
  if (!appId) return respond({ error: 'no_appid' });
  const d = fetchAppDetails(appId);
  return respond({ game: d.game, header: d.header });
}

// ---- 参加者一覧（index.html の #streams 用・公開情報のみ） ----
// 60秒キャッシュ。登録/編集/削除時に doPost 側でキャッシュを破棄するので反映は速い。
const PUBLIC_COLS = [
  'TwitchLogin', 'Streamer', 'TwitchUrl', 'IconUrl',
  'AppId', 'Game', 'SteamUrl', 'HeaderImage',
  'Day1', 'Day2', 'Day3', 'DatesTBD', 'Comment', 'X',
  'Developer' // credits.html 用（Steam の公開情報）。既存列の後ろに追加
]; // TwitchId / Timestamp は返さない

function handlePublicList() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('public_list');
  if (hit) return respond(JSON.parse(hit));

  const sheet = getEntriesSheet();
  const data = sheet.getDataRange().getValues();
  const header = data[0];
  const idx = {};
  PUBLIC_COLS.forEach(function (k) { idx[k] = header.indexOf(k); });
  const appCol = header.indexOf('AppId');

  const rows = [];
  for (let i = 1; i < data.length; i++) {
    if (!data[i][appCol]) continue;
    const o = {};
    PUBLIC_COLS.forEach(function (k) { o[k] = data[i][idx[k]]; });
    rows.push(o);
  }
  const out = { entries: rows };
  cache.put('public_list', JSON.stringify(out), 300); // 5分（登録/編集/削除時に removeAll で即時破棄されるので長めでOK）
  return respond(out);
}

// ---- 公開用スプレッドシートへの同期 ----
// entries シート（非公開・TwitchId/Timestampを含む）から PUBLIC_COLS だけを
// 別スプレッドシート（publicSheetId・リンクを知っている全員が閲覧可）にミラーする。
// index.html/schedule.html/credits.html はこちらを直CSVエクスポートで読むため GAS の
// doGet実行やscript.google.com側のリダイレクトを経由せず、vol1時代と同じ速さ・安定性になる。
// 応募/編集/削除のたびに呼び出す。publicSheetId未設定なら何もしない。
function syncPublicSheet_() {
  if (!CONFIG.publicSheetId) return;
  try {
    const data = getEntriesSheet().getDataRange().getValues();
    const header = data[0];
    const idx = {};
    PUBLIC_COLS.forEach(function (k) { idx[k] = header.indexOf(k); });
    const appCol = header.indexOf('AppId');

    const rows = [PUBLIC_COLS];
    for (let i = 1; i < data.length; i++) {
      if (!data[i][appCol]) continue;
      rows.push(PUBLIC_COLS.map(function (k) { return data[i][idx[k]]; }));
    }

    const pubSheet = SpreadsheetApp.openById(CONFIG.publicSheetId).getSheets()[0];
    pubSheet.clearContents();
    pubSheet.getRange(1, 1, rows.length, PUBLIC_COLS.length).setValues(rows);
  } catch (err) {
    // 公開シートへの同期失敗は応募/編集自体を失敗させない（次回の同期タイミングで追いつく）
    Logger.log('syncPublicSheet_ 失敗: ' + err);
  }
}

// 公開スプレッドシートを作った直後に1回だけ手動実行して既存データを流し込む
// （Apps Scriptエディタで関数を選んで実行）。以降はhandleUpsert/handleDeleteが自動で呼ぶ。
function manualSyncPublicSheet() {
  syncPublicSheet_();
  Logger.log('公開シート同期完了');
}

// 今 JST でイベント開催期間中か（yyyyMMdd の文字列比較。CONFIG.eventStart〜eventEnd）
function isDuringEvent_() {
  const ymd = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd');
  return ymd >= CONFIG.eventStart && ymd <= CONFIG.eventEnd;
}

// ---- 今 Twitch で配信中の参加者（schedule.html の NowLive パネル用） ----
// 参加者の TwitchLogin を helix/streams にまとめて問い合わせる（40人 = 1リクエスト）。
// 結果は 5 分キャッシュ。キャッシュ有効中は何人アクセスしても Twitch を呼び出さない。
// App Access Token は Script Properties の TWITCH_CLIENT_SECRET から取得（クライアント非公開）。
function handleNowLive() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('now_live');
  if (hit) return respond(JSON.parse(hit));

  const sheet = getEntriesSheet();
  const data = sheet.getDataRange().getValues();
  const header = data[0];
  const loginCol = header.indexOf('TwitchLogin');
  const streamerCol = header.indexOf('Streamer');
  const iconCol = header.indexOf('IconUrl');
  const appCol = header.indexOf('AppId');

  const logins = [];
  const infoByLogin = {};
  for (let i = 1; i < data.length; i++) {
    if (!data[i][appCol]) continue;
    const lg = String(data[i][loginCol] || '').toLowerCase().trim();
    if (!lg || infoByLogin[lg] !== undefined) continue;
    infoByLogin[lg] = {
      name: String(data[i][streamerCol] || '') || lg,
      icon: String(data[i][iconCol] || ''),
    };
    logins.push(lg);
  }

  let live = [];
  let failed = false;
  // UrlFetchApp の URL 長上限（約2KB）を超えないよう 40 人ずつに分けて問い合わせる
  // （1人最大 37 文字 × 40 ≒ 1.5KB。2026-12-19 に 92 人で上限を超え、NowLive が空になった）
  const CHUNK = 40;
  for (let c = 0; c < logins.length; c += CHUNK) {
    try {
      const token = getAppToken();
      const qs = logins.slice(c, c + CHUNK)
        .map(function (l) { return 'user_login=' + encodeURIComponent(l); })
        .join('&');
      const res = UrlFetchApp.fetch('https://api.twitch.tv/helix/streams?first=100&' + qs, {
        headers: { 'Client-Id': CONFIG.twitchClientId, 'Authorization': 'Bearer ' + token },
        muteHttpExceptions: true,
      });
      if (res.getResponseCode() === 200) {
        const arr = (JSON.parse(res.getContentText()).data) || [];
        // NowLive パネルは「配信終わりに参加者へ Raid する」用途。表示は配信者名＋配信タイトル。
        // Twitch カテゴリ（game_name）は本イベント対象（インディー・低レビュー作）だと
        // "Games + Demos" / "Just Chatting" になりがちで判断材料にならないので使わない。
        //
        // 開催期間中は「配信タイトルに DIGspotlight を含む＝イベント配信」だけに絞る
        // （index に「開催中は参加者へ Raid」と明記しているので、対象が明確な方が良い）。
        // 期間外は絞らず全員返す（本番前テストで #DIGspotlight タグを付けなくても確認できるように）。
        // 表記揺れ対策：大文字小文字は無視（i フラグ）、"DIG spotlight" の空白入りも許容。
        // 全角（＃ＤＩＧｓｐｏｔｌｉｇｈｔ・全角スペース）は NFKC で半角にしてから判定。
        const filterByTitle = isDuringEvent_();
        const found = arr
          .filter(function (s) { return s && s.type === 'live'; })
          .filter(function (s) {
            return !filterByTitle || /dig\s*spotlight/i.test(String(s.title || '').normalize('NFKC'));
          })
          .map(function (s) {
            const lg = String(s.user_login || '').toLowerCase();
            const info = infoByLogin[lg] || {};
            return {
              login: lg,
              name: info.name || s.user_name || lg,
              icon: info.icon || '',
              title: String(s.title || ''),
              // 📺 ボタン押下時だけ読むサムネ。サイズは表示と同じ 320x180 に確定させて返す
              thumb: String(s.thumbnail_url || '').replace('{width}x{height}', '320x180'),
            };
          });
        live = live.concat(found);
      } else {
        failed = true;
        // 失効したトークンを使い続けないよう破棄（次の問い合わせで取り直す）
        if (res.getResponseCode() === 401) cache.remove('twitch_app_token');
        appendLog_('nowlive', '', 'HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 120));
      }
    } catch (err) {
      // トークン取得失敗・API エラー等 → 取れた分だけ返す（1人も取れなければパネル側は「配信中なし」表示）
      failed = true;
      appendLog_('nowlive', '', 'exception ' + String(err).slice(0, 120));
    }
  }

  const out = { live: live };
  cache.put('now_live', JSON.stringify(out), failed ? 60 : 300); // 5分（失敗時は1分で再試行）
  return respond(out);
}

// Twitch App Access Token（client_credentials フロー）。~6時間キャッシュ。
function getAppToken() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('twitch_app_token');
  if (hit) return hit;

  const secret = PropertiesService.getScriptProperties().getProperty('TWITCH_CLIENT_SECRET');
  if (!secret) throw new Error('no_client_secret');

  const res = UrlFetchApp.fetch('https://id.twitch.tv/oauth2/token', {
    method: 'post',
    payload: {
      client_id: CONFIG.twitchClientId,
      client_secret: secret,
      grant_type: 'client_credentials',
    },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('token_http_' + res.getResponseCode());
  const j = JSON.parse(res.getContentText());
  if (!j.access_token) throw new Error('token_no_access_token');
  // expires_in は秒（通常 ~50日）。CacheService 上限の 6 時間で頭打ち。
  const ttl = Math.min(21600, Math.max(60, (j.expires_in || 3600) - 60));
  cache.put('twitch_app_token', j.access_token, ttl);
  return j.access_token;
}

// storesearch はサントラ・DLC・体験版・開発ツールも同じ type("app") で返してくる
// （type フィールドで判別できない）。ゲーム本体が埋もれるので名前で除外する。
const SEARCH_NOISE = /(soundtrack|サウンドトラック|\bOST\b|artbook|art book|アートブック|wallpaper|\bDLC\b|season pass|supporter|\bdonation\b| demo$|体験版|redkit|redmod|dedicated server|bonus content|upgrade (pack|dlc)|prologue soundtrack)/i;

// Steam の生の結果を「ゲーム本体が上に来る」よう並べ替え、ノイズを落として最大8件返す
function rankSearchItems(rawItems, term) {
  const q = term.trim().toLowerCase();
  return rawItems
    .filter(function (it) { return it && it.name && !SEARCH_NOISE.test(it.name); })
    .map(function (it) {
      const n = String(it.name).toLowerCase();
      let score = 0;
      if (n === q) score = 3;                 // 完全一致
      else if (n.indexOf(q) === 0) score = 2; // 前方一致
      else if (n.indexOf(q) >= 0) score = 1;  // 部分一致
      return { it: it, score: score };
    })
    .sort(function (a, b) {
      return b.score - a.score || String(a.it.name).length - String(b.it.name).length;
    })
    .slice(0, 8)
    .map(function (x) {
      return { id: x.it.id, name: x.it.name, tiny_image: x.it.tiny_image || '' };
    });
}

// ---- Steam ゲーム検索の中継 --------------------------------
// ブラウザからは store.steampowered.com が CORS を返さないため、
// サーバ側（GAS）で叩いて結果だけ返す。
// キャッシュは「結果が1件以上取れたときだけ」保存する。
// Steam の一時的な失敗（429 等）で空をキャッシュすると 5 分間ずっと
// 「該当なし」になってしまうため。
function handleSearch(term) {
  term = String(term || '').trim();
  if (term.length < 2) return respond({ items: [] });

  const cache = CacheService.getScriptCache();
  const key = 'ss_' + term.toLowerCase();
  const hit = cache.get(key);
  if (hit) return respond(JSON.parse(hit));

  const url = 'https://store.steampowered.com/api/storesearch/?term=' +
    encodeURIComponent(term) + '&cc=jp&l=japanese';

  let items = [];
  let answered = false; // Steam から 200 が返ったか（0件でも「該当なし」として確定）
  let lastErr = '';
  // 最大2回試行（Steam の瞬間的な失敗をリカバリ）
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) Utilities.sleep(600);
    try {
      const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) {
        lastErr = 'HTTP ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 80);
        continue;
      }
      const j = JSON.parse(res.getContentText());
      answered = true;
      const list = (j && j.items) || [];
      if (list.length === 0) break; // 200 かつ 0 件＝本当に該当なし。リトライ不要
      items = rankSearchItems(list, term);
      // ノイズ除外で 0 件になったら、素の結果（サントラ等含む）にフォールバック
      if (items.length === 0) {
        items = list.slice(0, 8).map(function (it) {
          return { id: it.id, name: it.name, tiny_image: it.tiny_image || '' };
        });
      }
      break;
    } catch (err) {
      // JSON パース失敗等 → 次の試行へ
      lastErr = 'exception ' + String(err).slice(0, 80);
    }
  }

  // store.steampowered.com が GAS の共有IPを 403 で弾いた等で応答自体が取れなかった場合は、
  // 別ホストの Steam Web API（IStoreQueryService/SearchSuggestions・キー不要）で検索する
  if (!answered) {
    const fb = searchSuggestions_(term);
    if (fb.items) {
      items = rankSearchItems(fb.items, term);
      if (items.length === 0) items = fb.items.slice(0, 8);
    } else {
      appendLog_('search', '', term.slice(0, 40) + ' / ' + lastErr + ' / SearchSuggestions: ' + fb.error);
    }
  }

  const out = { items: items };
  if (items.length > 0) {
    cache.put(key, JSON.stringify(out), 300); // 取れたものだけ 5 分キャッシュ
  }
  return respond(out);
}

// ---- 自分の応募一覧（edit.html 用） ------------------------
function handleMyEntries(token) {
  const user = verifyTwitch(token);
  if (user.error) return respond({ error: user.error });

  const sheet = getEntriesSheet();
  const data = sheet.getDataRange().getValues();
  const header = data[0];

  const entries = [];
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][header.indexOf('TwitchId')]) !== String(user.id)) continue;
    const o = {};
    header.forEach(function (h, idx) { o[h] = data[i][idx]; });
    entries.push(o);
  }
  return respond({ ok: true, login: user.login, entries: entries });
}

// ============================================================
// POST エンドポイント
// ============================================================
function doPost(e) {
  let body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return respond({ error: 'bad_json' });
  }

  switch (body.action) {
    case 'register': return handleUpsert(body, false);
    case 'update':   return handleUpsert(body, true);
    case 'delete':   return handleDelete(body);
    default:         return respond({ error: 'unknown_action' });
  }
}

// ---- 登録 / 編集（upsert） --------------------------------
// key = TwitchId + AppId。register も update も同じ処理でよい
// （update は「対象が存在しなければ 404 扱い」だけ差をつける）。
function handleUpsert(body, mustExist) {
  const user = verifyTwitch(body.token);
  if (user.error) return respond({ error: user.error });

  const appId = String(body.appId || '').replace(/\D/g, '');
  if (!appId) return respond({ error: 'no_appid' });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return respond({ error: 'busy' });
  try {
    const details = fetchAppDetails(appId);
    const sheet = getEntriesSheet();
    const data = sheet.getDataRange().getValues();
    const header = data[0];
    const idOf = function (name) { return header.indexOf(name); };

    // 既存行を探す
    let foundRow = -1;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][idOf('TwitchId')]) === String(user.id) &&
          String(data[i][idOf('AppId')]) === appId) {
        foundRow = i;
        break;
      }
    }
    if (mustExist && foundRow < 0) return respond({ error: 'not_found' });

    const sched = body.schedule || {};
    // 「配信日はまだ決まっていない」がチェックされている場合は Day1-3 を空にし DatesTBD を立てる
    const datesTBD = body.datesTBD === true || body.datesTBD === '1' || body.datesTBD === 1;
    const rowObj = {
      Timestamp: new Date(),
      TwitchId: user.id,
      TwitchLogin: user.login,
      Streamer: String(body.name || '').trim().slice(0, 60) || user.display,
      TwitchUrl: 'https://www.twitch.tv/' + user.login,
      IconUrl: user.icon,                       // ログインのたび最新アイコンで上書きされる
      AppId: appId,
      Game: details.game || String(body.gameName || '').trim() || ('App ' + appId),
      // クライアントの貼り付けURL（クエリ等）は使わず appId から正規化して生成
      SteamUrl: 'https://store.steampowered.com/app/' + appId + '/',
      HeaderImage: details.header || sanitizeUrl(body.headerImage) ||
                   ('https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/' + appId + '/header.jpg'),
      Developer: details.developer || '',
      Day1: datesTBD ? '' : cleanSlots(sched.day1),
      Day2: datesTBD ? '' : cleanSlots(sched.day2),
      Day3: datesTBD ? '' : cleanSlots(sched.day3),
      DatesTBD: datesTBD ? '1' : '',
      Comment: String(body.comment || '').trim().slice(0, 300),
      X: normalizeX(body.x),
    };

    const rowArr = header.map(function (h) {
      return rowObj[h] !== undefined ? rowObj[h] : '';
    });

    if (foundRow > 0) {
      sheet.getRange(foundRow + 1, 1, 1, rowArr.length).setValues([rowArr]);
    } else {
      sheet.appendRow(rowArr);
    }

    // 同じ人が他のゲームにも応募している場合、それらの行のアイコンURLも
    // 今回ログインで取れた最新値に揃える（1件だけ編集しても他の申請が
    // 古いアイコンのまま残るのを防ぐ）。公開シートへは下の syncPublicSheet_()
    // が entries シート全体を毎回丸ごとミラーするので、ここで直せば十分。
    const iconCol = idOf('IconUrl');
    for (let i = 1; i < data.length; i++) {
      if (i === foundRow) continue;
      if (String(data[i][idOf('TwitchId')]) !== String(user.id)) continue;
      if (String(data[i][iconCol]) === user.icon) continue;
      sheet.getRange(i + 1, iconCol + 1).setValue(user.icon);
    }

    CacheService.getScriptCache().removeAll(['public_list', 'now_live']); // 一覧・NowLive を即時反映
    syncPublicSheet_();
    return respond({
      ok: true,
      updated: foundRow > 0,
      game: rowObj.Game,
      steamUrl: rowObj.SteamUrl,
      headerImage: rowObj.HeaderImage,
      developer: rowObj.Developer,
    });
  } finally {
    lock.releaseLock();
  }
}

// ---- 削除 ------------------------------------------------
// appId 指定あり → その1件。appId 省略 → 自分の全応募。
function handleDelete(body) {
  const user = verifyTwitch(body.token);
  if (user.error) return respond({ error: user.error });
  const appId = String(body.appId || '').replace(/\D/g, '');

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return respond({ error: 'busy' });
  try {
    const sheet = getEntriesSheet();
    const data = sheet.getDataRange().getValues();
    const header = data[0];
    const idCol = header.indexOf('TwitchId');
    const appCol = header.indexOf('AppId');

    let deleted = 0;
    for (let i = data.length - 1; i >= 1; i--) {
      const mine = String(data[i][idCol]) === String(user.id);
      const appMatch = !appId || String(data[i][appCol]) === appId;
      if (mine && appMatch) {
        sheet.deleteRow(i + 1);
        deleted++;
        if (appId) break;
      }
    }
    if (deleted > 0) {
      CacheService.getScriptCache().removeAll(['public_list', 'now_live']);
      syncPublicSheet_();
    }
    return respond({ ok: true, deleted: deleted });
  } finally {
    lock.releaseLock();
  }
}

// ============================================================
// ヘルパー
// ============================================================
function getEntriesSheet() {
  const ss = SpreadsheetApp.openById(CONFIG.spreadsheetId);
  let sheet = ss.getSheetByName(CONFIG.entriesSheet);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG.entriesSheet);
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Twitch アクセストークンを検証し、本人情報を返す（クライアントの申告値は信用しない）
function verifyTwitch(token) {
  if (!token) return { error: 'no_token' };
  try {
    const res = UrlFetchApp.fetch('https://api.twitch.tv/helix/users', {
      headers: {
        'Authorization': 'Bearer ' + token,
        'Client-Id': CONFIG.twitchClientId,
      },
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    if (code === 401) return { error: 'token_expired' };
    if (code !== 200) return { error: 'twitch_api_error' };
    const u = (JSON.parse(res.getContentText()).data || [])[0];
    if (!u) return { error: 'no_user' };
    return {
      id: String(u.id),
      login: String(u.login || '').toLowerCase(),
      display: u.display_name || u.login,
      icon: u.profile_image_url || '',
    };
  } catch (err) {
    return { error: 'twitch_api_failed' };
  }
}

// Steam appdetails からゲーム名・開発者名・ヘッダー画像を取得（6時間キャッシュ）
function fetchAppDetails(appId) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('ad_' + appId);
  if (hit) {
    // 旧コードは失敗（空）もキャッシュしていたので、空のヒットは無視して取り直す
    const c = JSON.parse(hit);
    if (c.game) return c;
  }

  const out = { game: '', developer: '', header: '' };
  const url = 'https://store.steampowered.com/api/appdetails?appids=' +
    encodeURIComponent(appId) + '&l=japanese&cc=jp';

  // ここで取れないとGame名が "App <ID>" のまま保存されてしまうため、
  // handleSearch と同様にSteamの瞬間的な失敗を最大2回までリトライする
  let ok = false;
  let lastErr = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) Utilities.sleep(600);
    try {
      const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      const code = res.getResponseCode();
      if (code !== 200) {
        lastErr = 'HTTP ' + code + ' ' + res.getContentText().slice(0, 120);
        continue;
      }
      const node = JSON.parse(res.getContentText())[appId];
      if (node && node.success && node.data) {
        out.game = node.data.name || '';
        out.developer = (node.data.developers || []).join(', ');
        out.header = node.data.header_image || '';
        ok = true;
        break;
      }
      lastErr = 'HTTP 200 success=false ' + res.getContentText().slice(0, 120);
    } catch (err) {
      // 次の試行へ（両方失敗なら空のまま＝フロントの推定URL・入力値で代替）
      lastErr = 'exception ' + String(err).slice(0, 120);
    }
  }
  // store.steampowered.com は CDN（Akamai）が GAS の共有IPを 403 で弾くことがあるため、
  // 別ホストの Steam Web API（IStoreBrowseService/GetItems・キー不要）で取り直す
  if (!ok) {
    const fb = fetchStoreBrowseItem_(appId);
    if (fb.game) {
      out.game = fb.game;
      out.developer = fb.developer;
      out.header = fb.header;
      ok = true;
    } else {
      lastErr += ' / GetItems: ' + fb.error;
    }
  }
  // 成功時だけキャッシュする。失敗（空）をキャッシュすると、その間の再登録・編集・
  // 埋め直し（backfillAppDetails_）がすべて空のままになってしまうため。
  if (ok) {
    cache.put('ad_' + appId, JSON.stringify(out), 21600); // 6時間
  } else {
    appendLog_('appdetails', appId, lastErr);
  }
  return out;
}

// IStoreBrowseService/GetItems から appdetails と同じ3項目を取る（fetchAppDetails のフォールバック）
function fetchStoreBrowseItem_(appId) {
  const input = {
    ids: [{ appid: Number(appId) }],
    context: { language: 'japanese', country_code: 'JP' },
    data_request: { include_assets: true, include_basic_info: true },
  };
  const url = 'https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' +
    encodeURIComponent(JSON.stringify(input));
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const code = res.getResponseCode();
    if (code !== 200) return { error: 'HTTP ' + code + ' ' + res.getContentText().slice(0, 80) };
    const item = ((JSON.parse(res.getContentText()).response || {}).store_items || [])[0];
    if (!item || item.success !== 1 || !item.name) return { error: 'no_item' };
    const info = item.basic_info || {};
    const assets = item.assets || {};
    // asset_url_format 例: "steam/apps/4120310/${FILENAME}?t=..."、header 例: "<hash>/header_japanese.jpg"
    const header = (assets.asset_url_format && assets.header)
      ? 'https://shared.akamai.steamstatic.com/store_item_assets/' +
        assets.asset_url_format.replace('${FILENAME}', assets.header)
      : '';
    return {
      game: item.name,
      developer: (info.developers || []).map(function (d) { return d.name; }).join(', '),
      header: header,
    };
  } catch (err) {
    return { error: 'exception ' + String(err).slice(0, 80) };
  }
}

// IStoreQueryService/SearchSuggestions で検索し、storesearch と同じ形 {id, name, tiny_image} で返す
// （handleSearch のフォールバック）。失敗時は { error }。
function searchSuggestions_(term) {
  const input = {
    search_term: term,
    max_results: 20,
    context: { language: 'japanese', country_code: 'JP' },
    data_request: { include_assets: true },
  };
  const url = 'https://api.steampowered.com/IStoreQueryService/SearchSuggestions/v1/?input_json=' +
    encodeURIComponent(JSON.stringify(input));
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const code = res.getResponseCode();
    if (code !== 200) return { error: 'HTTP ' + code + ' ' + res.getContentText().slice(0, 80) };
    const list = (JSON.parse(res.getContentText()).response || {}).store_items || [];
    return {
      items: list
        .filter(function (it) { return it && it.success === 1 && it.name; })
        .map(function (it) {
          const a = it.assets || {};
          return {
            id: it.appid || it.id,
            name: it.name,
            tiny_image: (a.asset_url_format && a.small_capsule)
              ? 'https://shared.akamai.steamstatic.com/store_item_assets/' +
                a.asset_url_format.replace('${FILENAME}', a.small_capsule)
              : '',
          };
        }),
    };
  } catch (err) {
    return { error: 'exception ' + String(err).slice(0, 80) };
  }
}

// Apps Script エディタから手動実行して、GAS の環境から Steam 情報が取れるか確認する用
function test_fetchAppDetails() {
  Logger.log(JSON.stringify(fetchStoreBrowseItem_('4120310')));
  Logger.log(JSON.stringify(searchSuggestions_('70年代風')));
  CacheService.getScriptCache().remove('ad_4120310');
  Logger.log(JSON.stringify(fetchAppDetails('4120310')));
}

// ============================================================
// 定期実行（時間主導トリガー・5分ごと）
// ============================================================
// setup_triggers() を1回手動実行すると periodic() が5分ごとに動く。イベント終了後は
// remove_triggers() で止める。
//   ① ウォームアップ：handleNowLive() を叩き、GAS のコールドスタート（18〜35秒待ち）と
//      NowLive キャッシュ切れを防ぐ
//   ② 埋め直し（1時間に1回）：応募時に Steam appdetails が取れず Developer 等が空の行を
//      取り直す（GAS の送信元IPは他ユーザーと共有のため Steam に弾かれることがある）
function periodic() {
  try {
    handleNowLive();
  } catch (err) {
    appendLog_('warm', '', String(err).slice(0, 200));
  }

  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty('last_backfill') || 0);
  if (Date.now() - last < 55 * 60 * 1000) return;
  props.setProperty('last_backfill', String(Date.now()));
  backfillAppDetails_();
}

function setup_triggers() {
  remove_triggers();
  ScriptApp.newTrigger('periodic').timeBased().everyMinutes(5).create();
  Logger.log('periodic トリガーを設定しました（5分ごと）');
}

function remove_triggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'periodic') ScriptApp.deleteTrigger(t);
  });
}

// Developer が空の行（＝応募時に appdetails が取れなかった行）を取り直して
// Game / HeaderImage / Developer を上書きする。Steam 呼び出しはロックの外で行い、
// 書き込み時にロックを取ってシートを読み直す（その間の応募・削除で行がずれても大丈夫なように）。
function backfillAppDetails_() {
  const data = getEntriesSheet().getDataRange().getValues();
  const header = data[0];
  const appCol = header.indexOf('AppId');
  const devCol = header.indexOf('Developer');

  const targets = {};
  for (let i = 1; i < data.length; i++) {
    const appId = String(data[i][appCol] || '');
    if (appId && !data[i][devCol]) targets[appId] = null;
  }
  const appIds = Object.keys(targets);
  if (!appIds.length) return;

  let got = 0;
  appIds.forEach(function (appId) {
    const d = fetchAppDetails(appId);
    if (d.game) { targets[appId] = d; got++; }
  });
  if (!got) return;

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return; // 次回に回す
  try {
    const sheet = getEntriesSheet();
    const cur = sheet.getDataRange().getValues();
    const h = cur[0];
    const col = function (name) { return h.indexOf(name); };
    let changed = 0;
    for (let i = 1; i < cur.length; i++) {
      const d = targets[String(cur[i][col('AppId')] || '')];
      if (!d || cur[i][col('Developer')]) continue;
      sheet.getRange(i + 1, col('Game') + 1).setValue(d.game);
      if (d.header) sheet.getRange(i + 1, col('HeaderImage') + 1).setValue(d.header);
      sheet.getRange(i + 1, col('Developer') + 1).setValue(d.developer);
      changed++;
    }
    if (changed) {
      CacheService.getScriptCache().removeAll(['public_list', 'now_live']);
      syncPublicSheet_();
    }
  } finally {
    lock.releaseLock();
  }
}

// 失敗時のログを entries と同じスプレッドシートの「log」シートに1行追記する
// （非公開。公開用シートへは同期されない）。ログ書き込み自体の失敗は無視する。
function appendLog_(kind, appId, detail) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.spreadsheetId);
    let sheet = ss.getSheetByName('log');
    if (!sheet) {
      sheet = ss.insertSheet('log');
      sheet.appendRow(['Timestamp', 'Kind', 'AppId', 'Detail']);
      sheet.setFrozenRows(1);
    }
    sheet.appendRow([new Date(), kind, appId, detail]);
  } catch (err) {
    Logger.log('appendLog_ 失敗: ' + err);
  }
}

// 時間帯の複数選択を検証して "," 区切り文字列に正規化する。
// 受け取り: 配列（["夜","深夜"]）または "," 区切り文字列。
// SLOTS 外の値は捨て、重複を除き、SLOTS の並び順（深夜→朝→昼→夜→未定）に整える。
// 何も選ばれていなければ空文字（＝その日は配信しない）。
function cleanSlots(v) {
  var arr;
  if (Array.isArray(v)) arr = v;
  else arr = String(v || '').split(',');
  var picked = arr.map(function (s) { return String(s).trim(); });
  return SLOTS.filter(function (slot) { return picked.indexOf(slot) >= 0; }).join(',');
}

function sanitizeUrl(v) {
  v = String(v || '').trim();
  return /^https?:\/\//i.test(v) ? v : '';
}

// X（Twitter）の入力を URL に正規化。判別できなければ空。
function normalizeX(v) {
  v = String(v || '').trim();
  if (!v) return '';
  const m = v.match(/(?:x\.com|twitter\.com)\/(@?[A-Za-z0-9_]{1,15})/i);
  if (m) return 'https://x.com/' + m[1].replace('@', '');
  if (/^@?[A-Za-z0-9_]{1,15}$/.test(v)) return 'https://x.com/' + v.replace('@', '');
  return '';
}

function respond(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}
