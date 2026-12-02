// 給与計算の画面で、勤怠から日数を数えるための計算。
//
// 【なぜ要るか】
//   「有休日数」「欠勤日数」は、これまで画面で手入力していました。
//   有給の申請も勤怠も確定シフトもシステムに入っているので、
//   数えられるところは数えて、入力の手間と数え間違いを減らします。
//
// 【ただし、そのまま信じてはいけません】
//   ・有休日数 … システムに残っている承認済みの申請だけを数えます。
//                紙や口頭で処理した有給は入っていません。
//   ・欠勤日数 … 「確定シフトが出勤なのに、勤怠も休暇申請もない日」です。
//                シフトが変更されたまま更新されていない、
//                直行直帰で打刻を忘れた、といった日も混ざります。
//                そのため欄には入れず、「候補」としてお知らせするだけにします。
//                欠勤日数は給与から直接引かれるため、
//                間違った自動計算が給与の誤りに直行しないようにしています。

export type LeaveLike = {
  employeeId?: unknown;
  type?: unknown;
  halfDay?: unknown;
  startDate?: unknown;
  endDate?: unknown;
  status?: unknown;
};

export type ShiftLike = {
  employeeId?: unknown;
  date?: unknown;
  kind?: unknown;
};

/** 有給として数える休暇の種類。振休・代休・特別休暇は有給ではありません */
export const PAID_LEAVE_TYPE = '有休';

const str = (v: unknown) => String(v ?? '').trim();

/** その日を覆う、承認済みの休暇申請を返します（無ければ null） */
export function approvedLeaveOnDay(
  leaveRequests: LeaveLike[] | null | undefined,
  employeeId: unknown,
  dateKey: string,
): LeaveLike | null {
  const id = str(employeeId);
  if (!id || !dateKey) return null;
  return (leaveRequests || []).find(
    (l) => str(l?.employeeId) === id
      && str(l?.status) === 'approved'
      && str(l?.startDate) <= dateKey
      && dateKey <= str(l?.endDate),
  ) || null;
}

/**
 * その月の有休の日数を数えます。半休は0.5日です。
 *
 * 1日ずつ見て、承認済みの「有休」が覆っていれば足します。
 * 月をまたぐ申請でも、その月に入っている日だけを数えます。
 *
 * @param monthKeys その月の日付（'YYYY-MM-DD' の並び）
 */
export function paidLeaveDaysInMonth(
  leaveRequests: LeaveLike[] | null | undefined,
  employeeId: unknown,
  monthKeys: string[] | null | undefined,
  hireDate: unknown = '',
  resignationDate: unknown = '',
): number {
  const hire = str(hireDate);
  const resign = str(resignationDate);
  let days = 0;
  (monthKeys || []).forEach((key) => {
    if (hire && key < hire) return;
    if (resign && key > resign) return;
    const leave = approvedLeaveOnDay(leaveRequests, employeeId, key);
    if (!leave || str(leave.type) !== PAID_LEAVE_TYPE) return;
    days += leave.halfDay === true ? 0.5 : 1;
  });
  // 0.5の足し算で誤差が出ないように丸めます
  return Math.round(days * 2) / 2;
}

export type AbsentCandidateInput = {
  /** 確定シフト（その方のぶんだけでも、全員分でもかまいません） */
  shifts?: ShiftLike[] | null;
  /** その方の勤怠。{ 'YYYY-MM-DD': { clockIn } } の形 */
  records?: Record<string, { clockIn?: unknown } | null | undefined> | null;
  leaveRequests?: LeaveLike[] | null;
  employeeId?: unknown;
  monthKeys?: string[] | null;
  hireDate?: unknown;
  resignationDate?: unknown;
  /** この日までを対象にします（ふつうは今日。未来の日を欠勤にしないため） */
  maxDateKey?: unknown;
};

/**
 * 欠勤かもしれない日を挙げます。
 *
 * 条件（すべてに当てはまる日）
 *   ・確定シフトが「出勤」
 *   ・出勤の打刻がない
 *   ・承認された休暇（有休・振休・代休・特別休暇）がない
 *   ・在籍している
 *   ・今日まで（未来の日は数えません）
 */
export function absentCandidateDays(input: AbsentCandidateInput): string[] {
  const {
    shifts, records, leaveRequests, employeeId, monthKeys,
    hireDate = '', resignationDate = '', maxDateKey = '',
  } = input || {};

  const id = str(employeeId);
  if (!id) return [];
  const hire = str(hireDate);
  const resign = str(resignationDate);
  const until = str(maxDateKey);
  const day = records || {};

  // その方の「出勤」のシフトだけを日付の集合にします
  const workDays = new Set<string>();
  (shifts || []).forEach((s) => {
    if (str(s?.employeeId) !== id) return;
    if (str(s?.kind) !== 'work') return;
    const d = str(s?.date);
    if (d) workDays.add(d);
  });
  if (workDays.size === 0) return [];

  return (monthKeys || []).filter((key) => {
    if (!workDays.has(key)) return false;
    if (until && key > until) return false;
    if (hire && key < hire) return false;
    if (resign && key > resign) return false;
    if (day[key]?.clockIn) return false;
    if (approvedLeaveOnDay(leaveRequests, employeeId, key)) return false;
    return true;
  });
}

/** 「12月3日・12月7日」のような言い方。多いときは先頭だけ出します */
export function dayListLabel(dateKeys: string[] | null | undefined, max = 6): string {
  const list = (dateKeys || []).filter(Boolean);
  if (list.length === 0) return '';
  const shown = list.slice(0, Math.max(1, max)).map((k) => {
    const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(k);
    return m ? `${Number(m[1])}月${Number(m[2])}日` : k;
  });
  const rest = list.length - shown.length;
  return rest > 0 ? `${shown.join('・')} ほか${rest}日` : shown.join('・');
}

/** 手入力の値と、数えた値が食い違っているか（画面の注意書きの出し分けに使います） */
export function differsFromCounted(typed: unknown, counted: number): boolean {
  const n = Number(typed);
  if (!Number.isFinite(n)) return false;
  return Math.abs(n - counted) > 0.001;
}
