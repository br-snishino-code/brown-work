// 毎朝の「出勤打刻の漏れ」を見つける判定の中身。
//
// このファイルには、外とやりとりしない計算だけを置いています。
// そうすることで、Supabase に繋がなくても手元で試せます
// （テスト：/tmp/claude-0/staffimport/alert.test.ts）。
//
// 実際にデータベースを読んでメールを送るのは、同じフォルダの index.ts です。

/** 設定が無いときに使う始業時刻 */
export const DEFAULT_START_TIME = '09:00';

/** 設定が無いときに使う送信時刻 */
export const DEFAULT_ALERT_TIME = '10:00';

/** 設定が無いときに使う猶予（分） */
export const DEFAULT_GRACE_MINUTES = 15;

/** 1通のメールに名前を並べる上限。これを超えたら「ほか◯名」とまとめます */
export const MAX_NAMES_IN_MAIL = 30;

export type AlertSettings = {
  /** この仕組みを動かすかどうか */
  enabled: boolean;
  /** 毎朝いつ送るか（HH:MM） */
  time: string;
  /** 始業から何分すぎたら漏れとみなすか */
  graceMinutes: number;
  /** 送り先。管理者宛の通知先（admin_notify_email）とは別です */
  emails: string[];
};

const isHHMM = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/** 'HH:MM' を、0時からの分数にします。おかしな値は null */
export function toMinutes(hhmm: unknown): number | null {
  if (!isHHMM(hhmm)) return null;
  const [h, m] = (hhmm as string).split(':').map(Number);
  return h * 60 + m;
}

/** 分数を 'HH:MM' に戻します */
export function toHHMM(minutes: number): string {
  const m = Math.max(0, Math.min(24 * 60 - 1, Math.round(Number(minutes) || 0)));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/**
 * 設定（app_settings の attendance_alert）を読みます。
 * 壊れていても落ちないよう、足りないところは既定値で埋めます。
 */
export function parseAlertSettings(raw: unknown): AlertSettings {
  let obj: Record<string, unknown> = {};
  if (typeof raw === 'string' && raw.trim()) {
    try { obj = JSON.parse(raw) as Record<string, unknown>; } catch { obj = {}; }
  } else if (raw && typeof raw === 'object') {
    obj = raw as Record<string, unknown>;
  }
  const grace = Number(obj.graceMinutes);
  return {
    enabled: obj.enabled === true,
    time: isHHMM(obj.time) ? (obj.time as string) : DEFAULT_ALERT_TIME,
    // 0分から3時間まで。それ以外は既定の15分にします
    graceMinutes: Number.isFinite(grace) && grace >= 0 && grace <= 180
      ? Math.round(grace)
      : DEFAULT_GRACE_MINUTES,
    emails: splitEmails(obj.emails),
  };
}

/** カンマ・読点・空白・改行で区切られたメールアドレスを配列にします */
export function splitEmails(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((v) => String(v).trim()).filter((v) => v.includes('@'));
  if (typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  raw.split(/[,、;；\s]+/).forEach((v) => {
    const a = v.trim();
    if (!a.includes('@') || a.length < 5) return;
    const key = a.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(a);
  });
  return out;
}

/** 日本時間の「今日の日付」と「0時からの分数」を出します */
export function jstNow(nowMs: number): { dateKey: string; minutes: number } {
  const d = new Date(Number(nowMs) + 9 * 60 * 60 * 1000);
  return {
    dateKey: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

export type SchedulePatternRow = {
  employee_id: string;
  year: number;
  month: number;
  pattern_no: number;
  start_time: string;
};

/**
 * その人の始業時刻を決めます。
 *   ① その年月のパターンのうち、いちばん小さい番号
 *   ② 無ければ、それより前の年月でいちばん新しいもののうち、いちばん小さい番号
 *   ③ 無ければ、渡されたグループの始業時刻
 *   ④ それも無ければ 09:00
 *
 * ※ 早番・遅番のように複数登録している方は、いちばん小さい番号で判定されます。
 *   その日どちらで入るかは、打刻するまで分からないためです。
 */
export function resolveStartTime(
  rows: SchedulePatternRow[],
  year: number,
  month: number,
  groupStart?: unknown,
): string {
  const valid = (rows || []).filter((r) => isHHMM(r?.start_time));
  const key = (r: SchedulePatternRow) => r.year * 12 + r.month;
  const target = year * 12 + month;

  const sameMonth = valid.filter((r) => key(r) === target);
  let pick = sameMonth;
  if (pick.length === 0) {
    const past = valid.filter((r) => key(r) < target);
    if (past.length > 0) {
      const newest = Math.max(...past.map(key));
      pick = past.filter((r) => key(r) === newest);
    }
  }
  if (pick.length > 0) {
    const first = pick.slice().sort((a, b) => a.pattern_no - b.pattern_no)[0];
    return first.start_time;
  }
  return isHHMM(groupStart) ? (groupStart as string) : DEFAULT_START_TIME;
}

export type MissingCandidate = {
  employeeId: string;
  name: string;
  place: string;
  startTime: string;
};

export type MissingResult = {
  /** 知らせる方（始業から猶予をすぎた方） */
  due: MissingCandidate[];
  /** まだ始業前・猶予の中なので、今回は知らせない方 */
  notYet: MissingCandidate[];
};

/**
 * 打刻がまだの方を、「知らせる」と「まだ待つ」に分けます。
 *
 * @param candidates 確定シフトが出勤で、出勤打刻がない方
 * @param nowMinutes いまの時刻（日本時間・0時からの分数）
 * @param graceMinutes 始業から何分すぎたら知らせるか
 */
export function splitByStartTime(
  candidates: MissingCandidate[],
  nowMinutes: number,
  graceMinutes: number,
): MissingResult {
  const due: MissingCandidate[] = [];
  const notYet: MissingCandidate[] = [];
  const grace = Number.isFinite(graceMinutes) && graceMinutes >= 0 ? Math.round(graceMinutes) : DEFAULT_GRACE_MINUTES;
  (candidates || []).forEach((c) => {
    const start = toMinutes(c?.startTime) ?? toMinutes(DEFAULT_START_TIME)!;
    if (nowMinutes >= start + grace) due.push(c);
    else notYet.push(c);
  });
  const by = (a: MissingCandidate, b: MissingCandidate) =>
    (toMinutes(a.startTime) ?? 0) - (toMinutes(b.startTime) ?? 0) || a.name.localeCompare(b.name, 'ja');
  due.sort(by);
  notYet.sort(by);
  return { due, notYet };
}

/** 日付を「11月30日（月）」の形にします */
export function jstDateLabel(dateKey: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!m) return String(dateKey || '');
  const d = new Date(`${dateKey}T00:00:00Z`);
  const wd = ['日', '月', '火', '水', '木', '金', '土'][d.getUTCDay()];
  return `${Number(m[2])}月${Number(m[3])}日（${wd}）`;
}

/** メールの件名と本文を組み立てます */
export function buildAlertMail(
  dateKey: string,
  due: MissingCandidate[],
  graceMinutes: number,
  shiftImportedAt: unknown = null,
): { subject: string; text: string } {
  const label = jstDateLabel(dateKey);
  const subject = `【出勤打刻の漏れ】${label} ${due.length}名`;
  const shown = due.slice(0, MAX_NAMES_IN_MAIL);
  const lines = shown.map((c) => {
    const place = c.place ? `／${c.place}` : '';
    return `・${c.name}（始業 ${c.startTime}${place}）`;
  });
  if (due.length > shown.length) lines.push(`・ほか${due.length - shown.length}名`);

  const text = [
    `${label} の時点で、出勤打刻がまだの方が ${due.length}名 います。`,
    '',
    `始業時刻から${graceMinutes}分すぎても打刻がない方を挙げています。`,
    '',
    ...lines,
    '',
    '［確認のしかた］',
    'Brown Work を開き、「勤怠」→「勤怠一覧」で本日の日付をご覧ください。',
    '打刻が遅れているだけの場合もあるため、ご本人に確認をお願いします。',
    '',
    '［このシフトについて］',
    shiftImportNote(shiftImportedAt, Date.now()),
    '',
    '［始業時刻について］',
    '取り込んでいる確定シフトには時刻が入っていないため、',
    'スタッフごとに登録されている規定勤怠時間の始業時刻で判定しています。',
    '早番・遅番など複数のパターンを登録している方は、',
    'いちばん小さい番号のパターンの時刻で判定されます。',
    '',
    '---',
    'このメールは Brown Work から毎朝1回、自動で送信しています。',
    '送る時刻・猶予・送り先は、管理者画面の「スタッフ管理」→「管理者権限」にある「打刻漏れの朝のお知らせ」で変えられます。',
  ].join('\n');

  return { subject, text };
}

// ============================================================
// シフトをいつ取り込んだか
// ============================================================
//
// 【なぜ要るか】
//   確定シフトは、スプレッドシートで「確定シフトを送る」を押したときだけ
//   Brown Work に入ります。自動では送られません。
//   そのため、月の途中でシフトを変えても、送り直していなければ
//   古い内容のまま残ります。
//
//   「出勤なのに打刻がない日」を数えるときは、このシフトを見ているので、
//   古いままだと実態と食い違います。いつ取り込んだものかを添えて、
//   送り直すきっかけにしてもらいます。

export type ImportLogLike = {
  targetMonth?: unknown;
  target_month?: unknown;
  importedAt?: unknown;
  imported_at?: unknown;
};

const monthOf = (log: ImportLogLike) => String(log?.targetMonth ?? log?.target_month ?? '').trim();
const atOf = (log: ImportLogLike) => String(log?.importedAt ?? log?.imported_at ?? '').trim();

/** その月のシフトを最後に取り込んだ日時。まだなら null */
export function lastShiftImportAt(
  logs: ImportLogLike[] | null | undefined,
  targetMonth: unknown,
): string | null {
  const key = String(targetMonth ?? '').trim();
  if (!key) return null;
  let newest = '';
  (logs || []).forEach((log) => {
    if (monthOf(log) !== key) return;
    const at = atOf(log);
    if (at && at > newest) newest = at;
  });
  return newest || null;
}

/** 「11月10日 14:30」の形（日本時間） */
export function importedAtLabel(iso: unknown): string {
  const raw = String(iso ?? '').trim();
  if (!raw) return '';
  const t = Date.parse(raw);
  if (Number.isNaN(t)) return '';
  const d = new Date(t + 9 * 60 * 60 * 1000);
  const mm = d.getUTCMonth() + 1;
  const dd = d.getUTCDate();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${mm}月${dd}日 ${hh}:${mi}`;
}

/** 取り込みから何日たったか。分からなければ null */
export function daysSinceImport(iso: unknown, nowMs: number): number | null {
  const raw = String(iso ?? '').trim();
  if (!raw) return null;
  const t = Date.parse(raw);
  if (Number.isNaN(t)) return null;
  const diff = Number(nowMs) - t;
  if (!Number.isFinite(diff) || diff < 0) return 0;
  return Math.floor(diff / (24 * 60 * 60 * 1000));
}

/** 画面やメールに添える一文 */
export function shiftImportNote(iso: unknown, nowMs: number): string {
  const label = importedAtLabel(iso);
  if (!label) {
    return 'この月の確定シフトは、まだ取り込まれていません。'
      + 'スプレッドシートの「確定シフトを送る」からお送りください。';
  }
  const days = daysSinceImport(iso, nowMs);
  const ago = days != null && days >= 1 ? `（${days}日前）` : '';
  return `このシフトは${label}${ago}に取り込んだものです。`
    + 'そのあと変更があった場合は、スプレッドシートから送り直してください。';
}
