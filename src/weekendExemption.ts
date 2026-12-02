// 土日祝の欠勤を「この日は数えない」と決めるための仕組み。
//
// 【なぜ要るか】
//   土日祝皆勤手当は、土日祝に休んだ日数で金額が減ります。
//   ところが御社では、当日欠勤したあと別の日に振り替えて出勤することがあり、
//   その場合に手当が減るのは実態に合いません。
//
//   当日欠勤のときに休暇申請を出す運用になっていないため、
//   システムからは「振り替えたのか、そのまま休んだのか」が分かりません。
//   そこで、管理者が1日ずつ「この日は数えない」と決められるようにします。
//
//   「場合による（管理者がその都度判断）」という御社の方針に合わせ、
//   理由を書いて残す形にしています。あとから見たときに、
//   なぜ手当が減らなかったのかが分かるようにするためです。

export type ExemptionLike = {
  employeeId?: unknown;
  employee_id?: unknown;
  date?: unknown;
  reason?: unknown;
  decidedBy?: unknown;
  decidedAt?: unknown;
};

/** 理由の決まった選び方。その他を選んだときだけ自由に書いてもらいます */
export const WEEKEND_EXEMPTION_REASONS = [
  { code: 'swap', label: '別の日に振り替えて出勤した' },
  { code: 'store', label: '店舗都合の休み' },
  { code: 'company', label: '会社の指示による休み' },
  { code: 'other', label: 'その他' },
] as const;

export type ExemptionReasonCode = (typeof WEEKEND_EXEMPTION_REASONS)[number]['code'];

/** 自由記入の上限。長文は一覧で読みにくいため区切ります */
export const EXEMPTION_MAX_TEXT = 120;

const str = (v: unknown) => String(v ?? '').trim();
const flatten = (v: string) => v.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
const CODES = new Set<string>(WEEKEND_EXEMPTION_REASONS.map((r) => r.code));

const idOf = (e: ExemptionLike) => str(e?.employeeId ?? e?.employee_id);

/**
 * 選んだ理由と自由記入から、保存する文字を作ります。
 * 選べていない・「その他」なのに書いていないときは null を返します。
 */
export function encodeExemptionReason(code: unknown, text: unknown = ''): string | null {
  const c = str(code);
  if (!CODES.has(c)) return null;
  if (c !== 'other') return c;
  const body = flatten(str(text)).slice(0, EXEMPTION_MAX_TEXT);
  return body ? `other:${body}` : null;
}

/** 保存した文字を、画面に出す言い方に戻します */
export function exemptionReasonLabel(value: unknown): string {
  const raw = str(value);
  if (!raw) return '';
  if (raw.startsWith('other:')) {
    const body = flatten(raw.slice('other:'.length)).slice(0, EXEMPTION_MAX_TEXT);
    return body || '';
  }
  const found = WEEKEND_EXEMPTION_REASONS.find((r) => r.code === raw);
  return found ? found.label : '';
}

/** 入力が足りているか（保存ボタンを押せるかの判定に使います） */
export function isExemptionReady(code: unknown, text: unknown = ''): boolean {
  return encodeExemptionReason(code, text) !== null;
}

/** その日が「数えない」と決められているかを返します（無ければ null） */
export function exemptionOn(
  exemptions: ExemptionLike[] | null | undefined,
  employeeId: unknown,
  dateKey: unknown,
): ExemptionLike | null {
  const id = str(employeeId);
  const key = str(dateKey);
  if (!id || !key) return null;
  return (exemptions || []).find((e) => idOf(e) === id && str(e?.date) === key) || null;
}

/**
 * スタッフごと・日付ごとに引けるようにまとめます。
 * 1か月分を何度も引くので、毎回配列を探さずに済むようにします。
 */
export function exemptionMap(
  exemptions: ExemptionLike[] | null | undefined,
): Map<string, ExemptionLike> {
  const map = new Map<string, ExemptionLike>();
  (exemptions || []).forEach((e) => {
    const id = idOf(e);
    const date = str(e?.date);
    if (id && date) map.set(`${id}|${date}`, e);
  });
  return map;
}

/** 一覧に出す短い言い方 */
export function exemptionShortLabel(value: unknown): string {
  const raw = str(value);
  if (raw === 'swap') return '振替出勤';
  if (raw === 'store') return '店舗都合';
  if (raw === 'company') return '会社指示';
  const label = exemptionReasonLabel(value);
  return label.length > 10 ? `${label.slice(0, 10)}…` : label;
}

/**
 * その日に「数えない」を設定できるかどうか。
 *
 * 設定できるのは、土日祝で、出勤の打刻がなく、休暇の申請もない日だけです。
 * 出勤した日や休暇の日は、もともと欠勤に数えないため設定しても意味がありません。
 */
export function canExempt({
  isWeekendOrHoliday,
  hasClockIn,
  hasApprovedLeave,
}: {
  isWeekendOrHoliday?: unknown;
  hasClockIn?: unknown;
  hasApprovedLeave?: unknown;
}): boolean {
  return Boolean(isWeekendOrHoliday) && !hasClockIn && !hasApprovedLeave;
}
