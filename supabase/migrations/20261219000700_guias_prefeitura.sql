-- Etapa 3: emitir guia na Prefeitura de Teresina (Portal THE 4).
--
-- Fluxo (prompt do usuário, "EMISSÃO E DOWNLOAD"):
--   1. Alguém escolhe taxas da Prefeitura da MESMA empresa e inscrição → "prévia": o robô entra no portal, marca só
--      esses lançamentos e lê o resumo "Selecionado" (quantidade, total, emolumento), SEM emitir.
--   2. A pessoa vê a prévia e confirma → "emissão": o robô entra de novo (sessão nova), confere se o portal ainda mostra
--      exatamente a prévia confirmada e só então clica em "Emitir Guia", uma única vez.
--   3. PDF conferido → guardado aqui (privado) e ligado a todas as taxas da guia. Nada muda na situação da taxa:
--      baixar a guia não é "Enviada".
-- O robô nunca paga, nunca parcela e nunca envia nada ao cliente.

-- 1. Guias.
create type public.portal_guide_status as enum (
  'conferindo',              -- o robô está conferindo no portal (prévia)
  'aguardando_confirmacao',  -- prévia pronta: alguém precisa confirmar
  'emitindo',                -- confirmada: o robô está emitindo
  'emitida',                 -- PDF conferido e guardado
  'conferir',                -- PDF guardado, mas o robô não conseguiu conferir o conteúdo: alguém precisa olhar
  'pendente',                -- o portal não emitiu (ex.: "Data do cálculo deve ser um dia útil."): tente de novo
  'incerta',                 -- clicou em "Emitir Guia" e o resultado não ficou claro: confira no portal antes de emitir de novo
  'falhou',                  -- não chegou a emitir (tela inesperada, senha recusada...)
  'cancelada'
);

create table public.portal_guides (
  id                     uuid primary key default gen_random_uuid(),
  company_id             uuid not null references public.companies (id) on delete cascade,
  municipal_registration text not null default '',
  status                 public.portal_guide_status not null default 'conferindo',
  fee_ids                uuid[] not null check (cardinality(fee_ids) between 1 and 50),
  -- O que foi pedido (taxas como estavam no sistema).
  items                  jsonb not null check (jsonb_typeof(items) = 'array'),
  -- O que o portal mostrou na conferência: itens com os valores atuais e o resumo "Selecionado".
  preview                jsonb,
  -- A prévia que alguém confirmou: o robô só emite se o portal ainda mostrar isso.
  confirmed_preview      jsonb,
  debts_total            numeric(12, 2),
  emolument              numeric(12, 2),
  message                text,
  file_name              text,
  file_size              integer,
  file_sha256            text,
  checks                 jsonb,
  requested_by           uuid default auth.uid() references public.profiles (id) on delete set null,
  confirmed_by           uuid references public.profiles (id) on delete set null,
  confirmed_at           timestamptz,
  emitted_at             timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index portal_guides_company_idx on public.portal_guides (company_id, created_at desc);
create index portal_guides_fee_ids_idx on public.portal_guides using gin (fee_ids);
create trigger portal_guides_updated_at before update on public.portal_guides
  for each row execute function public.set_updated_at();
create trigger portal_guides_audit after insert or update or delete on public.portal_guides
  for each row execute function public.audit_row();
alter table public.portal_guides enable row level security;
create policy portal_guides_select_members on public.portal_guides for select to authenticated using (public.is_member());
revoke insert, update, delete on public.portal_guides from anon, authenticated;

-- O PDF fica no banco (privado): sem políticas, ninguém lê nem grava pela API; só pelas funções abaixo.
create table public.portal_guide_files (
  guide_id   uuid primary key references public.portal_guides (id) on delete cascade,
  content    bytea not null check (octet_length(content) between 200 and 10485760),
  created_at timestamptz not null default now()
);
alter table public.portal_guide_files enable row level security;
revoke all on public.portal_guide_files from anon, authenticated;

-- Guia ligada a cada taxa (a mais recente com PDF). Uma guia com vários débitos é um documento só.
alter table public.company_fees
  add column portal_guide_id uuid references public.portal_guides (id) on delete set null;

-- A guia da taxa só muda pelo robô (mesma trava dos dados da Prefeitura).
create or replace function public.protect_portal_fee()
returns trigger language plpgsql set search_path = public as $$
declare
  v_import boolean := coalesce(current_setting('app.portal_import', true), '') = 'on';
begin
  if v_import then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.origin = 'prefeitura' then
      raise exception 'Taxas da Prefeitura só entram pela busca no extrato' using errcode = '42501';
    end if;
    new.portal_guide_id := null;
    return new;
  end if;
  if old.origin = 'manual' and new.origin = 'prefeitura' then
    raise exception 'Só a conciliação da busca na Prefeitura liga uma taxa manual ao extrato' using errcode = '42501';
  end if;
  new.portal_guide_id := old.portal_guide_id;
  if old.origin = 'prefeitura' then
    new.company_id := old.company_id;
    new.origin := old.origin;
    new.description := old.description;
    new.amount := old.amount;
    new.due_date := old.due_date;
    new.municipal_registration := old.municipal_registration;
    new.tax_name := old.tax_name;
    new.fiscal_year := old.fiscal_year;
    new.installment := old.installment;
    new.entry_code := old.entry_code;
    new.launched_amount := old.launched_amount;
    new.updated_amount := old.updated_amount;
    new.charges_amount := old.charges_amount;
    new.days_overdue := old.days_overdue;
    new.municipal_status := old.municipal_status;
    new.portal_updated_at := old.portal_updated_at;
  end if;
  return new;
end $$;

-- 2. Tarefas da fila: busca (consulta), prévia da guia e emissão da guia. Uma por empresa de cada vez
-- (índice portal_fee_jobs_one_active): o robô nunca abre duas sessões da mesma empresa.
alter table public.portal_fee_jobs
  add column kind     text not null default 'consulta' check (kind in ('consulta', 'previa_guia', 'emissao_guia')),
  add column guide_id uuid references public.portal_guides (id) on delete set null;

-- Guia "em uso" = alguém ainda vai agir sobre ela; a mesma taxa não entra em duas ao mesmo tempo.
create or replace function public.portal_guide_open(p_status public.portal_guide_status) returns boolean
language sql immutable as $$ select p_status in ('conferindo', 'aguardando_confirmacao', 'emitindo', 'incerta') $$;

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
    raise exception 'A Prefeitura recusou a senha de %. Troque a senha antes de emitir a guia', v_name using errcode = '22023';
  end if;
  if exists (select 1 from public.portal_fee_jobs where company_id = p_company and status in ('na_fila', 'em_andamento', 'intervencao')) then
    raise exception 'O robô já está trabalhando para % (busca ou guia). Espere terminar', v_name using errcode = '23505';
  end if;
end $$;

-- 3. Pedir a prévia (escolher as taxas da mesma empresa e inscrição).
create or replace function public.request_portal_guide(p_fee_ids uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_ids       uuid[];
  v_found     integer;
  v_companies integer;
  v_regs      integer;
  v_company   uuid;
  v_reg       text;
  v_items     jsonb;
  v_guide     uuid;
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite emitir guias' using errcode = '42501';
  end if;
  select array_agg(distinct f) into v_ids from unnest(coalesce(p_fee_ids, '{}')) f where f is not null;
  if v_ids is null then
    raise exception 'Escolha ao menos uma taxa' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 50 then
    raise exception 'Escolha no máximo 50 taxas por guia' using errcode = '22023';
  end if;

  select count(*), count(distinct company_id), count(distinct municipal_registration),
         (array_agg(company_id))[1], (array_agg(municipal_registration))[1]
    into v_found, v_companies, v_regs, v_company, v_reg
    from public.company_fees where id = any (v_ids);
  if v_found <> cardinality(v_ids) then
    raise exception 'Taxa não encontrada' using errcode = 'P0002';
  end if;
  if v_companies > 1 or v_regs > 1 then
    raise exception 'Uma guia reúne só taxas da mesma empresa e da mesma inscrição municipal' using errcode = '22023';
  end if;
  if exists (select 1 from public.company_fees where id = any (v_ids) and origin <> 'prefeitura') then
    raise exception 'Só taxas que vieram do extrato da Prefeitura podem ter a guia emitida pelo robô' using errcode = '22023';
  end if;
  if exists (select 1 from public.company_fees where id = any (v_ids) and status = 'paga') then
    raise exception 'Há taxa já paga na seleção' using errcode = '22023';
  end if;
  if exists (select 1 from public.portal_guides where fee_ids && v_ids and public.portal_guide_open(status)) then
    raise exception 'Uma das taxas já está numa guia em andamento (ou com resultado a conferir no portal)' using errcode = '23505';
  end if;
  perform public.portal_guide_check_company(v_company);

  select jsonb_agg(jsonb_build_object(
           'fee_id', id, 'tax_name', tax_name, 'fiscal_year', fiscal_year, 'installment', installment,
           'entry_code', entry_code, 'due_date', due_date, 'total', amount
         ) order by fiscal_year, tax_name, installment)
    into v_items
    from public.company_fees where id = any (v_ids);

  insert into public.portal_guides (company_id, municipal_registration, fee_ids, items, requested_by)
  values (v_company, v_reg, v_ids, v_items, auth.uid())
  returning id into v_guide;
  insert into public.portal_fee_jobs (batch_id, company_id, kind, guide_id, requested_by)
  values (gen_random_uuid(), v_company, 'previa_guia', v_guide, auth.uid());
  return v_guide;
end $$;

-- 4. Confirmar a prévia → emissão (o robô confere de novo antes do clique).
create or replace function public.confirm_portal_guide(p_guide_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_guide public.portal_guides;
  v_job   uuid;
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite emitir guias' using errcode = '42501';
  end if;
  select * into v_guide from public.portal_guides where id = p_guide_id for update;
  if not found then
    raise exception 'Guia não encontrada' using errcode = 'P0002';
  end if;
  if v_guide.status <> 'aguardando_confirmacao' or v_guide.preview is null then
    raise exception 'Esta guia não está esperando confirmação' using errcode = '22023';
  end if;
  if exists (select 1 from public.company_fees where id = any (v_guide.fee_ids) and status = 'paga') then
    raise exception 'Uma das taxas foi marcada como paga depois da prévia' using errcode = '22023';
  end if;
  perform public.portal_guide_check_company(v_guide.company_id);
  update public.portal_guides
    set status = 'emitindo', confirmed_preview = preview, confirmed_by = auth.uid(), confirmed_at = now(), message = null
    where id = p_guide_id;
  insert into public.portal_fee_jobs (batch_id, company_id, kind, guide_id, requested_by)
  values (gen_random_uuid(), v_guide.company_id, 'emissao_guia', p_guide_id, auth.uid())
  returning id into v_job;
  return v_job;
end $$;

-- 5. Conferir de novo (guia pendente, falha ou prévia antiga): nova prévia, sem emitir.
create or replace function public.recheck_portal_guide(p_guide_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_guide public.portal_guides;
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite emitir guias' using errcode = '42501';
  end if;
  select * into v_guide from public.portal_guides where id = p_guide_id for update;
  if not found then
    raise exception 'Guia não encontrada' using errcode = 'P0002';
  end if;
  if v_guide.status not in ('pendente', 'falhou', 'aguardando_confirmacao') then
    raise exception 'Esta guia não pode ser conferida de novo agora' using errcode = '22023';
  end if;
  if exists (select 1 from public.company_fees where id = any (v_guide.fee_ids) and status = 'paga') then
    raise exception 'Uma das taxas já está paga: faça uma guia nova sem ela' using errcode = '22023';
  end if;
  if exists (select 1 from public.portal_guides where id <> p_guide_id and fee_ids && v_guide.fee_ids and public.portal_guide_open(status)) then
    raise exception 'Uma das taxas já está noutra guia em andamento' using errcode = '23505';
  end if;
  perform public.portal_guide_check_company(v_guide.company_id);
  update public.portal_guides
    set status = 'conferindo', preview = null, confirmed_preview = null, confirmed_by = null, confirmed_at = null, message = null
    where id = p_guide_id;
  insert into public.portal_fee_jobs (batch_id, company_id, kind, guide_id, requested_by)
  values (gen_random_uuid(), v_guide.company_id, 'previa_guia', p_guide_id, auth.uid());
end $$;

-- 6. Cancelar / dar por conferida. Emissão já começada não é interrompida no meio do clique: o robô confere o
-- pedido de cancelamento antes de clicar em "Emitir Guia".
create or replace function public.cancel_portal_guide(p_guide_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_guide public.portal_guides;
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite cancelar guias' using errcode = '42501';
  end if;
  select * into v_guide from public.portal_guides where id = p_guide_id for update;
  if not found then
    raise exception 'Guia não encontrada' using errcode = 'P0002';
  end if;
  if v_guide.status in ('emitida', 'conferir', 'cancelada') then
    raise exception 'Esta guia já terminou' using errcode = '22023';
  end if;
  update public.portal_fee_jobs
    set status = 'cancelada', finished_at = now(), message = 'Cancelada antes de começar'
    where guide_id = p_guide_id and status = 'na_fila';
  update public.portal_fee_jobs
    set cancel_requested = true
    where guide_id = p_guide_id and status in ('em_andamento', 'intervencao') and not cancel_requested;
  update public.portal_guides
    set status = 'cancelada',
        message = case when v_guide.status = 'incerta' then 'Conferida no portal e encerrada por quem pediu' else 'Cancelada' end
    where id = p_guide_id;
end $$;

-- PDF que o robô não conseguiu conferir: alguém olhou e aceitou.
create or replace function public.accept_portal_guide(p_guide_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite conferir guias' using errcode = '42501';
  end if;
  update public.portal_guides set status = 'emitida', message = 'PDF conferido por quem pediu'
    where id = p_guide_id and status = 'conferir';
  if not found then
    raise exception 'Esta guia não está esperando conferência' using errcode = '22023';
  end if;
end $$;

-- 7. Visualizar / baixar o PDF (quem é da equipe).
create or replace function public.get_portal_guide_file(p_guide_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_name    text;
  v_content bytea;
begin
  if not public.is_member() then
    raise exception 'Sem acesso' using errcode = '42501';
  end if;
  select g.file_name, f.content into v_name, v_content
    from public.portal_guides g join public.portal_guide_files f on f.guide_id = g.id
    where g.id = p_guide_id and g.status in ('emitida', 'conferir');
  if v_content is null then
    raise exception 'A guia não tem PDF guardado' using errcode = 'P0002';
  end if;
  return jsonb_build_object('file_name', v_name, 'content', encode(v_content, 'base64'));
end $$;

-- 8. Robô: a fila agora tem três tipos de tarefa. O robô diz quais sabe fazer; um programa antigo (sem a
-- emissão) continua pegando só buscas.
drop function public.robot_claim_portal_job(text);
create function public.robot_claim_portal_job(p_token text, p_kinds text[] default array['consulta'])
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
      continue;
    end if;

    update public.portal_fee_jobs
      set status = 'em_andamento', robot_id = v_robot, started_at = now(), step = 'Abrindo o portal da Prefeitura'
      where id = v_job.id;
    select * into v_company from public.companies where id = v_job.company_id;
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
      'guide', case when v_guide.id is null then null else jsonb_build_object(
        'guide_id', v_guide.id, 'items', v_guide.items, 'confirmed_preview', v_guide.confirmed_preview
      ) end
    );
  end loop;
end $$;

-- Fim de uma tarefa de guia.
--   prévia:   previa          → guarda o que o portal mostrou; espera confirmação;
--   emissão:  emitida         → guarda o PDF (conferido → "emitida"; sem conferir → "conferir") e liga às taxas;
--             mudou           → o portal mostrou outros valores: nova prévia, nova confirmação;
--             pendente        → o portal não emitiu (motivo em p_message), nada foi gerado;
--             incerta         → clicou e não ficou claro: conferir no portal antes de emitir de novo;
--   ambas:    falhou, senha_recusada, intervencao, cancelada (como na busca).
create or replace function public.robot_finish_guide_job(
  p_token text, p_job_id uuid, p_outcome text, p_message text, p_failed_step text,
  p_preview jsonb, p_pdf_base64 text, p_file_name text, p_checks jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_robot   uuid := public.portal_robot_from_token(p_token);
  v_job     public.portal_fee_jobs;
  v_guide   public.portal_guides;
  v_message text := nullif(left(trim(coalesce(p_message, '')), 400), '');
  v_step    text := nullif(left(trim(coalesce(p_failed_step, '')), 120), '');
  v_pdf     bytea;
  v_ok      boolean := coalesce((p_checks ->> 'ok')::boolean, false);
  v_summary jsonb := p_preview -> 'summary';
begin
  select * into v_job from public.portal_fee_jobs
  where id = p_job_id and robot_id = v_robot and status = 'em_andamento' and kind in ('previa_guia', 'emissao_guia')
  for update;
  if not found then
    raise exception 'Esta tarefa não está com este robô' using errcode = '22023';
  end if;
  select * into v_guide from public.portal_guides where id = v_job.guide_id for update;

  if p_outcome in ('previa', 'mudou') then
    if p_preview is null or jsonb_typeof(p_preview -> 'items') <> 'array' then
      raise exception 'Prévia inválida' using errcode = '22023';
    end if;
    if p_outcome = 'previa' and v_job.kind <> 'previa_guia' then
      raise exception 'Resultado inválido para esta tarefa' using errcode = '22023';
    end if;
    if p_outcome = 'mudou' and v_job.kind <> 'emissao_guia' then
      raise exception 'Resultado inválido para esta tarefa' using errcode = '22023';
    end if;
    update public.portal_guides
      set status = 'aguardando_confirmacao', preview = p_preview, confirmed_preview = null, confirmed_by = null, confirmed_at = null,
          debts_total = nullif(v_summary ->> 'total', '')::numeric, emolument = nullif(v_summary ->> 'emolument', '')::numeric,
          message = case when p_outcome = 'mudou' then 'Os valores mudaram no portal: confira a prévia nova e confirme de novo.' else v_message end
      where id = v_guide.id;
    update public.portal_fee_jobs set status = 'concluida', step = null, finished_at = now(),
        message = case when p_outcome = 'mudou' then 'Valores mudaram no portal: nada foi emitido' else 'Prévia conferida no portal' end
      where id = p_job_id;
    update public.company_portal_access set status = 'pronta', last_success_at = now(), last_message = null
      where company_id = v_job.company_id;
  elsif p_outcome = 'emitida' then
    if v_job.kind <> 'emissao_guia' then
      raise exception 'Resultado inválido para esta tarefa' using errcode = '22023';
    end if;
    begin
      v_pdf := decode(coalesce(p_pdf_base64, ''), 'base64');
    exception when others then
      raise exception 'PDF inválido' using errcode = '22023';
    end;
    -- Nunca guardar uma página de erro como PDF: o arquivo precisa começar com "%PDF-".
    if octet_length(v_pdf) < 200 or substring(v_pdf from 1 for 5) <> '\x255044462d'::bytea then
      raise exception 'O arquivo recebido não é um PDF' using errcode = '22023';
    end if;
    insert into public.portal_guide_files (guide_id, content) values (v_guide.id, v_pdf)
      on conflict (guide_id) do update set content = excluded.content, created_at = now();
    update public.portal_guides
      set status = case when v_ok then 'emitida'::public.portal_guide_status else 'conferir'::public.portal_guide_status end,
          file_name = left(coalesce(nullif(trim(p_file_name), ''), 'guia.pdf'), 120),
          file_size = octet_length(v_pdf), file_sha256 = encode(sha256(v_pdf), 'hex'), checks = p_checks,
          emitted_at = now(),
          message = case when v_ok then null else 'O robô não conseguiu conferir o conteúdo do PDF: abra a guia e confira antes de usar.' end
      where id = v_guide.id;
    perform set_config('app.portal_import', 'on', true);
    update public.company_fees set portal_guide_id = v_guide.id where id = any (v_guide.fee_ids);
    perform set_config('app.portal_import', 'off', true);
    update public.portal_fee_jobs set status = 'concluida', step = null, finished_at = now(), message = 'Guia emitida' where id = p_job_id;
    update public.company_portal_access set status = 'pronta', last_success_at = now(), last_message = null
      where company_id = v_job.company_id;
  elsif p_outcome in ('pendente', 'incerta') then
    if v_job.kind <> 'emissao_guia' then
      raise exception 'Resultado inválido para esta tarefa' using errcode = '22023';
    end if;
    v_message := coalesce(v_message, case when p_outcome = 'pendente' then 'O portal não emitiu a guia.'
      else 'Não deu para saber se a guia saiu: confira no portal antes de emitir de novo.' end);
    update public.portal_guides set status = p_outcome::public.portal_guide_status, message = v_message where id = v_guide.id;
    update public.portal_fee_jobs set status = 'concluida', step = null, finished_at = now(), message = v_message where id = p_job_id;
  elsif p_outcome in ('falhou', 'senha_recusada', 'intervencao') then
    if p_outcome = 'senha_recusada' then
      v_message := coalesce(v_message, 'A Prefeitura recusou a senha. Troque a senha da empresa antes de tentar de novo.');
      update public.company_portal_access set status = 'senha_recusada', last_message = v_message where company_id = v_job.company_id;
    elsif p_outcome = 'intervencao' then
      v_message := 'Intervenção necessária: ' || coalesce(v_message, 'o portal pediu uma verificação.');
      update public.company_portal_access set status = 'intervencao', last_message = v_message where company_id = v_job.company_id;
    end if;
    v_message := coalesce(v_message, 'A tarefa não terminou.');
    update public.portal_fee_jobs set status = 'falhou', message = v_message, failed_step = v_step, finished_at = now() where id = p_job_id;
    update public.portal_guides set status = 'falhou', message = v_message where id = v_guide.id;
  elsif p_outcome = 'cancelada' then
    update public.portal_fee_jobs set status = 'cancelada', message = 'Cancelada durante a tarefa', step = null, finished_at = now() where id = p_job_id;
    update public.portal_guides set status = 'cancelada', message = coalesce(message, 'Cancelada') where id = v_guide.id;
  else
    raise exception 'Resultado inválido' using errcode = '22023';
  end if;
  return '{}'::jsonb;
end $$;

-- A busca termina só tarefas de busca (uma tarefa de guia nunca vira importação de extrato).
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
  where id = p_job_id and robot_id = v_robot and status = 'em_andamento' and kind = 'consulta'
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

-- 9. Permissões.
grant execute on function
  public.request_portal_guide(uuid[]),
  public.confirm_portal_guide(uuid),
  public.recheck_portal_guide(uuid),
  public.cancel_portal_guide(uuid),
  public.accept_portal_guide(uuid),
  public.get_portal_guide_file(uuid)
to authenticated;
revoke execute on function
  public.request_portal_guide(uuid[]),
  public.confirm_portal_guide(uuid),
  public.recheck_portal_guide(uuid),
  public.cancel_portal_guide(uuid),
  public.accept_portal_guide(uuid),
  public.get_portal_guide_file(uuid)
from anon, public;

grant execute on function
  public.robot_claim_portal_job(text, text[]),
  public.robot_finish_guide_job(text, uuid, text, text, text, jsonb, text, text, jsonb)
to anon, authenticated;
revoke execute on function
  public.robot_claim_portal_job(text, text[]),
  public.robot_finish_guide_job(text, uuid, text, text, text, jsonb, text, text, jsonb)
from public;

-- Internas.
revoke execute on function
  public.portal_guide_check_company(uuid),
  public.portal_guide_open(public.portal_guide_status)
from anon, authenticated, public;
