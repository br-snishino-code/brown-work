// 扶養親族等の数と課税区分を、ジョブカンの表からまとめて読み取ります。
//
// 【なぜ要るか】
//   所得税の自動計算には、扶養親族等の数が要ります。
//   未登録の方は所得税が0円のままになります（申告書を見ないと決まらないため、
//   推測しない作りにしています）。扶養がいない方も 0 で登録が必要なので、
//   在籍している全員が対象です。1人ずつ入れると手間が大きいため、
//   ジョブカンの「支給・控除等一覧表」から読み取れるようにします。
//
// 【どの表を使うか】
//   ジョブカンの出力項目をすべて付けた表に、次の2つの列があります。
//     ・税の扶養親族等の数   … 0、1、3 などの人数
//     ・課税区分（甲・乙）   … 「甲」または「乙」
//   給与明細の取り込みで使っているファイルと同じものが使えます。
//
// 【言葉の違いを吸収します】
//   ジョブカンは「甲」「乙」、Brown Work は「甲欄」「乙欄」で持っています。
//   読み取るときに Brown Work の言い方へ直します。
//
// 【扶養親族等の数は (年, 月) ごとに持ちます】
//   年の途中で変わるため、給与計算では「その月以前で一番新しい登録」を使います。
//   つまり1回入れれば、変更があるまで以降の月に引き継がれます。
//   取り込みでは「何年何月分から」を1つ選び、全員にその月を当てます。

const key = (v: unknown) =>
  String(v ?? '')
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .toLowerCase();

const norm = (v: unknown) => key(v).replace(/\s+/g, '');

const text = (v: unknown) => String(v ?? '').trim();

/** 探す列。先に書いた名前を優先します */
const COLUMN_NAMES = {
  code: ['スタッフコード', 'コード', '社員番号'],
  name: ['従業員名', '氏名', 'スタッフ名'],
  dependents: ['税の扶養親族等の数', '扶養親族等の数', '扶養人数', '扶養親族の数'],
  taxType: ['課税区分（甲・乙）', '課税区分(甲・乙)', '課税区分', '税額表区分'],
};

/** Brown Work が持っている課税区分の言い方 */
export const TAX_TABLE_TYPES = ['甲欄', '乙欄'] as const;
export type TaxTableType = (typeof TAX_TABLE_TYPES)[number];

/**
 * ジョブカンの「甲」「乙」を Brown Work の「甲欄」「乙欄」に直します。
 * 読み取れない言葉のときは null を返します（勝手に甲欄にしません）。
 */
export function toTaxTableType(v: unknown): TaxTableType | null {
  const s = norm(v);
  if (s === '') return null;
  if (s === '甲' || s === '甲欄' || s === 'kou') return '甲欄';
  if (s === '乙' || s === '乙欄' || s === 'otsu') return '乙欄';
  // 「丙欄」は日雇いの方に使うもので、月々の給与計算では扱いません
  if (s === '丙' || s === '丙欄') return null;
  return null;
}

/**
 * 扶養親族等の数を読みます。
 * 空欄は null（未記入）、0 は 0人として区別します。
 * 小数や負の数、常識はずれに大きい数は null にします。
 */
export function toDependents(v: unknown): number | null {
  const s = text(v).replace(/[，,]/g, '').replace(/人$/, '');
  if (s === '') return null;
  const half = key(s);
  if (!/^-?\d+$/.test(half)) return null;
  const n = Number(half);
  if (!Number.isInteger(n) || n < 0) return null;
  // 扶養親族等の数は税額表でも 7人までが並び、それ以上は別の出し方になります。
  // 現実には起こりにくい大きさなので、読み取り間違いとして弾きます
  if (n > 20) return null;
  return n;
}

export type DependentsPlan = {
  header: string[];
  codeIndex: number;
  nameIndex: number;
  dependentsIndex: number;
  taxTypeIndex: number;
  error: string;
};

const findCol = (header: string[], names: string[]) => {
  for (const want of names) {
    const i = header.findIndex((h) => norm(h) === norm(want));
    if (i >= 0) return i;
  }
  return -1;
};

/** 見出しの行から、どの列が何かを決めます */
export function planDependentsColumns(header: string[]): DependentsPlan {
  const h = (header || []).map((v) => String(v ?? ''));
  const plan: DependentsPlan = {
    header: h,
    codeIndex: findCol(h, COLUMN_NAMES.code),
    nameIndex: findCol(h, COLUMN_NAMES.name),
    dependentsIndex: findCol(h, COLUMN_NAMES.dependents),
    taxTypeIndex: findCol(h, COLUMN_NAMES.taxType),
    error: '',
  };
  if (plan.dependentsIndex < 0 && plan.taxTypeIndex < 0) {
    plan.error = '「税の扶養親族等の数」も「課税区分（甲・乙）」も見つかりません。'
      + 'ジョブカンの出力項目に両方を加えて出し直してください';
    return plan;
  }
  if (plan.codeIndex < 0 && plan.nameIndex < 0) {
    plan.error = '「スタッフコード」も「従業員名」も見つかりません';
  }
  return plan;
}

export type DependentsRow = {
  rowNumber: number;
  staffCode: string;
  staffName: string;
  /** 読めなかった・空欄なら null */
  dependents: number | null;
  /** 読めなかった・空欄なら null */
  taxTableType: TaxTableType | null;
  /** 読み取れなかった中身をそのまま残します（画面でお知らせするため） */
  rawDependents: string;
  rawTaxType: string;
  empty: boolean;
  error: string;
};

const cell = (row: unknown[], i: number) => (i < 0 ? '' : row?.[i]);

export function parseDependentsRow(row: unknown[], plan: DependentsPlan, rowNumber: number): DependentsRow {
  const staffCode = text(cell(row, plan.codeIndex));
  const staffName = text(cell(row, plan.nameIndex));
  const rawDependents = text(cell(row, plan.dependentsIndex));
  const rawTaxType = text(cell(row, plan.taxTypeIndex));
  const dependents = toDependents(rawDependents);
  const taxTableType = toTaxTableType(rawTaxType);

  const empty = staffCode === '' && staffName === '' && rawDependents === '' && rawTaxType === '';
  let error = '';
  if (!empty) {
    if (staffCode === '' && staffName === '') error = 'スタッフコードも氏名も空です';
    else if (rawDependents !== '' && dependents === null) error = `扶養親族等の数を読めません（${rawDependents}）`;
    else if (rawTaxType !== '' && taxTableType === null) error = `課税区分を読めません（${rawTaxType}）`;
    else if (rawDependents === '' && rawTaxType === '') error = '扶養親族等の数も課税区分も空です';
  }

  return {
    rowNumber, staffCode, staffName,
    dependents, taxTableType, rawDependents, rawTaxType,
    empty, error,
  };
}

export function parseDependentsTable(table: unknown[][]): {
  plan: DependentsPlan; rows: DependentsRow[]; error: string;
} {
  // 空の行も残したまま数えます。
  // そうしないと、お知らせに出す行番号が、ファイルを開いたときの行番号と合いません
  const t = table || [];
  const hasAny = t.some((r) => (r || []).some((c) => text(c) !== ''));
  if (!hasAny) {
    return {
      plan: planDependentsColumns([]), rows: [],
      error: '中身が空のファイルです',
    };
  }

  // 見出しの行を探します。はじめに案内の行が入っていることがあります
  let plan = planDependentsColumns([]);
  let headerAt = -1;
  for (let i = 0; i < Math.min(t.length, 12); i++) {
    const p = planDependentsColumns((t[i] || []).map((c) => String(c ?? '')));
    if (p.error === '') { plan = p; headerAt = i; break; }
    if (headerAt < 0) plan = p;          // 最初の候補のお知らせを残します
  }
  if (headerAt < 0) return { plan, rows: [], error: plan.error || '見出しの行が見つかりません' };

  const rows = t.slice(headerAt + 1)
    .map((r, i) => parseDependentsRow(r, plan, headerAt + i + 2))
    .filter((r) => !r.empty);

  if (rows.length === 0) return { plan, rows: [], error: '取り込める行がありません' };
  return { plan, rows, error: '' };
}

export type DependentsTargetStaff = {
  id: string;
  name?: string;
  staffNumber?: string;
  /** いま登録されている課税区分。変わるかどうかを出すために使います */
  taxTableType?: string;
};

export type MatchedDependents = DependentsRow & {
  employeeId: string | null;
  employeeName: string;
  matchedBy: 'code' | 'name' | null;
  /** いま登録されている課税区分 */
  currentTaxTableType: string;
  ok: boolean;
};

/** 0詰めの違いを無視して突き合わせるための鍵 */
const codeKeys = (v: string) => {
  const s = norm(v);
  if (s === '') return [] as string[];
  const out = [s];
  const trimmed = s.replace(/^0+/, '');
  if (trimmed !== '' && trimmed !== s) out.push(trimmed);
  return out;
};

export function matchDependents(rows: DependentsRow[], staff: DependentsTargetStaff[]): MatchedDependents[] {
  const byCode = new Map<string, DependentsTargetStaff[]>();
  const byName = new Map<string, DependentsTargetStaff[]>();
  (staff || []).forEach((e) => {
    codeKeys(String(e.staffNumber ?? '')).forEach((k) => byCode.set(k, [...(byCode.get(k) || []), e]));
    const n = norm(e.name);
    if (n !== '') byName.set(n, [...(byName.get(n) || []), e]);
  });

  return (rows || []).map((r) => {
    const base: MatchedDependents = {
      ...r, employeeId: null, employeeName: '', matchedBy: null,
      currentTaxTableType: '', ok: false,
    };
    if (r.error) return base;

    const hit = (list: DependentsTargetStaff[], by: 'code' | 'name') => ({
      ...base,
      employeeId: list[0].id,
      employeeName: list[0].name || '',
      currentTaxTableType: String(list[0].taxTableType || ''),
      matchedBy: by,
      ok: true,
    });

    for (const k of codeKeys(r.staffCode)) {
      const found = byCode.get(k) || [];
      if (found.length === 1) return hit(found, 'code');
      if (found.length > 1) return { ...base, error: '同じスタッフコードのスタッフが複数います' };
    }
    const found = byName.get(norm(r.staffName)) || [];
    if (found.length === 1) return hit(found, 'name');
    if (found.length > 1) return { ...base, error: '同じ氏名のスタッフが複数います' };
    return { ...base, error: 'Brown Workに同じスタッフが見つかりません' };
  });
}

/** 取り込めなかった方の名前（画面でお知らせするため） */
export function dependentsMissingStaff(matched: MatchedDependents[]): string[] {
  return (matched || [])
    .filter((m) => !m.ok)
    .map((m) => `${m.staffName || m.staffCode || `${m.rowNumber}行目`}（${m.error}）`);
}

export function dependentsSummary(matched: MatchedDependents[]) {
  const ok = (matched || []).filter((m) => m.ok);
  return {
    total: (matched || []).length,
    ok: ok.length,
    ng: (matched || []).length - ok.length,
    /** 扶養親族等の数が読み取れた方 */
    withDependents: ok.filter((m) => m.dependents !== null).length,
    /** 扶養がいる方（0人より多い方） */
    hasDependents: ok.filter((m) => (m.dependents ?? 0) > 0).length,
    /** 課税区分が乙欄の方 */
    otsu: ok.filter((m) => m.taxTableType === '乙欄').length,
    /** 課税区分が今と変わる方 */
    taxTypeChanges: ok.filter(
      (m) => m.taxTableType !== null
        && m.currentTaxTableType !== ''
        && m.taxTableType !== m.currentTaxTableType,
    ).length,
  };
}

export type DependentsApplyPlan = {
  /** employee_withholding_dependents に入れる行 */
  dependentRows: { employeeId: string; year: number; month: number; dependents: number; note: string }[];
  /** employees の課税区分を変える方 */
  taxTypeUpdates: { employeeId: string; taxTableType: TaxTableType }[];
};

/**
 * 何を書き込むかを決めます。
 *
 * ・扶養親族等の数は、読み取れた方だけを (年, 月) で入れます。
 * ・課税区分は、読み取れて、いまの登録と違う方だけを変えます。
 *   同じ方に無駄な書き込みをしません。
 */
export function planDependentsApply(
  matched: MatchedDependents[], year: number, month: number,
): DependentsApplyPlan {
  const dependentRows: DependentsApplyPlan['dependentRows'] = [];
  const taxTypeUpdates: DependentsApplyPlan['taxTypeUpdates'] = [];

  (matched || []).forEach((m) => {
    if (!m.ok || !m.employeeId) return;
    if (m.dependents !== null) {
      dependentRows.push({
        employeeId: m.employeeId,
        year: Number(year), month: Number(month),
        dependents: m.dependents,
        note: 'ジョブカンの一覧表から取り込み',
      });
    }
    if (m.taxTableType !== null && m.taxTableType !== m.currentTaxTableType) {
      taxTypeUpdates.push({ employeeId: m.employeeId, taxTableType: m.taxTableType });
    }
  });

  return { dependentRows, taxTypeUpdates };
}

/** 「2027年1月分から」のような言い方 */
export function dependentsMonthLabel(year: number, month: number): string {
  if (!Number.isFinite(year) || !Number.isFinite(month)) return '';
  return `${year}年${month}月分から`;
}
