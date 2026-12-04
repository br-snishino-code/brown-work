// 打刻した場所の緯度・経度を、住所の文字に直して保存します。
//
// 【呼び方】
//   POST /functions/v1/punch-address
//   見出し（ヘッダー）に x-api-key: （合言葉）を付けます
//
//   本体（JSON）で、どれかひとつを指定します
//     { "mode": "fill", "limit": 200 }   住所がまだ入っていない打刻を、まとめて変換します
//     { "mode": "one", "id": "<打刻のid>" }  その1件だけを変換します（打刻の直後に使います）
//     { "mode": "test", "lat": 35.0116, "lon": 135.7681 }
//                                        書き込まず、変換の結果だけを返します（お試し用）
//
// 【合言葉】
//   PUNCH_ADDRESS_KEY という名前で Supabase に登録しておきます。
//   合言葉が違うと何もしません。だれでも呼べると、外のサービスに
//   いくらでも問い合わせを出せてしまうためです。
//
// 【使っている外のサービス】
//   国土地理院の逆ジオコーディング（無料・商用利用可・出典の記載が必要）
//   出典の表示は、アプリの画面側で出しています。
//
// 【気をつけていること】
//   ・1回の呼び出しで問い合わせる数に上限を付けています（既定200件）
//   ・問い合わせの間に少し間を空けています（相手に負担をかけないため）
//   ・失敗しても打刻そのものには触りません。住所が空のまま残るだけです

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import {
  parseMuniTable, parseReverseGeocode, buildAddress, validCoord, geocodeUrl,
  jobsFromRows, groupJobs, updatesFromResults,
} from './logic.ts';

const MUNI_URL = 'https://maps.gsi.go.jp/js/muni.js';
// 問い合わせと問い合わせの間に空ける時間
const GAP_MS = 250;
// 1回の呼び出しで問い合わせる上限
const MAX_LOOKUPS = 400;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });

/** 合言葉くらべ。長さや中身で時間が変わらないようにします */
function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 市区町村の表。関数が起きている間は使い回します */
let muniCache: Record<string, string> | null = null;
let muniFetchedAt = 0;
async function loadMuni(): Promise<Record<string, string>> {
  // 1日おきに取り直します（市町村合併などで変わることがあるため）
  if (muniCache && Date.now() - muniFetchedAt < 86400000) return muniCache;
  const res = await fetch(MUNI_URL);
  if (!res.ok) throw new Error(`市区町村の表を取れませんでした（${res.status}）`);
  const table = parseMuniTable(await res.text());
  if (Object.keys(table).length === 0) throw new Error('市区町村の表が空でした');
  muniCache = table;
  muniFetchedAt = Date.now();
  return table;
}

/** 1か所ぶんの住所を取ります。取れなければ null */
async function lookup(
  muni: Record<string, string>, lat: number, lng: number
): Promise<string | null> {
  try {
    const res = await fetch(geocodeUrl(lat, lng));
    if (!res.ok) return null;
    return buildAddress(muni, parseReverseGeocode(await res.text()));
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST で呼んでください' }, 405);

  const secret = Deno.env.get('PUNCH_ADDRESS_KEY') || '';
  const given = req.headers.get('x-api-key') || '';
  if (!secret || !sameSecret(secret, given)) {
    return json({ error: '合言葉が違います' }, 401);
  }

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* 本体なしは fill 扱い */ }
  const mode = String(body.mode || 'fill');

  let muni: Record<string, string>;
  try {
    muni = await loadMuni();
  } catch (e) {
    return json({ error: String((e as Error).message) }, 502);
  }

  // ---- お試し。書き込みません ----
  if (mode === 'test') {
    const lat = Number(body.lat); const lon = Number(body.lon ?? body.lng);
    if (!validCoord(lat, lon)) return json({ error: '緯度・経度が正しくありません' }, 400);
    const address = await lookup(muni, lat, lon);
    return json({
      mode: 'test', lat, lon, address,
      muniCount: Object.keys(muni).length,
      note: address ? null : '住所を取れませんでした（海の上や国外の可能性があります）',
    });
  }

  const supa = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
  );

  // ---- 対象の打刻を集める ----
  const cols = 'id, clock_in_location, clock_out_location, clock_in_address, clock_out_address';
  let rows: unknown[] = [];

  if (mode === 'one') {
    const id = String(body.id || '');
    if (!id) return json({ error: 'id を指定してください' }, 400);
    const { data, error } = await supa.from('attendance_records').select(cols).eq('id', id);
    if (error) return json({ error: error.message }, 500);
    rows = data || [];
  } else {
    const limit = Math.min(Math.max(Number(body.limit) || 200, 1), 1000);
    // 住所がまだ入っていないものを、新しい順に
    const { data, error } = await supa
      .from('attendance_records')
      .select(cols)
      .or('and(clock_in_location.not.is.null,clock_in_address.is.null),'
        + 'and(clock_out_location.not.is.null,clock_out_address.is.null)')
      .order('date', { ascending: false })
      .limit(limit);
    if (error) return json({ error: error.message }, 500);
    rows = data || [];
  }

  const jobs = jobsFromRows(rows as never);
  if (jobs.length === 0) {
    return json({ mode, 対象: 0, 問い合わせ: 0, 住所を入れた打刻: 0, note: '対象がありませんでした' });
  }

  // ---- 同じ場所はまとめて問い合わせる ----
  const groups = groupJobs(jobs);
  const answers = new Map<string, string | null>();
  let asked = 0;
  let failed = 0;
  for (const [key, list] of groups) {
    if (asked >= MAX_LOOKUPS) break;
    if (asked > 0) await sleep(GAP_MS);
    const addr = await lookup(muni, list[0].lat, list[0].lng);
    answers.set(key, addr);
    if (!addr) failed++;
    asked++;
  }

  // ---- 書き込む ----
  const updates = updatesFromResults(jobs, (j) =>
    answers.get(`${j.lat.toFixed(4)},${j.lng.toFixed(4)}`) || null);

  let written = 0;
  const errors: string[] = [];
  for (const [id, patch] of updates) {
    const { error } = await supa.from('attendance_records').update(patch).eq('id', id);
    if (error) errors.push(`${id}: ${error.message}`);
    else written++;
  }

  return json({
    mode,
    対象: jobs.length,
    場所の種類: groups.size,
    問い合わせ: asked,
    取れなかった場所: failed,
    住所を入れた打刻: written,
    やり残し: groups.size > asked ? groups.size - asked : 0,
    errors: errors.slice(0, 5),
  });
});
