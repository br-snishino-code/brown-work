-- 109番：ログインしていない人から、データベースの関数を呼べないようにする
--
-- 【なにをするか】
--   2つです。
--   ① 過去の記録（legacy_*）の決まりを「誰でも」から「ログイン済みの人」に変える
--   ② 判定用の関数を、ログイン済みの人と Edge Function だけが呼べるようにする
--
-- 【なぜ①を先にするか】
--   ②だけをやると、ログインしていない人が過去の記録の表を読もうとしたときに、
--   「0件」ではなく「エラー」が返るようになります。
--   ①で先に「ログイン済みの人だけ」にしておけば、関数を呼ぶ前に弾かれるため、
--   これまでどおり静かに0件になります。
--
-- 【安全性について】
--   ・トリガーの関数は、権限と関係なく動きます（手元のPostgreSQLで確認済み）。
--     そのため権限を外しても、打刻や申請の見張り役は今までどおり働きます。
--   ・ログイン済みの人と Edge Function（service_role）には、あらためて許可を出します。
--   ・全部やるか、全部やらないかのどちらかです（途中で止まりません）。
--
-- 【実行のしかた】
--   Supabase の SQL Editor にこのファイルの中身をすべて貼り付けて「Run」。
--   最後に、閉めた関数の一覧と件数が出ます。

begin;

-- ========== ① 過去の記録の決まりを「ログイン済み」に変える ==========
--
-- いまは「public（誰でも）」になっています。中身の条件（本人か管理者か）は
-- そのまま変えず、相手だけを「authenticated（ログイン済み）」に絞ります。

do $$
declare
  r record;
  n int := 0;
begin
  for r in
    select
      pol.polname  as name,
      cls.relname  as tbl,
      pol.polcmd   as cmd,
      pg_get_expr(pol.polqual, pol.polrelid)      as using_expr,
      pg_get_expr(pol.polwithcheck, pol.polrelid) as check_expr
    from pg_policy pol
    join pg_class cls on cls.oid = pol.polrelid
    join pg_namespace ns on ns.oid = cls.relnamespace
    where ns.nspname = 'public'
      -- 相手が指定されていない（＝誰でも）決まりだけが対象です
      and pol.polroles = '{0}'::oid[]
  loop
    execute format('alter policy %I on public.%I to authenticated', r.name, r.tbl);
    n := n + 1;
  end loop;
  raise notice '決まりの相手を「ログイン済み」に変えました：% 件', n;
end $$;

-- ========== ② 関数を、ログイン済みと Edge Function だけに許す ==========
--
-- PostgreSQL は、関数を作ると既定で「誰でも呼べる」状態になります。
-- その既定を外し、必要な相手にだけ出し直します。
--
--   ・判定用の関数   … ログイン済み（authenticated）と Edge Function（service_role）に許す
--   ・トリガーの関数 … 誰にも許さない（トリガーは権限と無関係に動くため）
--
-- ⚠ 対象は「いま未ログインから呼べる関数」だけです。
--   すでに閉まっている関数には触れません。
--   全部を対象にすると、本来ログイン済みにも開けてはいけない関数
--   （記録を消すものなど）まで開けてしまうためです。
--   いま未ログインから呼べる関数は、ログイン済みからも呼べている状態なので、
--   ここで出し直してもログイン済みの人の使い勝手は変わりません。

do $$
declare
  r record;
  judges int := 0;
  triggers_ int := 0;
begin
  for r in
    select
      p.oid,
      p.proname,
      pg_get_function_identity_arguments(p.oid) as args,
      (p.prorettype = 'pg_catalog.trigger'::regtype) as is_trigger
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and has_function_privilege('anon', p.oid, 'EXECUTE')
  loop
    -- まず既定の「誰でも」と、明示的に出している anon を外します
    execute format('revoke execute on function public.%I(%s) from public, anon',
                   r.proname, r.args);

    if r.is_trigger then
      triggers_ := triggers_ + 1;
    else
      execute format('grant execute on function public.%I(%s) to authenticated, service_role',
                     r.proname, r.args);
      judges := judges + 1;
    end if;
  end loop;
  raise notice '閉めた関数 … 判定用：% 件 ／ トリガー：% 件', judges, triggers_;
  if judges = 0 and triggers_ = 0 then
    raise notice 'すでに閉まっていました。何も変えていません。';
  end if;
end $$;

-- ========== ③ 関数が見に行く場所を固定する ==========
--
-- search_path が決まっていない関数は、呼ぶ人の設定しだいで
-- 別の場所の同じ名前のものを見てしまう恐れがあります。
-- public だけを見るように固定します。

do $$
declare
  r record;
  n int := 0;
begin
  for r in
    select p.oid, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
    where ns.nspname = 'public'
      and p.prokind = 'f'
      and not exists (
        select 1 from unnest(coalesce(p.proconfig, '{}')) c
        where c like 'search_path=%')
  loop
    execute format('alter function public.%I(%s) set search_path = public',
                   r.proname, r.args);
    n := n + 1;
  end loop;
  raise notice '見に行く場所を固定しました：% 件', n;
end $$;

commit;

-- ========== 結果の確認 ==========

select
  (select count(*) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
      and has_function_privilege('anon', p.oid, 'EXECUTE'))
    as "未ログインから呼べる関数（0なら成功）",
  (select count(*) from pg_policy pol
    join pg_class cls on cls.oid = pol.polrelid
    join pg_namespace ns on ns.oid = cls.relnamespace
    where ns.nspname = 'public' and pol.polroles = '{0}'::oid[])
    as "「誰でも」の決まり（0なら成功）",
  (select count(*) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
      and has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    as "ログイン済みが呼べる関数",
  (select count(*) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind = 'f'
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c
                      where c like 'search_path=%'))
    as "場所が未固定の関数（0なら成功）";
