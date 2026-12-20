-- Extrato oficial da Prefeitura de Teresina (botão "Extrato Débito" do Portal THE 4).
--
-- Alguém da equipe pede o extrato de uma empresa (tela Taxas, cabeçalho da empresa) → o robô entra no portal numa
-- sessão nova, abre "Extrato/Guia", confere o CNPJ, clica UMA vez em "Extrato Débito" e devolve o PDF, que fica
-- guardado aqui (privado). O extrato só mostra débitos: não emite guia, não paga e não muda nenhuma taxa.

-- 1. Extratos.
create type public.portal_statement_status as enum (
  'emitindo',  -- na fila ou com o robô
  'emitido',   -- PDF guardado e conferido (CNPJ ou inscrição da empresa no documento)
  'conferir',  -- PDF guardado, mas o robô não achou o CNPJ nem a inscrição no texto: alguém confere antes de usar
  'falhou',
  'cancelado'
);

create table public.portal_statements (
  id                     uuid primary key default gen_random_uuid(),
  company_id             uuid not null references public.companies (id) on delete cascade,
  municipal_registration text not null default '',
  status                 public.portal_statement_status not null default 'emitindo',
  message                text,
  file_name              text,
  file_size              integer,
  file_sha256            text,
  checks                 jsonb,
  requested_by           uuid default auth.uid() references public.profiles (id) on delete set null,
  emitted_at             timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index portal_statements_company_idx on public.portal_statements (company_id, created_at desc);
create trigger portal_statements_updated_at before update on public.portal_statements
  for each row execute function public.set_updated_at();
create trigger portal_statements_audit after insert or update or delete on public.portal_statements
  for each row execute function public.audit_row();
alter table public.portal_statements enable row level security;
create policy portal_statements_select_members on public.portal_statements for select to authenticated using (public.is_member());
revoke insert, update, delete on public.portal_statements from anon, authenticated;

-- O PDF fica no banco (privado): sem políticas, ninguém lê nem grava pela API; só pelas funções abaixo.
create table public.portal_statement_files (
  statement_id uuid primary key references public.portal_statements (id) on delete cascade,
  content      bytea not null check (octet_length(content) between 200 and 10485760),
  created_at   timestamptz not null default now()
);
alter table public.portal_statement_files enable row level security;
revoke all on public.portal_statement_files from anon, authenticated;

-- 2. A fila ganha o tipo "extrato" (uma tarefa por empresa de cada vez, como as outras).
alter table public.portal_fee_jobs drop constraint portal_fee_jobs_kind_check;
alter table public.portal_fee_jobs
  add constraint portal_fee_jobs_kind_check check (kind in ('consulta', 'previa_guia', 'emissao_guia', 'extrato')),
  add column statement_id uuid references public.portal_statements (id) on delete set null;

-- A mesma conferência serve para busca, guia e extrato: textos sem falar só de guia.
create or replace function public.portal_guide_check_company(p_company uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_name   text;
  v_status public.portal_access_status;
begin
  select legal_name into v_name from public.companies where id = p_company;
  select status into v_status from public.company_portal_access where company_id = p_company;
  if v_status is null or v_status = 'sem_senha' then
    raise exception 'A empresa % não tem a senha da Prefeitura configurada', v_name using errcode = '22023';
  end if;
  if v_status = 'senha_recusada' then
    raise exception 'A Prefeitura recusou a senha de %. Troque a senha antes de pedir ao robô', v_name using errcode = '22023';
  end if;
  if exists (select 1 from public.portal_fee_jobs where company_id = p_company and status in ('na_fila', 'em_andamento', 'intervencao')) then
    raise exception 'O robô já está trabalhando para % (busca, guia ou extrato). Espere terminar', v_name using errcode = '23505';
  end if;
end $$;

-- 3. Pedir o extrato de uma empresa.
create or replace function public.request_portal_statement(p_company_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company   public.companies;
  v_statement uuid;
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite emitir o extrato' using errcode = '42501';
  end if;
  select * into v_company from public.companies where id = p_company_id;
  if not found then
    raise exception 'Empresa não encontrada' using errcode = 'P0002';
  end if;
  perform public.portal_guide_check_company(p_company_id);
  insert into public.portal_statements (company_id, municipal_registration, requested_by)
  values (p_company_id, coalesce(v_company.municipal_registration, ''), auth.uid())
  returning id into v_statement;
  insert into public.portal_fee_jobs (batch_id, company_id, kind, statement_id, requested_by)
  values (gen_random_uuid(), p_company_id, 'extrato', v_statement, auth.uid());
  return v_statement;
end $$;

-- Desistir de um extrato que ainda não saiu (ex.: o robô está desligado).
create or replace function public.cancel_portal_statement(p_statement_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_status public.portal_statement_status;
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite cancelar o extrato' using errcode = '42501';
  end if;
  select status into v_status from public.portal_statements where id = p_statement_id for update;
  if not found then
    raise exception 'Extrato não encontrado' using errcode = 'P0002';
  end if;
  if v_status <> 'emitindo' then
    raise exception 'Este extrato já terminou' using errcode = '22023';
  end if;
  update public.portal_fee_jobs
    set status = 'cancelada', finished_at = now(), message = 'Cancelada antes de começar'
    where statement_id = p_statement_id and status = 'na_fila';
  update public.portal_fee_jobs
    set cancel_requested = true
    where statement_id = p_statement_id and status in ('em_andamento', 'intervencao') and not cancel_requested;
  update public.portal_statements set status = 'cancelado', message = 'Cancelado' where id = p_statement_id;
end $$;

-- Visualizar / baixar o PDF (quem é da equipe).
create or replace function public.get_portal_statement_file(p_statement_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_name    text;
  v_content bytea;
begin
  if not public.is_member() then
    raise exception 'Sem acesso' using errcode = '42501';
  end if;
  select s.file_name, f.content into v_name, v_content
    from public.portal_statements s join public.portal_statement_files f on f.statement_id = s.id
    where s.id = p_statement_id and s.status in ('emitido', 'conferir');
  if v_content is null then
    raise exception 'O extrato não tem PDF guardado' using errcode = 'P0002';
  end if;
  return jsonb_build_object('file_name', v_name, 'content', encode(v_content, 'base64'));
end $$;

-- 4. Robô: pegar a tarefa (agora também "extrato"). Mesma regra de antes: o robô diz quais tipos sabe fazer.
create or replace function public.robot_claim_portal_job(p_token text, p_kinds text[] default array['consulta'])
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_robot   uuid := public.portal_robot_from_token(p_token);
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
    where company_id = v_job.company_id and robot_id = v_robot;
    if v_secret is null then
      update public.portal_fee_jobs
        set status = 'falhou', robot_id = v_robot, started_at = now(), finished_at = now(),
            failed_step = 'Entrando com a senha da empresa',
            message = 'Senha da Prefeitura não configurada para este robô. Configure a senha de novo.'
        where id = v_job.id;
      update public.portal_guides set status = 'falhou', message = 'Senha da Prefeitura não configurada para este robô.'
        where id = v_job.guide_id and status in ('conferindo', 'emitindo');
      update public.portal_statements set status = 'falhou', message = 'Senha da Prefeitura não configurada para este robô.'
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

-- 5. Robô: fim de uma tarefa de extrato.
--   emitido → guarda o PDF (conferido → "emitido"; sem conferir → "conferir");
--   falhou, senha_recusada, intervencao, cancelada (como na busca).
create or replace function public.robot_finish_statement_job(
  p_token text, p_job_id uuid, p_outcome text, p_message text, p_failed_step text,
  p_pdf_base64 text, p_file_name text, p_checks jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_robot   uuid := public.portal_robot_from_token(p_token);
  v_job     public.portal_fee_jobs;
  v_message text := nullif(left(trim(coalesce(p_message, '')), 400), '');
  v_step    text := nullif(left(trim(coalesce(p_failed_step, '')), 120), '');
  v_pdf     bytea;
  v_ok      boolean := coalesce((p_checks ->> 'ok')::boolean, false);
begin
  select * into v_job from public.portal_fee_jobs
  where id = p_job_id and robot_id = v_robot and status = 'em_andamento' and kind = 'extrato'
  for update;
  if not found then
    raise exception 'Esta tarefa não está com este robô' using errcode = '22023';
  end if;

  if p_outcome = 'emitido' then
    begin
      v_pdf := decode(coalesce(p_pdf_base64, ''), 'base64');
    exception when others then
      raise exception 'PDF inválido' using errcode = '22023';
    end;
    -- Nunca guardar uma página de erro como PDF: o arquivo precisa começar com "%PDF-".
    if octet_length(v_pdf) < 200 or substring(v_pdf from 1 for 5) <> '\x255044462d'::bytea then
      raise exception 'O arquivo recebido não é um PDF' using errcode = '22023';
    end if;
    insert into public.portal_statement_files (statement_id, content) values (v_job.statement_id, v_pdf)
      on conflict (statement_id) do update set content = excluded.content, created_at = now();
    update public.portal_statements
      set status = case when v_ok then 'emitido'::public.portal_statement_status else 'conferir'::public.portal_statement_status end,
          file_name = left(coalesce(nullif(trim(p_file_name), ''), 'extrato.pdf'), 120),
          file_size = octet_length(v_pdf), file_sha256 = encode(sha256(v_pdf), 'hex'), checks = p_checks,
          emitted_at = now(),
          message = case when v_ok then null else 'O robô não achou o CNPJ nem a inscrição da empresa no PDF: abra e confira antes de usar.' end
      where id = v_job.statement_id;
    update public.portal_fee_jobs set status = 'concluida', step = null, finished_at = now(), message = 'Extrato emitido' where id = p_job_id;
    update public.company_portal_access set status = 'pronta', last_success_at = now(), last_message = null
      where company_id = v_job.company_id;
  elsif p_outcome in ('falhou', 'senha_recusada', 'intervencao') then
    if p_outcome = 'senha_recusada' then
      v_message := coalesce(v_message, 'A Prefeitura recusou a senha. Troque a senha da empresa antes de tentar de novo.');
      update public.company_portal_access set status = 'senha_recusada', last_message = v_message where company_id = v_job.company_id;
    elsif p_outcome = 'intervencao' then
      v_message := 'Intervenção necessária: ' || coalesce(v_message, 'o portal pediu uma verificação.');
      update public.company_portal_access set status = 'intervencao', last_message = v_message where company_id = v_job.company_id;
    end if;
    v_message := coalesce(v_message, 'O extrato não saiu.');
    update public.portal_fee_jobs set status = 'falhou', message = v_message, failed_step = v_step, finished_at = now() where id = p_job_id;
    update public.portal_statements set status = 'falhou', message = v_message where id = v_job.statement_id;
  elsif p_outcome = 'cancelada' then
    update public.portal_fee_jobs set status = 'cancelada', message = 'Cancelada durante a tarefa', step = null, finished_at = now() where id = p_job_id;
    update public.portal_statements set status = 'cancelado', message = coalesce(message, 'Cancelado') where id = v_job.statement_id;
  else
    raise exception 'Resultado inválido' using errcode = '22023';
  end if;
  return '{}'::jsonb;
end $$;

-- 6. Permissões.
grant execute on function
  public.request_portal_statement(uuid),
  public.cancel_portal_statement(uuid),
  public.get_portal_statement_file(uuid)
to authenticated;
revoke execute on function
  public.request_portal_statement(uuid),
  public.cancel_portal_statement(uuid),
  public.get_portal_statement_file(uuid)
from anon, public;

grant execute on function
  public.robot_claim_portal_job(text, text[]),
  public.robot_finish_statement_job(text, uuid, text, text, text, text, text, jsonb)
to anon, authenticated;
revoke execute on function
  public.robot_claim_portal_job(text, text[]),
  public.robot_finish_statement_job(text, uuid, text, text, text, text, text, jsonb)
from public;
