-- =====================================================================
-- 20261222000100: robô em vários computadores, com as senhas valendo em todos (pedido do usuário em 2026-12-22).
--
-- Antes: um robô ativo por vez. Cada senha da Prefeitura era trancada com a chave do robô ativo; ativar outro
-- computador desativava o anterior e apagava todas as senhas.
--
-- Agora:
--   * Existe uma "chave das senhas" do escritório (portal_secret_keys, só a parte pública fica aqui). O site
--     tranca cada senha com ela. Cada computador com o robô guarda uma cópia da parte privada.
--   * Vários computadores podem ficar ativos ao mesmo tempo. Quem estiver ligado pega a tarefa (duas máquinas
--     nunca pegam a mesma: "for update skip locked").
--   * Computador novo nasce "aguardando a chave". Um robô que já tem a chave entrega uma cópia trancada para a
--     chave própria do novo (portal_key_handoffs). O banco só repassa: não consegue abrir.
--   * Ativar ou desativar um computador não apaga mais as senhas.
--   * Saída de emergência (nenhum computador com a chave sobrou): o administrador recomeça a chave num
--     computador ativo; aí sim as senhas precisam ser digitadas de novo.
--
-- Migração: a chave do robô ativo hoje vira a chave das senhas, e as senhas guardadas continuam valendo
-- (o robô 1.0.1 continua funcionando: a chave própria dele é a chave das senhas).
-- =====================================================================

-- 1. Chave das senhas (só a parte pública). Uma ativa por vez.
create table public.portal_secret_keys (
  id         uuid primary key default gen_random_uuid(),
  public_key jsonb not null check (
    public_key ->> 'kty' = 'RSA' and public_key ? 'n' and public_key ? 'e'
    and not (public_key ?| array['d', 'p', 'q', 'dp', 'dq', 'qi'])
  ),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  retired_at timestamptz
);
create unique index portal_secret_keys_one_active on public.portal_secret_keys ((true)) where active;
alter table public.portal_secret_keys enable row level security;
revoke all on public.portal_secret_keys from anon, authenticated;
grant select (id, public_key, active, created_at) on public.portal_secret_keys to authenticated;
create policy portal_secret_keys_select_members on public.portal_secret_keys for select to authenticated using (public.is_member());

create or replace function public.portal_active_key_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.portal_secret_keys where active
$$;
revoke execute on function public.portal_active_key_id() from anon, authenticated, public;

-- 2. Qual chave cada computador tem (null = ainda aguardando a cópia).
alter table public.portal_robots
  add column key_id          uuid references public.portal_secret_keys (id) on delete set null,
  add column key_received_at timestamptz;
grant select (key_id, key_received_at) on public.portal_robots to authenticated;

-- 3. Cópia da chave a caminho de um computador novo (trancada para a chave própria dele). Ninguém lê pela API.
create table public.portal_key_handoffs (
  robot_id      uuid primary key references public.portal_robots (id) on delete cascade,
  key_id        uuid not null references public.portal_secret_keys (id) on delete cascade,
  sealed_key    text not null check (length(sealed_key) between 100 and 20000),
  from_robot_id uuid references public.portal_robots (id) on delete set null,
  created_at    timestamptz not null default now()
);
alter table public.portal_key_handoffs enable row level security;
revoke all on public.portal_key_handoffs from anon, authenticated;

-- 4. Senhas passam a apontar para a chave das senhas (não mais para um robô).
alter table public.company_portal_secrets
  add column key_id uuid references public.portal_secret_keys (id) on delete cascade;

do $$
declare
  v_robot public.portal_robots;
  v_key   uuid;
begin
  select * into v_robot from public.portal_robots where active order by created_at desc limit 1;
  if found then
    insert into public.portal_secret_keys (public_key, created_at) values (v_robot.public_key, v_robot.created_at)
    returning id into v_key;
    update public.portal_robots set key_id = v_key, key_received_at = v_robot.created_at where id = v_robot.id;
    update public.company_portal_secrets set key_id = v_key where robot_id = v_robot.id;
  end if;
end $$;

-- Senha trancada para um robô que não é o ativo (não deveria existir: a regra antiga já as apagava).
update public.company_portal_access
  set status = 'sem_senha', secret_set_at = null, secret_set_by = null,
      last_message = 'Configure a senha de novo.'
  where company_id in (select company_id from public.company_portal_secrets where key_id is null);
delete from public.company_portal_secrets where key_id is null;

-- Funções que ainda falam em robot_id nas senhas são trocadas abaixo, antes de a coluna sair.
drop function public.set_portal_secret(uuid, uuid, text);
alter table public.company_portal_secrets alter column key_id set not null;
alter table public.company_portal_secrets drop column robot_id;

-- 5. Guardar a senha (trancada no navegador com a chave das senhas).
create function public.set_portal_secret(p_company_id uuid, p_key_id uuid, p_sealed text)
returns public.company_portal_access language plpgsql security definer set search_path = public as $$
declare
  v_row public.company_portal_access;
begin
  if not public.is_admin() then
    raise exception 'Só o administrador configura a senha da Prefeitura' using errcode = '42501';
  end if;
  if not exists (select 1 from public.companies where id = p_company_id) then
    raise exception 'Empresa não encontrada' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.portal_secret_keys where id = p_key_id and active) then
    raise exception 'A chave das senhas mudou. Recarregue a página e digite a senha de novo.' using errcode = 'P0002';
  end if;
  insert into public.company_portal_secrets (company_id, key_id, sealed_secret)
  values (p_company_id, p_key_id, p_sealed)
  on conflict (company_id) do update set key_id = excluded.key_id, sealed_secret = excluded.sealed_secret, created_at = now();
  insert into public.company_portal_access (company_id, status, secret_set_at, secret_set_by, last_message)
  values (p_company_id, 'pronta', now(), auth.uid(), null)
  on conflict (company_id) do update
    set status = 'pronta', secret_set_at = now(), secret_set_by = auth.uid(), last_message = null
  returning * into v_row;
  return v_row;
end $$;
grant execute on function public.set_portal_secret(uuid, uuid, text) to authenticated;
revoke execute on function public.set_portal_secret(uuid, uuid, text) from anon, public;

-- 6. Ativação: não desativa os outros computadores nem apaga senhas.
--    Primeiro computador do escritório: a chave própria dele vira a chave das senhas.
--    O mesmo computador ativado de novo (mesmo nome): o acesso antigo dele é desligado.
create or replace function public.activate_portal_robot(p_code text, p_name text, p_public_key jsonb, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_raw   text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_code  text;
  v_act   public.portal_robot_activations;
  v_robot public.portal_robots;
  v_name  text := left(trim(coalesce(p_name, '')), 80);
  v_key   uuid := public.portal_active_key_id();
begin
  if length(v_raw) <> 8 then
    raise exception 'Código inválido. Ele tem 8 letras e números, no formato ABCD-EFGH.' using errcode = '22023';
  end if;
  v_code := substr(v_raw, 1, 4) || '-' || substr(v_raw, 5, 4);
  select * into v_act from public.portal_robot_activations
  where code_hash = public.sha256_hex(v_code) and used_at is null and expires_at > now()
  for update;
  if not found then
    raise exception 'Código inválido ou vencido. Gere outro em Configurações → Prefeitura (taxas).' using errcode = '28000';
  end if;
  if coalesce(p_token_hash, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'Ativação inválida' using errcode = '22023';
  end if;
  if v_name = '' then
    v_name := 'Robô do escritório';
  end if;

  update public.portal_robots set active = false, deactivated_at = now() where active and name = v_name;
  delete from public.portal_key_handoffs where robot_id in (select id from public.portal_robots where not active);

  insert into public.portal_robots (name, public_key, token_hash, activated_by)
  values (v_name, p_public_key, p_token_hash, v_act.created_by)
  returning * into v_robot;
  if v_key is null then
    insert into public.portal_secret_keys (public_key) values (p_public_key) returning id into v_key;
    update public.portal_robots set key_id = v_key, key_received_at = now() where id = v_robot.id;
    v_robot.key_id := v_key;
  end if;
  update public.portal_robot_activations set used_at = now(), robot_id = v_robot.id where code_hash = v_act.code_hash;
  return jsonb_build_object('robot_id', v_robot.id, 'name', v_robot.name, 'key_ready', v_robot.key_id is not null and v_robot.key_id = v_key);
end $$;

-- 7. Desativar um computador: ele para de buscar. As senhas continuam (valem para os outros computadores).
create or replace function public.deactivate_portal_robot(p_robot_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só o administrador desativa o robô' using errcode = '42501';
  end if;
  update public.portal_robots set active = false, deactivated_at = now() where id = p_robot_id and active;
  if not found then
    raise exception 'Robô não encontrado ou já desativado' using errcode = 'P0002';
  end if;
  delete from public.portal_key_handoffs where robot_id = p_robot_id;
  update public.portal_fee_jobs
    set status = 'falhou', message = 'O robô foi desativado durante a tarefa.', failed_step = step, finished_at = now()
    where robot_id = p_robot_id and status = 'em_andamento';
end $$;

-- 8. Saída de emergência: nenhum computador com a chave sobrou. Recomeça a chave neste computador (ativo);
--    as senhas guardadas não abrem mais e são apagadas. Os outros computadores recebem a chave nova dele.
create or replace function public.reset_portal_secret_key(p_robot_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_robot public.portal_robots;
  v_key   uuid;
  v_count integer;
begin
  if not public.is_admin() then
    raise exception 'Só o administrador recomeça a chave das senhas' using errcode = '42501';
  end if;
  select * into v_robot from public.portal_robots where id = p_robot_id and active for update;
  if not found then
    raise exception 'Robô não encontrado ou desativado' using errcode = 'P0002';
  end if;
  select count(*) into v_count from public.company_portal_secrets where true;

  update public.portal_secret_keys set active = false, retired_at = now() where active;
  insert into public.portal_secret_keys (public_key) values (v_robot.public_key) returning id into v_key;
  update public.portal_robots set key_id = v_key, key_received_at = now() where id = v_robot.id;
  delete from public.portal_key_handoffs where true;
  update public.company_portal_access
    set status = 'sem_senha', secret_set_at = null, secret_set_by = null,
        last_message = 'A chave das senhas foi recomeçada: configure a senha de novo.'
    where company_id in (select company_id from public.company_portal_secrets);
  delete from public.company_portal_secrets where true;  -- o Supabase (pg_safeupdate) recusa DELETE sem WHERE

  insert into public.audit_logs (user_id, user_name, action, table_name, record_id, old_values, new_values, origin)
  values (auth.uid(), (select full_name from public.profiles where id = auth.uid()), 'chave_das_senhas_recomecada',
          'portal_secret_keys', v_key::text, jsonb_build_object('senhas_apagadas', v_count),
          jsonb_build_object('computador', v_robot.name), 'app');
end $$;

-- 9. Robô: "estou ligado" agora diz se este computador já tem a chave das senhas (e qual é a parte pública).
create or replace function public.robot_hello(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id   uuid := public.portal_robot_from_token(p_token);
  v_key  public.portal_secret_keys;
  v_mine uuid;
begin
  select * into v_key from public.portal_secret_keys where active;
  select key_id into v_mine from public.portal_robots where id = v_id;
  return jsonb_build_object(
    'robot_id', v_id,
    'name', (select name from public.portal_robots where id = v_id),
    'tax_names', coalesce((select value from public.system_settings where key = 'portal_fee_tax_names'), '[]'::jsonb),
    'key_ready', v_key.id is not null and v_mine is not null and v_mine = v_key.id,
    'key_id', v_key.id,
    'key', v_key.public_key
  );
end $$;

-- Computadores ativos esperando a chave (só para quem já tem a chave).
create or replace function public.robot_pending_key_handoffs(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid := public.portal_robot_from_token(p_token);
  v_key uuid := public.portal_active_key_id();
begin
  if v_key is null or not exists (select 1 from public.portal_robots where id = v_id and key_id = v_key) then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('robot_id', r.id, 'name', r.name, 'public_key', r.public_key) order by r.created_at)
    from public.portal_robots r
    where r.active and r.id <> v_id and r.key_id is distinct from v_key
      and not exists (select 1 from public.portal_key_handoffs h where h.robot_id = r.id and h.key_id = v_key)
  ), '[]'::jsonb);
end $$;

-- Entrega a cópia trancada da chave para um computador que está esperando.
create or replace function public.robot_give_key(p_token text, p_robot_id uuid, p_sealed text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid := public.portal_robot_from_token(p_token);
  v_key uuid := public.portal_active_key_id();
begin
  if v_key is null or not exists (select 1 from public.portal_robots where id = v_id and key_id = v_key) then
    raise exception 'Este computador não tem a chave das senhas' using errcode = '42501';
  end if;
  if p_robot_id = v_id or not exists (
    select 1 from public.portal_robots where id = p_robot_id and active and key_id is distinct from v_key
  ) then
    raise exception 'Computador não está esperando a chave' using errcode = '22023';
  end if;
  insert into public.portal_key_handoffs (robot_id, key_id, sealed_key, from_robot_id)
  values (p_robot_id, v_key, p_sealed, v_id)
  on conflict (robot_id) do update
    set key_id = excluded.key_id, sealed_key = excluded.sealed_key, from_robot_id = excluded.from_robot_id, created_at = now();
end $$;

-- A cópia que chegou para este computador (ou null se ainda não chegou).
create or replace function public.robot_take_key(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid := public.portal_robot_from_token(p_token);
  v_key public.portal_secret_keys;
  v_h   public.portal_key_handoffs;
begin
  select * into v_key from public.portal_secret_keys where active;
  select * into v_h from public.portal_key_handoffs where robot_id = v_id and key_id = v_key.id;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'key_id', v_key.id,
    'key', v_key.public_key,
    'sealed_key', v_h.sealed_key,
    'from', (select name from public.portal_robots where id = v_h.from_robot_id)
  );
end $$;

-- O computador abriu a cópia e conferiu que é a chave certa: passa a poder trabalhar.
create or replace function public.robot_confirm_key(p_token text, p_key_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_id    uuid := public.portal_robot_from_token(p_token);
  v_h     public.portal_key_handoffs;
  v_name  text;
  v_from  text;
begin
  select * into v_h from public.portal_key_handoffs
  where robot_id = v_id and key_id = p_key_id and key_id = public.portal_active_key_id()
  for update;
  if not found then
    raise exception 'Nenhuma chave a caminho deste computador' using errcode = '22023';
  end if;
  update public.portal_robots set key_id = p_key_id, key_received_at = now() where id = v_id returning name into v_name;
  select name into v_from from public.portal_robots where id = v_h.from_robot_id;
  delete from public.portal_key_handoffs where robot_id = v_id;
  insert into public.audit_logs (user_id, user_name, action, table_name, record_id, old_values, new_values, origin)
  values (null, null, 'chave_das_senhas_entregue', 'portal_robots', v_id::text, null,
          jsonb_build_object('computador', v_name, 'entregue_por', v_from), 'integracao');
end $$;

-- 10. Pegar a tarefa: só computador com a chave das senhas; a senha é a trancada com a chave ativa.
--     (Igual à versão de 20261219000800 nos demais pontos.)
create or replace function public.robot_claim_portal_job(p_token text, p_kinds text[] default array['consulta'])
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_robot   uuid := public.portal_robot_from_token(p_token);
  v_key     uuid := public.portal_active_key_id();
  v_job     public.portal_fee_jobs;
  v_secret  text;
  v_company public.companies;
  v_guide   public.portal_guides;
begin
  update public.portal_fee_jobs
    set status = 'falhou', message = 'O robô foi fechado durante a tarefa. Peça de novo.', failed_step = step, finished_at = now()
    where robot_id = v_robot and status = 'em_andamento';
  -- Guia que estava com essas tarefas: prévia volta a poder ser pedida; emissão vira "incerta" (pode ter clicado).
  update public.portal_guides g
    set status = case when g.status = 'emitindo' then 'incerta'::public.portal_guide_status else 'falhou'::public.portal_guide_status end,
        message = case when g.status = 'emitindo'
          then 'O robô foi fechado durante a emissão: confira no portal se a guia saiu antes de emitir de novo.'
          else 'O robô foi fechado durante a conferência. Confira de novo.' end
    where g.status in ('conferindo', 'emitindo')
      and not exists (select 1 from public.portal_fee_jobs j where j.guide_id = g.id and j.status in ('na_fila', 'em_andamento', 'intervencao'));
  -- Extrato sem tarefa viva: falhou (pode pedir de novo; o extrato não tem efeito no portal).
  update public.portal_statements s
    set status = 'falhou', message = 'O robô foi fechado antes de terminar o extrato. Peça de novo.'
    where s.status = 'emitindo'
      and not exists (select 1 from public.portal_fee_jobs j where j.statement_id = s.id and j.status in ('na_fila', 'em_andamento', 'intervencao'));

  -- Computador que ainda não recebeu a chave das senhas não pega tarefa (outro computador pega).
  if v_key is null or not exists (select 1 from public.portal_robots where id = v_robot and key_id = v_key) then
    return null;
  end if;

  loop
    select * into v_job from public.portal_fee_jobs
    where status = 'na_fila' and kind = any (coalesce(p_kinds, array['consulta']))
    order by created_at
    limit 1
    for update skip locked;
    if not found then
      return null;
    end if;

    select sealed_secret into v_secret from public.company_portal_secrets
    where company_id = v_job.company_id and key_id = v_key;
    if v_secret is null then
      update public.portal_fee_jobs
        set status = 'falhou', robot_id = v_robot, started_at = now(), finished_at = now(),
            failed_step = 'Entrando com a senha da empresa',
            message = 'Senha da Prefeitura não configurada. Configure a senha de novo.'
        where id = v_job.id;
      update public.portal_guides set status = 'falhou', message = 'Senha da Prefeitura não configurada.'
        where id = v_job.guide_id and status in ('conferindo', 'emitindo');
      update public.portal_statements set status = 'falhou', message = 'Senha da Prefeitura não configurada.'
        where id = v_job.statement_id and status = 'emitindo';
      continue;
    end if;

    update public.portal_fee_jobs
      set status = 'em_andamento', robot_id = v_robot, started_at = now(), step = 'Abrindo o portal da Prefeitura'
      where id = v_job.id;
    select * into v_company from public.companies where id = v_job.company_id;
    v_guide := null;
    if v_job.guide_id is not null then
      select * into v_guide from public.portal_guides where id = v_job.guide_id;
    end if;
    return jsonb_build_object(
      'job_id', v_job.id,
      'kind', v_job.kind,
      'company_id', v_company.id,
      'cnpj', v_company.cnpj,
      'legal_name', v_company.legal_name,
      'municipal_registration', coalesce(nullif(v_guide.municipal_registration, ''), v_company.municipal_registration),
      'fiscal_years', to_jsonb(v_job.fiscal_years),
      'sealed_secret', v_secret,
      'statement_id', v_job.statement_id,
      'guide', case when v_guide.id is null then null else jsonb_build_object(
        'guide_id', v_guide.id, 'items', v_guide.items, 'confirmed_preview', v_guide.confirmed_preview
      ) end
    );
  end loop;
end $$;

grant execute on function public.reset_portal_secret_key(uuid) to authenticated;
revoke execute on function public.reset_portal_secret_key(uuid) from anon, public;

grant execute on function
  public.robot_pending_key_handoffs(text),
  public.robot_give_key(text, uuid, text),
  public.robot_take_key(text),
  public.robot_confirm_key(text, uuid)
to anon, authenticated;
revoke execute on function
  public.robot_pending_key_handoffs(text),
  public.robot_give_key(text, uuid, text),
  public.robot_take_key(text),
  public.robot_confirm_key(text, uuid)
from public;
