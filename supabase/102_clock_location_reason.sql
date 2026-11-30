-- 102_clock_location_reason.sql
--
-- 打刻のときに位置情報が取れなかったとき、理由を記録できるようにします（案B）。
--
-- 【なぜ要るか】
--   いまの作りでは、位置情報が取れなくても打刻はそのまま記録され、
--   「位置情報の取得に失敗」という警告が出るだけでした。
--   そのため、わざと位置情報を切って打刻しているのか、
--   建物の中で電波が届かないだけなのかが、管理者から見分けられません。
--
--   位置情報を完全に必須にすると、電波が届かない店舗で打刻できなくなり、
--   勤怠が残らない事故につながります。そこで、
--     ・位置情報が取れないときは「理由」を選ばないと打刻できない
--     ・選んだ理由は記録に残り、管理者にお知らせが飛ぶ
--   という形にします。打刻そのものは必ずできます。
--
-- 【このSQLでやること】
--   ① attendance_records に2列を足す
--        clock_in_location_reason  … 出勤の打刻で位置情報が取れなかった理由
--        clock_out_location_reason … 退勤の打刻で位置情報が取れなかった理由
--      どちらも null が既定です。いまあるデータの扱いは変わりません。
--
--   ② 本人があとから書き換えられないようにする（guard_attendance_self_update）
--      ・理由の2列
--          打刻のときに null → 値 を入れるのは本人。
--          一度入った理由を本人が書き換えることはできません。
--      ・位置情報そのものの2列（clock_in_location / clock_out_location）
--          これまでガードに入っていませんでした。
--          打刻のときに記録するのは本人ですが、
--          あとから別の場所に書き換えられては記録の意味がないため、
--          同じ扱い（一度入ったら本人では変えられない）にします。
--
--      ※ 本人が勤怠の記録を書き換えるのは、打刻（出勤・退勤）と
--         休憩の開始・終了の4か所だけです。どれも位置情報や理由を
--         あとから書き換えないため、この変更で打刻が止まることはありません。
--
-- 【安全性】
--   このSQLは何度実行しても同じ結果になります（add column if not exists）。
--   既存の列やデータには手を触れません。

-- ========== ① 列を足す ==========

alter table public.attendance_records
  add column if not exists clock_in_location_reason  text,
  add column if not exists clock_out_location_reason text;

comment on column public.attendance_records.clock_in_location_reason is
  '出勤の打刻で位置情報が取れなかった理由。indoor / denied / device / other:<自由記入> のいずれか。取れたときは null';
comment on column public.attendance_records.clock_out_location_reason is
  '退勤の打刻で位置情報が取れなかった理由。書き方は出勤側と同じ';

-- ========== ② 本人では書き換えられないようにする ==========

create or replace function public.guard_attendance_self_update()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $func$
declare
  today_jst date := (now() at time zone 'Asia/Tokyo')::date;
  old_row jsonb;
  new_row jsonb;
  col     text;

  -- 一度入ったら本人では変えられない（打ち間違いは勤怠修正申請から）
  set_once_cols text[] := array[
    'clock_in', 'clock_out', 'clock_in_actual', 'clock_out_actual'
  ];
  -- 本人では一切変えられない
  admin_only_cols text[] := array[
    'scheduled_start', 'scheduled_end', 'break_minutes_override',
    -- 遅刻早退控除の上書き（93番で追加）
    'clock_in_late_deduction', 'clock_out_late_deduction',
    -- 減給の記録（もともと管理者だけが書いています）
    'clock_in_pay_deduction', 'clock_out_pay_deduction',
    'clock_in_pay_deduction_note', 'clock_out_pay_deduction_note',
    -- 出勤・退勤に分かれる前の古い列。いまのアプリは読み書きしていませんが、
    -- 残っているので同じく管理者のみにします
    'pay_deduction', 'pay_deduction_note'
  ];
  -- 打刻時に null → 'pending' を入れるのは本人。それ以外の変更は管理者のみ
  approval_cols text[] := array[
    'clock_in_approval', 'clock_out_approval'
  ];
  -- 打刻時に null → 値 を入れるのは本人。入ったあとの書き換えは管理者のみ
  --   ・区分（93番で追加）
  --   ・位置情報と、取れなかった理由（102番で追加）
  status_cols text[] := array[
    'clock_in_status', 'clock_out_status',
    'clock_in_location', 'clock_out_location',
    'clock_in_location_reason', 'clock_out_location_reason'
  ];
begin
  if auth.uid() is null or public.caller_is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- 出勤していない日の記録をあとから作れないようにする。
    -- 日付をまたぐ勤務や時差を考えて、前後に少し余裕を持たせている。
    if new.date < today_jst - 2 or new.date > today_jst + 1 then
      raise exception '過去・未来の日付の勤怠はご自身では作成できません。勤怠修正申請をご利用ください'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- ここから UPDATE
  if new.employee_id is distinct from old.employee_id
     or new.date is distinct from old.date then
    raise exception '勤怠の対象者と日付は変更できません' using errcode = '42501';
  end if;

  old_row := to_jsonb(old);
  new_row := to_jsonb(new);

  foreach col in array set_once_cols loop
    if (old_row ? col)
       and (old_row -> col) is distinct from 'null'::jsonb
       and (new_row -> col) is distinct from (old_row -> col) then
      raise exception '記録済みの打刻時刻はご自身では変更できません。勤怠修正申請をご利用ください（%）', col
        using errcode = '42501';
    end if;
  end loop;

  foreach col in array admin_only_cols loop
    if (old_row ? col) and (new_row -> col) is distinct from (old_row -> col) then
      raise exception 'この項目は管理者のみ変更できます（%）', col
        using errcode = '42501';
    end if;
  end loop;

  foreach col in array approval_cols loop
    if (old_row ? col) and (new_row -> col) is distinct from (old_row -> col) then
      -- 打刻のときに「承認待ち」を立てるのだけは本人に許す
      if not ((old_row -> col) in ('null'::jsonb) and (new_row ->> col) = 'pending') then
        raise exception '承認の状態は管理者のみ変更できます（%）', col
          using errcode = '42501';
      end if;
    end if;
  end loop;

  foreach col in array status_cols loop
    if (old_row ? col)
       and (old_row -> col) is distinct from 'null'::jsonb
       and (new_row -> col) is distinct from (old_row -> col) then
      raise exception '記録済みの打刻の内容はご自身では変更できません。勤怠修正申請をご利用ください（%）', col
        using errcode = '42501';
    end if;
  end loop;

  return new;
end;
$func$;

-- ========== 結果の確認 ==========

select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'attendance_records'
      and column_name in ('clock_in_location_reason', 'clock_out_location_reason')
  ) as "足した列（2なら成功）",
  (select count(*) from pg_trigger
    where tgrelid = 'public.attendance_records'::regclass and not tgisinternal
  ) as "勤怠のトリガー数",
  (select count(*) from public.attendance_records
    where clock_in_location is null and clock_in is not null
  ) as "位置情報なしの出勤打刻（これまでの分）";
