// 打刻のときに位置情報が取れなかった理由の、選び方と保存の形。
//
// 【なぜ要るか】
//   位置情報を完全に必須にすると、電波の届かない店舗で打刻できなくなります。
//   そこで「取れないときは理由を選べば打刻できる」という形にしました（案B）。
//   理由は記録に残り、管理者にお知らせが飛びます。
//
// 【保存の形】
//   attendance_records の clock_in_location_reason / clock_out_location_reason に
//   文字で入れます。
//     'indoor'            … 建物の中で電波が届かない
//     'denied'            … 位置情報の許可をしていない
//     'device'            … 端末の調子・時間がかかる
//     'other:<自由記入>'  … その他（理由を書いてもらう）
//   位置情報が取れたときは null です。
//
//   選んだ項目を「言葉」ではなく「符号（indoor など）」で保存しています。
//   あとで画面の文言を直しても、過去の記録の意味が変わらないようにするためです。

export const LOCATION_REASON_CODES = ['indoor', 'denied', 'device', 'other'] as const;

export type LocationReasonCode = (typeof LOCATION_REASON_CODES)[number];

/** 「その他」の自由記入の上限。長文は一覧で読みにくいため区切ります */
export const LOCATION_REASON_MAX_TEXT = 100;

export type LocationReasonOption = {
  code: LocationReasonCode;
  /** 選ぶときのボタンの文字 */
  label: string;
  /** その下に小さく出す補足 */
  hint: string;
};

/** 打刻の画面に出す選択肢。並び順はこのまま使います */
export const LOCATION_REASON_OPTIONS: LocationReasonOption[] = [
  {
    code: 'indoor',
    label: '建物の中で電波が届かない',
    hint: '店内・ビルの中・地下など',
  },
  {
    code: 'denied',
    label: '位置情報を許可していない',
    hint: '端末の設定で切っている・許可を求められていない',
  },
  {
    code: 'device',
    label: '端末の調子が悪い・時間がかかる',
    hint: '何度か試したが取得できない',
  },
  {
    code: 'other',
    label: 'その他',
    hint: '理由を書いてください',
  },
];

const CODE_SET = new Set<string>(LOCATION_REASON_CODES);

const trim = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 改行とタブを1つの空白にまとめます（一覧の表示が崩れないように） */
const flatten = (v: string) => v.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();

/**
 * 選んだ項目と自由記入から、保存する文字を作ります。
 * 選べていない・「その他」なのに何も書いていないときは null を返します。
 */
export function encodeLocationReason(code: unknown, text: unknown = ''): string | null {
  const c = trim(code);
  if (!CODE_SET.has(c)) return null;
  if (c !== 'other') return c;
  const body = flatten(trim(text)).slice(0, LOCATION_REASON_MAX_TEXT);
  if (!body) return null;
  return `other:${body}`;
}

export type DecodedLocationReason = {
  code: LocationReasonCode;
  /** 「その他」のときの自由記入。それ以外は空 */
  text: string;
};

/**
 * 保存されている文字を、選んだ項目と自由記入に戻します。
 * 空や知らない形のときは null を返します（古い記録には理由が入っていません）。
 */
export function decodeLocationReason(value: unknown): DecodedLocationReason | null {
  const raw = trim(value);
  if (!raw) return null;
  if (raw.startsWith('other:')) {
    const text = flatten(raw.slice('other:'.length)).slice(0, LOCATION_REASON_MAX_TEXT);
    // 「その他」で中身が無いものは、理由なしと同じ扱いにします
    return text ? { code: 'other', text } : null;
  }
  if (CODE_SET.has(raw) && raw !== 'other') {
    return { code: raw as LocationReasonCode, text: '' };
  }
  return null;
}

/** 「その他」の自由記入が足りているか。打刻ボタンを押せるかの判定に使います */
export function isLocationReasonReady(code: unknown, text: unknown = ''): boolean {
  return encodeLocationReason(code, text) !== null;
}

/** 画面に出す言い方。「その他」は書いてもらった文をそのまま出します */
export function locationReasonLabel(value: unknown): string {
  const d = decodeLocationReason(value);
  if (!d) return '';
  if (d.code === 'other') return d.text;
  const found = LOCATION_REASON_OPTIONS.find((o) => o.code === d.code);
  return found ? found.label : '';
}

/** 一覧やしるしに出す短い言い方 */
export function locationReasonShort(value: unknown): string {
  const d = decodeLocationReason(value);
  if (!d) return '';
  if (d.code === 'indoor') return '電波が届かない';
  if (d.code === 'denied') return '許可していない';
  if (d.code === 'device') return '端末の不調';
  return d.text.length > 14 ? `${d.text.slice(0, 14)}…` : d.text;
}

/** 管理者へのお知らせに入れる一文 */
export function locationReasonNotice(who: string, what: '出勤' | '退勤', value: unknown): string {
  const label = locationReasonLabel(value);
  const name = trim(who) || '（氏名なし）';
  return label
    ? `${name}さんが${what}の打刻をしましたが、位置情報が取れませんでした。理由：${label}`
    : `${name}さんが${what}の打刻をしましたが、位置情報が取れませんでした（理由の記入なし）。`;
}
