// supabase/functions/attendance-alert/index.ts
//
// 毎朝1回、出勤打刻がまだの方をまとめて管理者にメールで知らせる。
// 判定の中身は同じフォルダの logic.ts にある（手元で試せるように分けている）。
//
// 【デプロイ方法】
//   supabase functions deploy attendance-alert --no-verify-jwt
//   ※ 定時実行から呼ぶため、ログインを必須にできない。
//     代わりに合言葉（x-api-key）で守っている。
//
// 【必要なシークレット】
//   supabase secrets set ATTENDANCE_ALERT_KEY=長いランダムな文字列
//   （SMTP_* は send-email と同じものを使う。すでに設定済みなら追加不要）
//
// 【定時実行の設定】
//   supabase/104_cron_attendance_alert.sql を実行する。15分ごとに呼ばれる。
//   実際に送るかどうかは、この中で設定時刻と見比べて決める。
//
// 【安全のための決まり】
//   ・同じ日に二重で送らない（attendance_alert_runs に記録を残す）
//   ・送る時刻より前なら何もしない
//   ・送る時刻から4時間をすぎていたら送らない（止まっていた分を夕方に送らないため）
//   ・対象が0名でも記録だけ残す（その日はもう動かない）
//   ・設定が「使わない」なら何もしない
//   ・メールが送れなくても、アプリ内のお知らせは残す

import nodemailer from 'npm:nodemailer@6.9.14';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  parseAlertSettings, jstNow, toMinutes, resolveStartTime,
  splitByStartTime, buildAlertMail, jstDateLabel, lastShiftImportAt,
  type MissingCandidate, type SchedulePatternRow,
} from './logic.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

/** 送る時刻からこれだけすぎたら、その日はもう送らない（分） */
const TOO_LATE_MINUTES = 4 * 60;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

// 合言葉の比較。長さの違いから中身を推測されないように、
// どちらもHMACにしてから比べる（publish-scheduled と同じ作り）。
async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const keyData = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey(
    'raw', keyData, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const [ha, hb] = await Promise.all([
    crypto.subtle.sign('HMAC', key, enc.encode(a)),
    crypto.subtle.sign('HMAC', key, enc.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string
  ));
}

// 給与規定グループごとの始業時刻を取り出す（画面側の parseGroupWorkHours と同じ）
function groupStartTimes(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  let obj: Record<string, unknown> = {};
  try {
    const v = JSON.parse(String(raw || 'null'));
    if (v && typeof v === 'object' && !Array.isArray(v)) obj = v as Record<string, unknown>;
  } catch { return out; }
  Object.entries(obj).forEach(([key, v]) => {
    const start = (v as { start?: unknown } | null)?.start;
    if (typeof start === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(start)) out[key] = start;
  });
  return out;
}

const groupKeyOf = (mainGroup: unknown, staffType: unknown) =>
  JSON.stringify([String(mainGroup || '').trim(), String(staffType || '').trim()]);

Deno.serve(async (req) => {
  // ---- 合言葉の確認 ----
  // 【順番が大事】expected が空のときにヘッダ無しで呼ばれると
  // '' と '' の比較になって通ってしまう。必ず先に空かどうかを見る。
  const expected = Deno.env.get('ATTENDANCE_ALERT_KEY') || '';
  if (!expected) {
    return json({ error: 'ATTENDANCE_ALERT_KEY が未設定です' }, 500);
  }
  const given = req.headers.get('x-api-key') || '';
  if (!(await constantTimeEqual(given, expected))) {
    return json({ error: '合言葉が違います' }, 401);
  }

  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  // 試し打ち用。{"dryRun": true} を送ると、送らずに結果だけ返す
  let dryRun = false;
  try {
    const body = await req.json();
    dryRun = body?.dryRun === true;
  } catch { /* 本文なしでも動く */ }

  // ---- 設定を読む ----
  const { data: settingRows, error: settingError } = await db
    .from('app_settings')
    .select('key, value')
    .in('key', ['attendance_alert', 'group_work_hours']);
  if (settingError) {
    return json({ error: `設定の取得に失敗しました: ${settingError.message}` }, 500);
  }
  const settings: Record<string, string> = {};
  (settingRows || []).forEach((r) => { settings[r.key] = r.value; });

  const conf = parseAlertSettings(settings.attendance_alert);
  if (!conf.enabled) {
    return json({ ok: true, message: '朝のお知らせは「使わない」設定です', sent: 0 });
  }

  // ---- 時刻を見る ----
  const now = jstNow(Date.now());
  const sendAt = toMinutes(conf.time);
  if (sendAt == null) {
    return json({ error: `送る時刻の設定が正しくありません（${conf.time}）` }, 500);
  }
  if (now.minutes < sendAt) {
    return json({ ok: true, message: `送る時刻（${conf.time}）より前です`, sent: 0 });
  }
  if (now.minutes > sendAt + TOO_LATE_MINUTES && !dryRun) {
    return json({ ok: true, message: `送る時刻から${TOO_LATE_MINUTES}分以上すぎたため見送ります`, sent: 0 });
  }

  // ---- 今日すでに送っていないか ----
  const { data: already } = await db
    .from('attendance_alert_runs')
    .select('date, target_count')
    .eq('date', now.dateKey)
    .maybeSingle();
  if (already && !dryRun) {
    return json({ ok: true, message: '今日はもう送っています', sent: 0, target_count: already.target_count });
  }

  // ---- 今日の確定シフト（出勤の方） ----
  const { data: shifts, error: shiftError } = await db
    .from('shift_assignments')
    .select('employee_id, place')
    .eq('date', now.dateKey)
    .eq('kind', 'work');
  if (shiftError) {
    return json({ error: `シフトの取得に失敗しました: ${shiftError.message}` }, 500);
  }
  if (!shifts || shifts.length === 0) {
    if (!dryRun) {
      await db.from('attendance_alert_runs')
        .upsert({ date: now.dateKey, target_count: 0, mail_count: 0, detail: { note: '出勤のシフトがありません' } });
    }
    return json({ ok: true, message: '今日の出勤シフトはありません', sent: 0 });
  }

  // ---- もう打刻している方を外す ----
  const { data: punched, error: punchError } = await db
    .from('attendance_records')
    .select('employee_id, clock_in')
    .eq('date', now.dateKey)
    .not('clock_in', 'is', null);
  if (punchError) {
    return json({ error: `打刻の取得に失敗しました: ${punchError.message}` }, 500);
  }
  const punchedIds = new Set((punched || []).map((r) => r.employee_id));
  const waiting = shifts.filter((s) => !punchedIds.has(s.employee_id));
  if (waiting.length === 0) {
    if (!dryRun) {
      await db.from('attendance_alert_runs')
        .upsert({ date: now.dateKey, target_count: 0, mail_count: 0, detail: { note: '全員が打刻済みです' } });
    }
    return json({ ok: true, message: '出勤予定の方は全員打刻しています', sent: 0 });
  }

  // ---- 退職した方を外し、氏名とグループを取る ----
  const ids = waiting.map((s) => s.employee_id);
  const { data: emps, error: empError } = await db
    .from('employees')
    .select('id, name, resignation_date, main_group, staff_type')
    .in('id', ids);
  if (empError) {
    return json({ error: `スタッフの取得に失敗しました: ${empError.message}` }, 500);
  }
  const empById = new Map((emps || []).filter((e) => !e.resignation_date).map((e) => [e.id, e]));

  // ---- それぞれの始業時刻を決める ----
  const [y, m] = now.dateKey.split('-').map(Number);
  const { data: patterns } = await db
    .from('employee_schedule_patterns')
    .select('employee_id, year, month, pattern_no, start_time')
    .in('employee_id', ids);
  const patternsByEmp = new Map<string, SchedulePatternRow[]>();
  (patterns || []).forEach((p) => {
    const list = patternsByEmp.get(p.employee_id) || [];
    list.push(p as SchedulePatternRow);
    patternsByEmp.set(p.employee_id, list);
  });
  const groupStarts = groupStartTimes(settings.group_work_hours);

  const candidates: MissingCandidate[] = [];
  waiting.forEach((s) => {
    const emp = empById.get(s.employee_id);
    if (!emp) return;   // 退職した方
    candidates.push({
      employeeId: s.employee_id,
      name: emp.name || '（氏名なし）',
      place: s.place || '',
      startTime: resolveStartTime(
        patternsByEmp.get(s.employee_id) || [],
        y, m,
        groupStarts[groupKeyOf(emp.main_group, emp.staff_type)],
      ),
    });
  });

  const { due, notYet } = splitByStartTime(candidates, now.minutes, conf.graceMinutes);

  if (dryRun) {
    return json({
      ok: true, dryRun: true, date: now.dateKey, nowMinutes: now.minutes,
      settings: { ...conf, emails: conf.emails.length },
      due, notYet,
    });
  }

  if (due.length === 0) {
    await db.from('attendance_alert_runs').upsert({
      date: now.dateKey, target_count: 0, mail_count: 0,
      detail: { note: 'まだ始業前・猶予の中の方だけでした', notYet: notYet.length },
    });
    return json({ ok: true, message: '知らせる方はいません', sent: 0, notYet: notYet.length });
  }

  // ---- メールを1通にまとめて送る ----
  // この月のシフトをいつ取り込んだか。古いシフトで数えていないか
  // 受け取った人が分かるよう、メールに添えます
  const { data: importLogs } = await db
    .from('shift_import_logs')
    .select('target_month, imported_at')
    .eq('target_month', now.dateKey.slice(0, 7));
  const shiftImportedAt = lastShiftImportAt(importLogs, now.dateKey.slice(0, 7));

  const { subject, text } = buildAlertMail(now.dateKey, due, conf.graceMinutes, shiftImportedAt);
  const host = Deno.env.get('SMTP_HOST');
  const port = Number(Deno.env.get('SMTP_PORT') || '465');
  const user = Deno.env.get('SMTP_USER');
  const pass = Deno.env.get('SMTP_PASS');
  const fromName = Deno.env.get('SMTP_FROM_NAME') || 'Brown Work';
  const mailer = host && user && pass
    ? nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass } })
    : null;

  let mailed = 0;
  let lastError = '';
  if (mailer && conf.emails.length > 0) {
    for (const to of conf.emails) {
      try {
        await mailer.sendMail({
          from: `"${fromName}" <${user}>`,
          to,
          subject,
          text,
          html: `<pre style="font-family:sans-serif;white-space:pre-wrap">${escapeHtml(text)}</pre>`,
        });
        mailed += 1;
      } catch (e) {
        lastError = String(e);
      }
    }
  }

  // ---- アプリ内のお知らせも残す（メールが届かなくても気づけるように）----
  await db.from('notifications').insert({
    to_employee_id: null,
    to_role: 'admin',
    subject,
    body: `${jstDateLabel(now.dateKey)}の時点で、出勤打刻がまだの方が${due.length}名います`
      + `（${due.slice(0, 10).map((c) => c.name).join('、')}`
      + `${due.length > 10 ? ` ほか${due.length - 10}名` : ''}）。`
      + '「勤怠」→「勤怠一覧」でご確認ください。',
    related_id: now.dateKey,
  }).then(() => {}, () => {});

  // ---- 記録を残す ----
  await db.from('attendance_alert_runs').upsert({
    date: now.dateKey,
    target_count: due.length,
    mail_count: mailed,
    detail: {
      due: due.map((c) => ({ name: c.name, place: c.place, start: c.startTime })),
      notYet: notYet.length,
      graceMinutes: conf.graceMinutes,
      mailError: lastError || undefined,
      mailNotConfigured: mailer ? undefined : true,
      noRecipients: conf.emails.length === 0 ? true : undefined,
    },
  });

  return json({
    ok: true, date: now.dateKey, sent: due.length, mailed,
    notYet: notYet.length,
    warning: !mailer ? 'SMTPが未設定のためメールは送っていません'
      : conf.emails.length === 0 ? '送り先が未設定のためメールは送っていません'
      : lastError ? `一部のメールが送れませんでした: ${lastError}` : undefined,
  });
});
