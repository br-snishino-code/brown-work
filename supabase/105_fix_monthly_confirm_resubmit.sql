-- 105_fix_monthly_confirm_resubmit.sql
--
-- 勤怠の確定申請ができない不具合を直します。
--
-- 【何が起きていたか】
--   次の2つの場面で「承認・却下は管理者のみ行えます」と出て、申請できませんでした。
--     ① 一時保存したあとに、確定申請を押したとき
--     ② 管理者に差し戻されたあと、直して再申請したとき
--
--   どちらも、本人が勤怠の状態を
--     一時保存（draft）→ 申請中（pending）
--     差し戻し（rejected）→ 申請中（pending）
--   に変えようとしています。これは本来できて当たり前の操作です。
--
-- 【なぜ止まっていたか】
--   51番で入れた見張り役（guard_monthly_confirm_decision）が、
--   「本人が状態を変えること」を一律に禁止していました。
--   本当に止めたかったのは「本人が自分の申請を承認・確定してしまうこと」なので、
--   止め方が広すぎたことになります。
--
--   ※ はじめて確定申請するときは、新しい行を作るだけなので止まりませんでした。
--     そのため、この不具合はいままで表に出ていませんでした。
--
-- 【どう直すか】
--   本人にできることを、はっきり決め直します。
--     ・入れてよい状態は「一時保存（draft）」と「申請中（pending）」だけ
--     ・そこから動かしてよいのは「一時保存」「申請中」「差し戻し」のときだけ
--     ・管理者の承認・却下の記録は、消す（空にする）ことはできても、
--       自分で書き込むことはできない
--
--   これで次のようになります。
--     一時保存 → 確定申請        … できる（直るところ）
--     差し戻し → 直して再申請    … できる（直るところ）
--     申請中 → 自分で承認済みに  … できない（これまでどおり止める）
--     申請中 → 自分で確定に      … できない（これまでどおり止める）
--     管理者が承認した後に出し直す … できない（これまでどおり止める）
--
-- 【安全性】
--   何度実行しても同じ結果になります。
--   見張り役の中身を入れ替えるだけで、データには手を触れません。

create or replace function public.guard_monthly_confirm_decision()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $func$
declare
  -- 本人が入れてよい状態
  staff_can_set text[] := array['draft', 'pending'];
  -- 本人が動かしてよい、いまの状態
  staff_can_move_from text[] := array['draft', 'pending', 'rejected'];
begin
  if auth.uid() is null or public.caller_is_admin() then
    return new;
  end if;

  if new.employee_id is distinct from old.employee_id
     or new.target_month is distinct from old.target_month then
    raise exception '申請者と対象月は変更できません' using errcode = '42501';
  end if;

  -- 状態を変えるときは、本人にできる範囲に収まっているかを見る
  if new.status is distinct from old.status then
    if not (old.status = any(staff_can_move_from)) then
      raise exception '管理者が確認したあとの勤怠は、ご自身では出し直せません。管理者にご連絡ください'
        using errcode = '42501';
    end if;
    if not (new.status = any(staff_can_set)) then
      raise exception '承認・確定は管理者のみ行えます' using errcode = '42501';
    end if;
  end if;

  -- 承認・却下の記録は、空にするのはよいが、自分で書き込むことはできない。
  -- （差し戻されたあと再申請すると、前回のコメントは消える）
  if new.admin_comment is distinct from old.admin_comment
     and new.admin_comment is not null then
    raise exception '管理者のコメントはご自身では書き込めません' using errcode = '42501';
  end if;
  if new.admin_decided_by is distinct from old.admin_decided_by
     and new.admin_decided_by is not null then
    raise exception '承認の記録はご自身では書き込めません' using errcode = '42501';
  end if;
  if new.admin_decided_at is distinct from old.admin_decided_at
     and new.admin_decided_at is not null then
    raise exception '承認の記録はご自身では書き込めません' using errcode = '42501';
  end if;
  if new.master_comment is distinct from old.master_comment
     and new.master_comment is not null then
    raise exception '管理者のコメントはご自身では書き込めません' using errcode = '42501';
  end if;
  if new.master_decided_by is distinct from old.master_decided_by
     and new.master_decided_by is not null then
    raise exception '最終承認の記録はご自身では書き込めません' using errcode = '42501';
  end if;
  if new.master_decided_at is distinct from old.master_decided_at
     and new.master_decided_at is not null then
    raise exception '最終承認の記録はご自身では書き込めません' using errcode = '42501';
  end if;

  return new;
end;
$func$;

-- 見張り役が貼られていなければ貼り直します（51番で貼っていれば何も起きません）
do $do$
begin
  if not exists (
    select 1 from pg_trigger
    where tgrelid = 'public.monthly_attendance_confirmations'::regclass
      and tgname = 'guard_monthly_confirm_decision'
      and not tgisinternal
  ) then
    create trigger guard_monthly_confirm_decision
      before update on public.monthly_attendance_confirmations
      for each row execute function public.guard_monthly_confirm_decision();
    raise notice '見張り役を貼り直しました';
  end if;
end
$do$;

-- ========== 結果の確認 ==========

select
  (select count(*) from pg_trigger
    where tgrelid = 'public.monthly_attendance_confirmations'::regclass
      and tgname = 'guard_monthly_confirm_decision' and not tgisinternal
  ) as "見張り役（1なら成功）",
  (select count(*) from public.monthly_attendance_confirmations
    where status = 'draft') as "一時保存のままの件数",
  (select count(*) from public.monthly_attendance_confirmations
    where status = 'rejected') as "差し戻しのままの件数",
  (select count(*) from public.monthly_attendance_confirmations
    where target_month = to_char((now() at time zone 'Asia/Tokyo')::date - interval '1 month', 'YYYY-MM')
  ) as "先月分の申請の件数";
