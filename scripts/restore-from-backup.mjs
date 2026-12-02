#!/usr/bin/env node
// バックアップ（backup.gs が作った ZIP の中身）から、1つの表を戻します。
//
// 【考え方】
//   「戻す」であって「消す」ではありません。
//   バックアップにある行を1件ずつ上書き（upsert）するだけなので、
//   バックアップ以降に増えたデータは残ります。
//   そのため、まず試してみて、思ったとおりでなければもう一度やり直せます。
//
// 【使い方】
//   まず何件戻るかだけ見る（何も変えません）
//     node scripts/restore-from-backup.mjs --dir <展開したフォルダ> --table <表の名前> --key <service_roleキー> --dry-run
//
//   本当に戻す
//     node scripts/restore-from-backup.mjs --dir <展開したフォルダ> --table <表の名前> --key <service_roleキー>
//
// 【気をつけること】
//   service_role キーは、すべてのデータを読み書きできる強い鍵です。
//   画面に残ったり、履歴に残ったりしないようご注意ください。

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SUPABASE_URL = 'https://ommtelelmjnyazflfcoo.supabase.co';

// 一度に送る件数。多すぎると送信が重くなり、少なすぎると回数が増えます
const CHUNK = 200;

function parseArgs(argv) {
  const out = { dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--dir') out.dir = argv[++i];
    else if (a === '--table') out.table = argv[++i];
    else if (a === '--key') out.key = argv[++i];
    else if (a === '--url') out.url = argv[++i];
    else if (a === '--on-conflict') out.onConflict = argv[++i];
  }
  return out;
}

function die(message) {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

const args = parseArgs(process.argv);
if (!args.dir) die('--dir で、展開したフォルダを指定してください');
if (!args.table) die('--table で、戻したい表の名前を指定してください');
if (!args.key) die('--key で、service_role キーを指定してください');

const url = (args.url || SUPABASE_URL).replace(/\/+$/, '');
const file = join(args.dir, `${args.table}.json`);
if (!existsSync(file)) {
  die(`${file} がありません。\n`
    + '  ・フォルダの指定が正しいか\n'
    + '  ・表の名前が正しいか（_目録.json に一覧があります）\n'
    + '  を確かめてください。');
}

let rows;
try {
  rows = JSON.parse(readFileSync(file, 'utf8'));
} catch (e) {
  die(`${file} を読めませんでした: ${e.message}`);
}
if (!Array.isArray(rows)) die(`${file} の中身が配列ではありません`);

// 目録があれば、いつのバックアップかを出します
const manifestPath = join(args.dir, '_目録.json');
let takenAt = '（不明）';
if (existsSync(manifestPath)) {
  try {
    takenAt = JSON.parse(readFileSync(manifestPath, 'utf8'))['取得日時'] || takenAt;
  } catch (_) { /* 目録が読めなくても続けます */ }
}

console.log('');
console.log('  バックアップの日時 :', takenAt);
console.log('  戻す表             :', args.table);
console.log('  戻す件数           :', rows.length);
console.log('  送り先             :', url);
console.log('  やり方             :', args.dryRun ? '試すだけ（何も変えません）' : '★本当に戻します');
console.log('');

if (rows.length === 0) {
  console.log('  戻す行がありません。終わります。\n');
  process.exit(0);
}

// 1件目の中身を見せて、取り違えていないか確かめてもらいます
const sample = rows[0];
const keys = Object.keys(sample).slice(0, 6);
console.log('  1件目の中身（先頭6項目）:');
keys.forEach((k) => {
  let v = sample[k];
  if (typeof v === 'string' && v.length > 40) v = `${v.slice(0, 40)}…`;
  console.log(`    ${k} = ${JSON.stringify(v)}`);
});
console.log('');

if (args.dryRun) {
  console.log('  試しただけなので、何も変えていません。');
  console.log('  本当に戻すときは --dry-run を外して、もう一度実行してください。\n');
  process.exit(0);
}

const headers = {
  apikey: args.key,
  Authorization: `Bearer ${args.key}`,
  'Content-Type': 'application/json',
  // 同じ鍵の行があれば上書きします（無ければ足します）
  Prefer: 'resolution=merge-duplicates,return=minimal',
};

let done = 0;
let failed = 0;
for (let i = 0; i < rows.length; i += CHUNK) {
  const chunk = rows.slice(i, i + CHUNK);
  const target = args.onConflict
    ? `${url}/rest/v1/${args.table}?on_conflict=${encodeURIComponent(args.onConflict)}`
    : `${url}/rest/v1/${args.table}`;

  let res;
  try {
    res = await fetch(target, { method: 'POST', headers, body: JSON.stringify(chunk) });
  } catch (e) {
    die(`送信できませんでした: ${e.message}`);
  }

  if (!res.ok) {
    const text = await res.text();
    console.error(`\n  ✗ ${i + 1}〜${i + chunk.length}件目で止まりました（${res.status}）`);
    console.error(`    ${text.slice(0, 300)}`);
    console.error('');
    if (/foreign key/i.test(text)) {
      console.error('  参照先の表がまだ戻っていないようです。');
      console.error('  先に employees を戻してから、もう一度お試しください。');
    } else if (/does not exist/i.test(text)) {
      console.error('  その表がデータベースにありません。');
      console.error('  supabase/ の中のSQLを番号順に実行して、入れ物を先に作ってください。');
    } else if (res.status === 401 || res.status === 403) {
      console.error('  キーが違う可能性があります。service_role キーをお使いください。');
    } else if (/on_conflict/i.test(text) || /no unique/i.test(text)) {
      console.error('  どの項目で重なりを見分けるかが分かりません。');
      console.error('  --on-conflict で主キーの項目名を指定してください（例：--on-conflict employee_id,date）');
    }
    failed = chunk.length;
    break;
  }
  done += chunk.length;
  process.stdout.write(`\r  戻しています… ${done} / ${rows.length}`);
}

console.log('');
console.log('');
if (failed > 0) {
  console.log(`  ${done}件まで戻して、そこで止まりました。`);
  console.log('  上のメッセージを見て直したあと、もう一度同じコマンドを実行してください。');
  console.log('  （上書きなので、二重にはなりません）\n');
  process.exit(1);
}
console.log(`  ○ ${done}件を戻しました。`);
console.log('  Brown Work の画面を開いて、内容が戻っているか確かめてください。\n');
