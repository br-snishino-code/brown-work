/**
 * Brown Work のデータを毎晩 Google ドライブに保存するスクリプト。
 *
 * ■ なぜ要るか
 *   Supabase の無料プランには自動バックアップがありません。
 *   誤って消したり壊したりすると、戻す手立てがありません。
 *   勤怠と給与は法律で保存が義務づけられている記録（労働基準法109条：5年）なので、
 *   自前で毎晩コピーを取っておきます。
 *
 * ■ 何をするか
 *   1. Supabase から全部の表のデータを読み出す
 *   2. 表ごとに JSON にして、1つの ZIP にまとめる
 *   3. Google ドライブの決めたフォルダに保存する
 *   4. 30日より古いファイルをゴミ箱に移す
 *   5. 失敗したらメールで知らせる
 *
 * ■ 設置方法
 *   1. script.google.com を開く
 *   2. 「新しいプロジェクト」を押す
 *   3. 既定の Code.gs の中身をすべて消し、このファイルの内容を貼り付けて保存
 *   4. プロジェクト名を「Brown Work バックアップ」などにする
 *   5. 左の歯車（プロジェクトの設定）→「スクリプト プロパティ」で、下の3つを登録する
 *
 *        SUPABASE_SERVICE_KEY … Supabase の service_role キー
 *        BACKUP_FOLDER_ID     … 保存先フォルダのID
 *        NOTIFY_EMAIL         … 失敗を知らせるメールアドレス
 *
 *   6. 上の関数の選択欄で setupDaily を選び、「実行」を押す
 *      （初回は Google の確認画面が出ます。「詳細」→「安全ではないページに移動」で許可）
 *   7. 「今すぐ1回試す」ために runBackupNow を実行して、ドライブにファイルができるか確かめる
 *
 * ■ service_role キーの扱い
 *   このキーは、すべてのデータを読み書きできる強い鍵です。
 *   ・スクリプト プロパティに入れてください（コードに直接書かない）
 *   ・このスクリプトを他の人と共有しないでください
 *   ・漏れたと思ったら、Supabase の Settings → API からキーを作り直してください
 *
 * ■ 保存されるもの
 *   マイナンバーは暗号化された状態で入ります（鍵は Supabase 側にあり、
 *   このファイルだけでは読めません）。
 *   氏名・住所・給与額・口座番号は、そのまま読める状態で入ります。
 *   保存先フォルダの共有範囲にご注意ください。
 *
 * ■ 戻し方
 *   RESTORE.md を見てください。
 */

// ============================================================
// 設定
// ============================================================

var CONFIG = {
  // Supabase のプロジェクトURL
  SUPABASE_URL: 'https://ommtelelmjnyazflfcoo.supabase.co',

  // 何日分を残すか
  KEEP_DAYS: 30,

  // 1回の読み出しで取る件数。多いほど速いが、重い表では失敗しやすくなる
  PAGE_SIZE: 1000,

  // これより長くかかったら、メールで知らせる（分）。
  // Google Apps Script には実行時間の上限があり（多くは6分、
  // Workspace では30分のことがあります）、超えると途中で止まります。
  WARN_MINUTES: 4,

  // 取らない表。戻すときに要らないもの
  SKIP_TABLES: [
    'api_access_failures',   // ログイン失敗の記録。戻す必要がありません
    'employees_visible',     // employees の別の見え方（ビュー）。
                             // 取ると氏名・住所などが二重に入り、しかも戻せません
  ],
};

// ============================================================
// 毎日の実行をしかける
// ============================================================

/**
 * 毎晩3時に動くようにします。1回だけ実行してください。
 * もう一度実行しても、二重にはなりません（古いものを消してから作ります）。
 */
function setupDaily() {
  removeTriggers_();
  ScriptApp.newTrigger('runBackup')
    .timeBased()
    .atHour(3)
    .everyDays(1)
    .inTimezone('Asia/Tokyo')
    .create();
  var msg = '毎晩3時（日本時間）にバックアップを取るようにしました。';
  Logger.log(msg);
  return msg;
}

/** 自動実行をやめます */
function stopDaily() {
  removeTriggers_();
  var msg = '自動バックアップを止めました。';
  Logger.log(msg);
  return msg;
}

function removeTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runBackup') ScriptApp.deleteTrigger(t);
  });
}

/** いま1回だけ試すとき */
function runBackupNow() {
  return runBackup();
}

// ============================================================
// 本体
// ============================================================

function runBackup() {
  var started = new Date();
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('SUPABASE_SERVICE_KEY');
  var folderId = props.getProperty('BACKUP_FOLDER_ID');
  var notify = props.getProperty('NOTIFY_EMAIL');

  try {
    if (!key) throw new Error('スクリプト プロパティ SUPABASE_SERVICE_KEY が未設定です');
    if (!folderId) throw new Error('スクリプト プロパティ BACKUP_FOLDER_ID が未設定です');

    var folder = DriveApp.getFolderById(folderId);
    var tables = listTables_(key).filter(function (t) {
      return CONFIG.SKIP_TABLES.indexOf(t) < 0;
    });
    if (tables.length === 0) throw new Error('表が1つも見つかりませんでした。URLかキーが違う可能性があります');

    var blobs = [];
    var counts = {};
    var totalRows = 0;

    tables.forEach(function (table) {
      var rows = fetchAll_(key, table);
      counts[table] = rows.length;
      totalRows += rows.length;
      blobs.push(
        Utilities.newBlob(JSON.stringify(rows), 'application/json', table + '.json')
          .setContentTypeFromExtension()
      );
    });

    // 何が入っているかの目録。戻すときの手がかりになります
    var manifest = {
      取得日時: Utilities.formatDate(started, 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss'),
      プロジェクト: CONFIG.SUPABASE_URL,
      表の数: tables.length,
      行の合計: totalRows,
      表ごとの件数: counts,
      取らなかった表: CONFIG.SKIP_TABLES,
      注意: 'マイナンバーは暗号化された状態です。氏名・住所・給与額・口座番号はそのまま読めます。',
    };
    blobs.push(Utilities.newBlob(JSON.stringify(manifest, null, 2), 'application/json', '_目録.json'));

    var name = 'brown-work-backup-'
      + Utilities.formatDate(started, 'Asia/Tokyo', 'yyyy-MM-dd') + '.zip';
    var zip = Utilities.zip(blobs, name);

    // 同じ日のファイルがあれば置き換えます（手で試したときに二重にならないように）
    var same = folder.getFilesByName(name);
    while (same.hasNext()) same.next().setTrashed(true);

    var file = folder.createFile(zip);
    var sizeMb = Math.round((file.getSize() / 1024 / 1024) * 100) / 100;

    var removed = cleanOld_(folder);
    var minutes = Math.round(((new Date() - started) / 60000) * 10) / 10;

    props.setProperty('LAST_SUCCESS', Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss'));
    props.setProperty('LAST_RESULT', [
      '成功', name, totalRows + '行', sizeMb + 'MB', minutes + '分',
    ].join(' / '));

    var summary = [
      'バックアップを保存しました。',
      '',
      'ファイル：' + name,
      '大きさ：' + sizeMb + ' MB',
      '表の数：' + tables.length,
      '行の合計：' + totalRows,
      'かかった時間：' + minutes + '分',
      '消した古いファイル：' + removed + '件',
    ].join('\n');
    Logger.log(summary);

    // 時間がかかりすぎているときは知らせます。
    // 放っておくと、ある日とつぜん途中で止まるようになります。
    if (notify && minutes >= CONFIG.WARN_MINUTES) {
      MailApp.sendEmail(
        notify,
        '【Brown Work】バックアップに時間がかかっています（' + minutes + '分）',
        summary + '\n\n'
        + 'Google Apps Script には実行時間の上限があります（多くは6分）。\n'
        + 'このままデータが増えると、途中で止まるようになります。\n'
        + '表を分けて取るなどの手当てをご検討ください。'
      );
    }
    return summary;

  } catch (e) {
    var failMsg = [
      'Brown Work のバックアップに失敗しました。',
      '',
      '日時：' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm:ss'),
      'エラー：' + (e && e.message ? e.message : e),
      '',
      '前回うまくいったのは：' + (props.getProperty('LAST_SUCCESS') || '記録なし'),
      '',
      '確かめること：',
      '・スクリプト プロパティの3つが正しいか',
      '・Supabase のキーを作り直していないか',
      '・保存先フォルダを消していないか',
    ].join('\n');
    Logger.log(failMsg);
    props.setProperty('LAST_RESULT', '失敗 / ' + (e && e.message ? e.message : e));
    if (notify) {
      MailApp.sendEmail(notify, '【Brown Work】バックアップに失敗しました', failMsg);
    }
    throw e;
  }
}

// ============================================================
// Supabase から読み出す
// ============================================================

/** 表の名前を一覧で取ります（表が増えても自動でついてきます） */
function listTables_(key) {
  var res = UrlFetchApp.fetch(CONFIG.SUPABASE_URL + '/rest/v1/', {
    headers: { apikey: key, Authorization: 'Bearer ' + key },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) {
    throw new Error('表の一覧を取れませんでした（' + res.getResponseCode() + '）: '
      + res.getContentText().slice(0, 200));
  }
  var spec = JSON.parse(res.getContentText());
  // PostgREST の版によって入れ物の名前が違うため、両方を見ます
  var defs = spec.definitions
    || (spec.components && spec.components.schemas)
    || {};
  return Object.keys(defs).filter(function (name) {
    // PostgREST が内部で使う名前を外します
    return name.indexOf('(') < 0 && name.charAt(0) !== '_';
  }).sort();
}

/** 1つの表を、全件取ります（1000件ずつ区切って読みます） */
function fetchAll_(key, table) {
  var rows = [];
  var offset = 0;
  for (var guard = 0; guard < 1000; guard++) {   // 念のための歯止め
    var url = CONFIG.SUPABASE_URL + '/rest/v1/' + encodeURIComponent(table)
      + '?select=*&limit=' + CONFIG.PAGE_SIZE + '&offset=' + offset;
    var res = UrlFetchApp.fetch(url, {
      headers: { apikey: key, Authorization: 'Bearer ' + key },
      muteHttpExceptions: true,
    });
    var code = res.getResponseCode();
    if (code !== 200 && code !== 206) {
      // ビューなど、読めないものは空として飛ばします
      if (code === 404) return [];
      throw new Error(table + ' を読めませんでした（' + code + '）: '
        + res.getContentText().slice(0, 200));
    }
    var chunk = JSON.parse(res.getContentText());
    if (!chunk || chunk.length === 0) break;
    rows = rows.concat(chunk);
    if (chunk.length < CONFIG.PAGE_SIZE) break;
    offset += CONFIG.PAGE_SIZE;
  }
  return rows;
}

// ============================================================
// 古いものを消す
// ============================================================

function cleanOld_(folder) {
  var cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - CONFIG.KEEP_DAYS);
  var files = folder.getFiles();
  var removed = 0;
  while (files.hasNext()) {
    var f = files.next();
    if (f.getName().indexOf('brown-work-backup-') !== 0) continue;  // 他のファイルは触りません
    if (f.getDateCreated() < cutoff) {
      f.setTrashed(true);
      removed++;
    }
  }
  return removed;
}

// ============================================================
// 困ったときに使うもの
// ============================================================

/** いまの設定と、前回の結果を見ます */
function showStatus() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('SUPABASE_SERVICE_KEY');
  var folderId = props.getProperty('BACKUP_FOLDER_ID');
  var triggers = ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'runBackup';
  });

  var folderName = '（未設定）';
  var fileCount = 0;
  if (folderId) {
    try {
      var folder = DriveApp.getFolderById(folderId);
      folderName = folder.getName();
      var it = folder.getFiles();
      while (it.hasNext()) { if (it.next().getName().indexOf('brown-work-backup-') === 0) fileCount++; }
    } catch (e) {
      folderName = '★フォルダを開けません：' + e.message;
    }
  }

  var lines = [
    'キー：' + (key ? '設定済み（' + key.slice(0, 6) + '…）' : '★未設定'),
    '保存先：' + folderName,
    'いまあるバックアップ：' + fileCount + '件',
    '自動実行：' + (triggers.length > 0 ? '毎晩3時' : '★止まっています'),
    '前回の成功：' + (props.getProperty('LAST_SUCCESS') || '記録なし'),
    '前回の結果：' + (props.getProperty('LAST_RESULT') || '記録なし'),
  ];
  var text = lines.join('\n');
  Logger.log(text);
  return text;
}

/** 表の一覧と件数だけを見ます（保存はしません。時間の見積もりに使えます） */
function dryRun() {
  var started = new Date();
  var key = PropertiesService.getScriptProperties().getProperty('SUPABASE_SERVICE_KEY');
  if (!key) throw new Error('SUPABASE_SERVICE_KEY が未設定です');
  var tables = listTables_(key).filter(function (t) {
    return CONFIG.SKIP_TABLES.indexOf(t) < 0;
  });
  var lines = [];
  var total = 0;
  tables.forEach(function (t) {
    var n = fetchAll_(key, t).length;
    total += n;
    lines.push(t + '：' + n + '件');
  });
  var minutes = Math.round(((new Date() - started) / 60000) * 10) / 10;
  var text = lines.join('\n') + '\n\n合計 ' + total + '件 / ' + tables.length + '表 / '
    + minutes + '分';
  Logger.log(text);
  return text;
}
