-- 107番：打刻した場所の住所を入れる列を足す
--
-- 【なにをするか】
--   打刻のときに記録している緯度・経度（数字）を住所の文字に直して、
--   別の列に入れておけるようにします。
--   変換そのものは Edge Function（punch-address）が行います。
--
-- 【だれが書き込むか】
--   ふだんは Edge Function だけです（service_role という管理者用の鍵で動きます）。
--   スタッフ本人は書き換えられません。住所は「その人がどこにいたか」の記録なので、
--   本人が書き換えられると記録の意味がなくなるためです。
--   管理者は直せます（変換が外れていたときのため）。
--
-- 【実行のしかた】
--   Supabase の SQL Editor にこのファイルの中身をすべて貼り付けて
--   「Run」を押してください。最後に確認の表が出ます。
--
-- 【安全性について】
--   ・既にある列は一切変えません。足すだけです。
--   ・既にある打刻の中身も変わりません（住所は空のまま入ります）。
--   ・途中で失敗しても、中途半端な状態では終わりません（全部やるか、全部やらないか）。

begin;

-- ========== 1. 住所を入れる列を足す ==========

alter table public.attendance_records
  add column if not exists clock_in_address  text,
  add column if not exists clock_out_address text;

comment on column public.attendance_records.clock_in_address is
  '出勤打刻の場所の住所。国土地理院の逆ジオコーディングで求めた町名まで。Edge Function(punch-address)のみが書き込む';
comment on column public.attendance_records.clock_out_address is
  '退勤打刻の場所の住所。同上';

-- 住所がまだ入っていない打刻を探すための索引。
-- 1日に数十件を拾うだけなので、位置情報がある行だけに絞っています。
create index if not exists idx_attendance_need_address
  on public.attendance_records (date)
  where (clock_in_location is not null and clock_in_address is null)
     or (clock_out_location is not null and clock_out_address is null);

-- ========== 2. 本人が書き換えられないようにする ==========
--
-- guard_attendance_self_update は「ここに挙げた列は本人では変えられない」
-- という作りです。挙げていない列は本人が書けてしまうため、
-- 住所の2列を admin_only_cols に加えます。
--
-- 102番の中身をそのまま引き継ぎ、admin_only_cols の2行だけを足しています。

create or replace function public.guard_attendance_self_update()
returns trigger
language plpgsql
security definer
set search_path = public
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
    'pay_deduction', 'pay_deduction_note',
    -- 打刻場所の住所（107番で追加）。
    -- ふだんは Edge Function（punch-address）が入れます。
    -- スタッフ本人は書き換えられません。管理者は直せます
    'clock_in_address', 'clock_out_address'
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

commit;

-- ========== 結果の確認 ==========

select
  (select count(*) from information_schema.columns
    where table_schema = 'public' and table_name = 'attendance_records'
      and column_name in ('clock_in_address', 'clock_out_address')
  ) as "足した列（2なら成功）",
  (select count(*) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'guard_attendance_self_update'
      and pg_get_functiondef(p.oid) like '%clock_in_address%'
  ) as "見張り役の更新（1なら成功）",
  (select count(*) from public.attendance_records
    where (clock_in_location is not null and clock_in_address is null)
       or (clock_out_location is not null and clock_out_address is null)
  ) as "これから住所を入れる打刻の件数";
