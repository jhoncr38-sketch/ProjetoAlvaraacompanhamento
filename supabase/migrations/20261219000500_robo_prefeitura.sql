-- Etapa 2 da busca de taxas na Prefeitura: o robô do escritório.
--
-- O robô é um programa num computador do escritório. Ele não entra com login de pessoa: na ativação
-- recebe um token aleatório (o banco guarda só o SHA-256) e fala com o banco só pelas funções abaixo.
-- A chave privada que abre as senhas fica no próprio computador; aqui fica só a pública.
--
--   1. O administrador gera um código de ativação (vale 30 minutos, uma vez só).
--   2. O programa se ativa com o código, a chave pública e o hash do token.
--   3. Em funcionamento: pega a próxima busca da fila, informa a etapa (e se pediram para cancelar)
--      e entrega o resultado. A importação das taxas passa a ser exclusiva do robô.

create or replace function public.sha256_hex(p text) returns text
language sql immutable set search_path = public as $$
  select encode(sha256(convert_to(p, 'UTF8')), 'hex')
$$;

alter table public.portal_robots
  add column token_hash     text unique check (token_hash ~ '^[0-9a-f]{64}$'),
  add column activated_by   uuid references public.profiles (id) on delete set null,
  add column deactivated_at timestamptz;

-- Robôs só nascem pela ativação e só são desativados pela função própria.
drop policy portal_robots_insert_admin on public.portal_robots;
drop policy portal_robots_update_admin on public.portal_robots;
-- O hash do token não sai pela API (nem para a equipe).
revoke all on public.portal_robots from anon, authenticated;
grant select (id, name, public_key, active, last_seen_at, created_at, deactivated_at) on public.portal_robots to authenticated;

create table public.portal_robot_activations (
  code_hash  text primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references public.profiles (id) on delete set null,
  expires_at timestamptz not null,
  used_at    timestamptz,
  robot_id   uuid references public.portal_robots (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.portal_robot_activations enable row level security;
revoke all on public.portal_robot_activations from anon, authenticated;

-- Código de ativação: 8 letras/números sem os que se confundem (0/O, 1/I/L), no formato ABCD-EFGH.
create or replace function public.create_portal_robot_activation()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_bytes    bytea := uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid());
  v_code     text := '';
  v_expires  timestamptz := now() + interval '30 minutes';
  i          integer;
begin
  if not public.is_admin() then
    raise exception 'Só o administrador ativa o robô' using errcode = '42501';
  end if;
  -- Bytes 0–5 e 16–17: fora dos bits fixos de versão/variante do UUID.
  foreach i in array array[0, 1, 2, 3, 4, 5, 16, 17] loop
    v_code := v_code || substr(v_alphabet, get_byte(v_bytes, i) % length(v_alphabet) + 1, 1);
  end loop;
  v_code := substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4);
  delete from public.portal_robot_activations where used_at is null and expires_at < now();
  insert into public.portal_robot_activations (code_hash, created_by, expires_at)
  values (public.sha256_hex(v_code), auth.uid(), v_expires);
  return jsonb_build_object('code', v_code, 'expires_at', v_expires);
end $$;

-- Chamada pelo programa do robô na ativação (com a chave pública do site, sem login de pessoa).
-- Um robô ativo por vez: as senhas trancadas para o robô anterior não abrem no novo e são descartadas.
create or replace function public.activate_portal_robot(p_code text, p_name text, p_public_key jsonb, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_raw   text := upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
  v_code  text;
  v_act   public.portal_robot_activations;
  v_robot public.portal_robots;
  v_name  text := left(trim(coalesce(p_name, '')), 80);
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

  update public.portal_robots set active = false, deactivated_at = now() where active;
  update public.company_portal_access
    set status = 'sem_senha', secret_set_at = null, secret_set_by = null,
        last_message = 'O robô foi trocado: configure a senha de novo.'
    where company_id in (select company_id from public.company_portal_secrets);
  delete from public.company_portal_secrets;

  insert into public.portal_robots (name, public_key, token_hash, activated_by)
  values (v_name, p_public_key, p_token_hash, v_act.created_by)
  returning * into v_robot;
  update public.portal_robot_activations set used_at = now(), robot_id = v_robot.id where code_hash = v_act.code_hash;
  return jsonb_build_object('robot_id', v_robot.id, 'name', v_robot.name);
end $$;

-- Desativar o robô (ex.: computador trocado). As senhas trancadas para ele são descartadas.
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
  update public.company_portal_access
    set status = 'sem_senha', secret_set_at = null, secret_set_by = null,
        last_message = 'O robô foi desativado: configure a senha de novo.'
    where company_id in (select company_id from public.company_portal_secrets where robot_id = p_robot_id);
  delete from public.company_portal_secrets where robot_id = p_robot_id;
  update public.portal_fee_jobs
    set status = 'falhou', message = 'O robô foi desativado durante a busca.', failed_step = step, finished_at = now()
    where robot_id = p_robot_id and status = 'em_andamento';
end $$;

-- Identifica o robô pelo token (e marca que ele está vivo). Interna.
create or replace function public.portal_robot_from_token(p_token text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  update public.portal_robots set last_seen_at = now()
  where token_hash = public.sha256_hex(coalesce(p_token, '')) and active
  returning id into v_id;
  if v_id is null then
    raise exception 'Robô não autorizado: ative este computador de novo.' using errcode = '28000';
  end if;
  return v_id;
end $$;

-- "Estou ligado": devolve o nome e os tributos aceitos (só para mostrar; quem decide é a importação).
create or replace function public.robot_hello(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := public.portal_robot_from_token(p_token);
begin
  return jsonb_build_object(
    'robot_id', v_id,
    'name', (select name from public.portal_robots where id = v_id),
    'tax_names', coalesce((select value from public.system_settings where key = 'portal_fee_tax_names'), '[]'::jsonb)
  );
end $$;

-- Próxima busca da fila (uma por vez; duas máquinas nunca pegam a mesma).
-- Busca que ficou "em andamento" com este robô = o programa foi fechado no meio: vira falha.
create or replace function public.robot_claim_portal_job(p_token text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_robot   uuid := public.portal_robot_from_token(p_token);
  v_job     public.portal_fee_jobs;
  v_secret  text;
  v_company public.companies;
begin
  update public.portal_fee_jobs
    set status = 'falhou', message = 'O robô foi fechado durante a busca. Busque de novo.', failed_step = step, finished_at = now()
    where robot_id = v_robot and status = 'em_andamento';

  loop
    select * into v_job from public.portal_fee_jobs
    where status = 'na_fila'
    order by created_at
    limit 1
    for update skip locked;
    if not found then
      return null;
    end if;

    select sealed_secret into v_secret from public.company_portal_secrets
    where company_id = v_job.company_id and robot_id = v_robot;
    if v_secret is null then
      update public.portal_fee_jobs
        set status = 'falhou', robot_id = v_robot, started_at = now(), finished_at = now(),
            failed_step = 'Entrando com a senha da empresa',
            message = 'Senha da Prefeitura não configurada para este robô. Configure a senha de novo.'
        where id = v_job.id;
      continue;
    end if;

    update public.portal_fee_jobs
      set status = 'em_andamento', robot_id = v_robot, started_at = now(), step = 'Abrindo o portal da Prefeitura'
      where id = v_job.id;
    select * into v_company from public.companies where id = v_job.company_id;
    return jsonb_build_object(
      'job_id', v_job.id,
      'company_id', v_company.id,
      'cnpj', v_company.cnpj,
      'legal_name', v_company.legal_name,
      'municipal_registration', v_company.municipal_registration,
      'fiscal_years', to_jsonb(v_job.fiscal_years),
      'sealed_secret', v_secret
    );
  end loop;
end $$;

-- Etapa atual (para a tela). Devolve true se pediram para cancelar.
create or replace function public.robot_portal_job_step(p_token text, p_job_id uuid, p_step text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_robot  uuid := public.portal_robot_from_token(p_token);
  v_cancel boolean;
begin
  update public.portal_fee_jobs set step = left(coalesce(p_step, ''), 120)
  where id = p_job_id and robot_id = v_robot and status = 'em_andamento'
  returning cancel_requested into v_cancel;
  if v_cancel is null then
    raise exception 'Esta busca não está com este robô' using errcode = '22023';
  end if;
  return v_cancel;
end $$;

-- Fim da busca de uma empresa.
--   concluida      → importa o extrato (p_items, p_complete) e marca o acesso como certo;
--   senha_recusada → a Prefeitura recusou a senha: não tenta de novo até trocarem a senha;
--   intervencao    → verificação extra (CAPTCHA, segundo fator, cadastro ambíguo): alguém precisa ver;
--   falhou         → tela inesperada ou portal fora do ar (p_failed_step diz onde);
--   cancelada      → pediram para cancelar.
create or replace function public.robot_finish_portal_job(
  p_token text, p_job_id uuid, p_outcome text, p_message text, p_failed_step text,
  p_registration text, p_items jsonb, p_complete boolean
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_robot   uuid := public.portal_robot_from_token(p_token);
  v_job     public.portal_fee_jobs;
  v_message text := nullif(left(trim(coalesce(p_message, '')), 400), '');
  v_step    text := nullif(left(trim(coalesce(p_failed_step, '')), 120), '');
  v_result  jsonb;
  v_reg     text := public.normalize_registration(p_registration);
begin
  select * into v_job from public.portal_fee_jobs
  where id = p_job_id and robot_id = v_robot and status = 'em_andamento'
  for update;
  if not found then
    raise exception 'Esta busca não está com este robô' using errcode = '22023';
  end if;

  if p_outcome = 'concluida' then
    v_result := public.import_portal_fees(p_job_id, v_reg, coalesce(p_items, '[]'::jsonb), coalesce(p_complete, false));
    update public.portal_fee_jobs set status = 'concluida', message = v_message, step = null, finished_at = now() where id = p_job_id;
    update public.company_portal_access set status = 'pronta', last_success_at = now(), last_message = null
      where company_id = v_job.company_id;
    -- Inscrição conferida no portal entra no cadastro se ele estava em branco.
    if v_reg <> '' then
      update public.companies set municipal_registration = v_reg where id = v_job.company_id and municipal_registration = '';
    end if;
    return v_result;
  elsif p_outcome = 'senha_recusada' then
    v_message := coalesce(v_message, 'A Prefeitura recusou a senha. Troque a senha da empresa antes de buscar de novo.');
    update public.portal_fee_jobs set status = 'falhou', message = v_message, failed_step = coalesce(v_step, 'Entrando com a senha da empresa'), finished_at = now()
      where id = p_job_id;
    update public.company_portal_access set status = 'senha_recusada', last_message = v_message where company_id = v_job.company_id;
  elsif p_outcome = 'intervencao' then
    v_message := 'Intervenção necessária: ' || coalesce(v_message, 'o portal pediu uma verificação.');
    update public.portal_fee_jobs set status = 'falhou', message = v_message, failed_step = v_step, finished_at = now() where id = p_job_id;
    update public.company_portal_access set status = 'intervencao', last_message = v_message where company_id = v_job.company_id;
  elsif p_outcome = 'falhou' then
    update public.portal_fee_jobs set status = 'falhou', message = coalesce(v_message, 'A busca não terminou.'), failed_step = v_step, finished_at = now()
      where id = p_job_id;
  elsif p_outcome = 'cancelada' then
    update public.portal_fee_jobs set status = 'cancelada', message = 'Cancelada durante a busca', step = null, finished_at = now() where id = p_job_id;
  else
    raise exception 'Resultado inválido' using errcode = '22023';
  end if;
  return '{}'::jsonb;
end $$;

grant execute on function
  public.create_portal_robot_activation(),
  public.deactivate_portal_robot(uuid)
to authenticated;
revoke execute on function
  public.create_portal_robot_activation(),
  public.deactivate_portal_robot(uuid)
from anon, public;

-- O programa do robô chama com a chave pública do site (papel anon); o token é a identificação.
grant execute on function
  public.activate_portal_robot(text, text, jsonb, text),
  public.robot_hello(text),
  public.robot_claim_portal_job(text),
  public.robot_portal_job_step(text, uuid, text),
  public.robot_finish_portal_job(text, uuid, text, text, text, text, jsonb, boolean)
to anon, authenticated;
revoke execute on function
  public.activate_portal_robot(text, text, jsonb, text),
  public.robot_hello(text),
  public.robot_claim_portal_job(text),
  public.robot_portal_job_step(text, uuid, text),
  public.robot_finish_portal_job(text, uuid, text, text, text, text, jsonb, boolean)
from public;

revoke execute on function public.portal_robot_from_token(text) from anon, authenticated, public;
