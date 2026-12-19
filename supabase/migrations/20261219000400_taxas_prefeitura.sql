-- =====================================================================
-- Busca de taxas na Prefeitura de Teresina (Portal THE 4) — etapa 1 (sem robô).
--   1. Inscrição municipal no cadastro da empresa.
--   2. Tributos do extrato aceitos como taxa (configuração).
--   3. Campos do extrato nas taxas (origem "prefeitura"), com chave única por lançamento e parcela.
--   4. Robôs (chave pública) e acesso à Prefeitura por empresa: a senha chega TRANCADA com a chave
--      pública do robô; a chave privada fica só no cofre do Windows do computador do robô.
--   5. Fila de buscas por empresa (uma ativa por empresa), cancelamento do lote.
--   6. Importação do extrato com conciliação e itens para revisão. Nunca marca como paga, nunca exclui,
--      nunca altera os controles internos (envio, pagamento, guia, observações).
-- O robô que acessa o portal (etapa 2) roda num computador do escritório; nada aqui acessa a internet.
-- =====================================================================

-- 1. Inscrição municipal: só letras e números (sem pontuação), zeros à esquerda preservados.
create or replace function public.normalize_registration(p text) returns text
language sql immutable set search_path = public as $$
  select upper(regexp_replace(coalesce(p, ''), '[^0-9A-Za-z]', '', 'g'))
$$;

alter table public.companies
  add column municipal_registration text not null default '' check (municipal_registration ~ '^[0-9A-Z]{0,20}$');

create or replace function public.create_company(p_company jsonb, p_main_cnae text, p_secondary_cnaes text[], p_licenses jsonb)
returns public.companies language plpgsql security invoker set search_path = public as $$
declare
  c public.companies := jsonb_populate_record(null::public.companies, p_company);
  v_row public.companies;
  v_lic jsonb;
begin
  insert into public.companies (
    legal_name, trade_name, cnpj, sector_id, address_street, address_number, address_complement, address_district,
    city, state, zip_code, phone, email, responsible_name, notes, status, photo_url, municipal_registration
  ) values (
    c.legal_name, coalesce(c.trade_name, ''), c.cnpj, c.sector_id, coalesce(c.address_street, ''), coalesce(c.address_number, ''),
    coalesce(c.address_complement, ''), coalesce(c.address_district, ''), c.city, c.state, coalesce(c.zip_code, ''),
    coalesce(c.phone, ''), coalesce(c.email, ''), coalesce(c.responsible_name, ''), coalesce(c.notes, ''),
    coalesce(c.status, 'ativa'), c.photo_url, public.normalize_registration(c.municipal_registration)
  ) returning * into v_row;

  perform public.sync_company_cnaes(v_row.id, p_main_cnae, p_secondary_cnaes);

  for v_lic in select * from jsonb_array_elements(coalesce(p_licenses, '[]'::jsonb)) loop
    insert into public.company_licenses (company_id, license_type_id, applicability, provider_code)
    values (v_row.id, (v_lic ->> 'license_type_id')::uuid, (v_lic ->> 'applicability')::public.license_applicability, v_lic ->> 'provider_code');
  end loop;

  return v_row;
end $$;

-- Sem a chave "municipal_registration" (versão anterior do sistema), a inscrição atual é mantida.
create or replace function public.update_company(p_id uuid, p_company jsonb, p_main_cnae text, p_secondary_cnaes text[])
returns public.companies language plpgsql security invoker set search_path = public as $$
declare
  c public.companies := jsonb_populate_record(null::public.companies, p_company);
  v_row public.companies;
begin
  update public.companies set
    legal_name = c.legal_name, trade_name = coalesce(c.trade_name, ''), cnpj = c.cnpj, sector_id = c.sector_id,
    address_street = coalesce(c.address_street, ''), address_number = coalesce(c.address_number, ''),
    address_complement = coalesce(c.address_complement, ''), address_district = coalesce(c.address_district, ''),
    city = c.city, state = c.state, zip_code = coalesce(c.zip_code, ''), phone = coalesce(c.phone, ''),
    email = coalesce(c.email, ''), responsible_name = coalesce(c.responsible_name, ''), notes = coalesce(c.notes, ''),
    status = coalesce(c.status, 'ativa'), photo_url = c.photo_url,
    municipal_registration = case when p_company ? 'municipal_registration'
      then public.normalize_registration(c.municipal_registration) else municipal_registration end,
    updated_by = auth.uid()
  where id = p_id
  returning * into v_row;
  if not found then
    raise exception 'Empresa não encontrada' using errcode = 'P0002';
  end if;
  perform public.sync_company_cnaes(p_id, p_main_cnae, p_secondary_cnaes);
  return v_row;
end $$;

-- 2. Tributos do extrato que entram como taxa (texto original do portal). Os demais vão para revisão.
insert into public.system_settings (key, value, description) values
  ('portal_fee_tax_names', '["TAXA LICENCA OPERACAO","TLFF"]'::jsonb, 'Tributos do extrato da Prefeitura importados como taxa')
on conflict (key) do nothing;

create or replace function public.normalize_tax_name(p text) returns text
language sql immutable set search_path = public as $$
  select regexp_replace(upper(trim(coalesce(p, ''))), '\s+', ' ', 'g')
$$;

-- 3. Campos do extrato nas taxas. Valor (amount) = Total da linha; os demais valores ficam nos detalhes.
create type public.fee_origin as enum ('manual', 'prefeitura');

alter table public.company_fees
  add column origin                 public.fee_origin not null default 'manual',
  add column municipal_registration text not null default '',
  add column tax_name               text,
  add column fiscal_year            integer check (fiscal_year is null or fiscal_year between 1990 and 2100),
  add column installment            text,
  add column entry_code             text,
  add column launched_amount        numeric(12, 2),
  add column updated_amount         numeric(12, 2),
  add column charges_amount         numeric(12, 2),
  add column days_overdue           integer,
  add column municipal_status       text,
  add column portal_updated_at      timestamptz,
  add constraint company_fees_portal_identity check (
    origin = 'manual' or (tax_name is not null and fiscal_year is not null and installment is not null and entry_code is not null)
  );

create unique index company_fees_portal_key
  on public.company_fees (company_id, municipal_registration, entry_code, fiscal_year, installment)
  where origin = 'prefeitura';

-- Dados que vêm da Prefeitura só mudam pela importação (ou pela conciliação de um item em revisão).
-- Controles internos (situação, envio, pagamento, guia, licença, observações) continuam editáveis.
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
    return new;
  end if;
  if old.origin = 'manual' and new.origin = 'prefeitura' then
    raise exception 'Só a conciliação da busca na Prefeitura liga uma taxa manual ao extrato' using errcode = '42501';
  end if;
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

create trigger company_fees_protect_portal before insert or update on public.company_fees
  for each row execute function public.protect_portal_fee();

-- 4. Robôs e acesso à Prefeitura.
create table public.portal_robots (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (length(trim(name)) > 0),
  -- Chave pública RSA-OAEP-256 (JWK). Nunca a privada: o "d" e os primos são recusados.
  public_key   jsonb not null check (
    public_key ->> 'kty' = 'RSA' and public_key ? 'n' and public_key ? 'e'
    and not (public_key ?| array['d', 'p', 'q', 'dp', 'dq', 'qi'])
  ),
  active       boolean not null default true,
  last_seen_at timestamptz,
  created_at   timestamptz not null default now()
);
alter table public.portal_robots enable row level security;
create policy portal_robots_select_members on public.portal_robots for select to authenticated using (public.is_member());
create policy portal_robots_insert_admin on public.portal_robots for insert to authenticated with check (public.is_admin());
create policy portal_robots_update_admin on public.portal_robots for update to authenticated using (public.is_admin()) with check (public.is_admin());

create type public.portal_access_status as enum ('sem_senha', 'pronta', 'senha_recusada', 'intervencao');

create table public.company_portal_access (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null unique references public.companies (id) on delete cascade,
  status          public.portal_access_status not null default 'sem_senha',
  secret_set_at   timestamptz,
  secret_set_by   uuid references public.profiles (id) on delete set null,
  last_success_at timestamptz,
  last_message    text,
  updated_at      timestamptz not null default now()
);
create trigger company_portal_access_updated_at before update on public.company_portal_access
  for each row execute function public.set_updated_at();
create trigger company_portal_access_audit after insert or update or delete on public.company_portal_access
  for each row execute function public.audit_row();
alter table public.company_portal_access enable row level security;
create policy company_portal_access_select_members on public.company_portal_access for select to authenticated using (public.is_member());

-- Senha trancada (RSA-OAEP-256, base64). Sem políticas: ninguém lê nem grava pela API.
-- Só as funções abaixo gravam; o robô (etapa 2) lê com o próprio acesso.
create table public.company_portal_secrets (
  company_id    uuid primary key references public.companies (id) on delete cascade,
  robot_id      uuid not null references public.portal_robots (id) on delete cascade,
  sealed_secret text not null check (sealed_secret ~ '^[A-Za-z0-9+/]+={0,2}$' and length(sealed_secret) between 300 and 1400),
  created_at    timestamptz not null default now()
);
alter table public.company_portal_secrets enable row level security;
revoke all on public.company_portal_secrets from anon, authenticated;

create or replace function public.set_portal_secret(p_company_id uuid, p_robot_id uuid, p_sealed text)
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
  if not exists (select 1 from public.portal_robots where id = p_robot_id and active) then
    raise exception 'Robô não encontrado ou desativado' using errcode = 'P0002';
  end if;
  insert into public.company_portal_secrets (company_id, robot_id, sealed_secret)
  values (p_company_id, p_robot_id, p_sealed)
  on conflict (company_id) do update set robot_id = excluded.robot_id, sealed_secret = excluded.sealed_secret, created_at = now();
  insert into public.company_portal_access (company_id, status, secret_set_at, secret_set_by, last_message)
  values (p_company_id, 'pronta', now(), auth.uid(), null)
  on conflict (company_id) do update
    set status = 'pronta', secret_set_at = now(), secret_set_by = auth.uid(), last_message = null
  returning * into v_row;
  return v_row;
end $$;

create or replace function public.clear_portal_secret(p_company_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só o administrador remove a senha da Prefeitura' using errcode = '42501';
  end if;
  delete from public.company_portal_secrets where company_id = p_company_id;
  update public.company_portal_access
    set status = 'sem_senha', secret_set_at = null, secret_set_by = null, last_message = null
    where company_id = p_company_id;
end $$;

-- 5. Fila de buscas: uma por empresa e lote. O histórico guarda operador, filtros, resultado e falhas por etapa.
create type public.portal_job_status as enum ('na_fila', 'em_andamento', 'intervencao', 'concluida', 'falhou', 'cancelada');

create table public.portal_fee_jobs (
  id                     uuid primary key default gen_random_uuid(),
  batch_id               uuid not null,
  company_id             uuid not null references public.companies (id) on delete cascade,
  fiscal_years           integer[] check (fiscal_years is null or cardinality(fiscal_years) between 1 and 30),
  status                 public.portal_job_status not null default 'na_fila',
  step                   text,
  message                text,
  failed_step            text,
  municipal_registration text,
  result                 jsonb,
  cancel_requested       boolean not null default false,
  robot_id               uuid references public.portal_robots (id) on delete set null,
  requested_by           uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at             timestamptz not null default now(),
  started_at             timestamptz,
  finished_at            timestamptz,
  updated_at             timestamptz not null default now()
);
create unique index portal_fee_jobs_one_active on public.portal_fee_jobs (company_id)
  where status in ('na_fila', 'em_andamento', 'intervencao');
create index portal_fee_jobs_batch_idx on public.portal_fee_jobs (batch_id);
create index portal_fee_jobs_created_idx on public.portal_fee_jobs (created_at desc);
create trigger portal_fee_jobs_updated_at before update on public.portal_fee_jobs
  for each row execute function public.set_updated_at();
alter table public.portal_fee_jobs enable row level security;
create policy portal_fee_jobs_select_members on public.portal_fee_jobs for select to authenticated using (public.is_member());

create or replace function public.request_portal_fee_jobs(p_company_ids uuid[], p_fiscal_years integer[])
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_batch   uuid := gen_random_uuid();
  v_company uuid;
  v_name    text;
  v_status  public.portal_access_status;
  v_years   integer[];
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite buscar taxas na Prefeitura' using errcode = '42501';
  end if;
  if p_company_ids is null or cardinality(p_company_ids) = 0 then
    raise exception 'Escolha ao menos uma empresa' using errcode = '22023';
  end if;
  if cardinality(p_company_ids) > 50 then
    raise exception 'Escolha no máximo 50 empresas por vez' using errcode = '22023';
  end if;
  if p_fiscal_years is not null and cardinality(p_fiscal_years) > 0 then
    if exists (select 1 from unnest(p_fiscal_years) y where y is null or y < 2000 or y > 2100) then
      raise exception 'Exercício inválido' using errcode = '22023';
    end if;
    select array_agg(distinct y order by y) into v_years from unnest(p_fiscal_years) y;
  end if;

  foreach v_company in array (select array_agg(distinct c) from unnest(p_company_ids) c) loop
    select legal_name into v_name from public.companies where id = v_company;
    if v_name is null then
      raise exception 'Empresa não encontrada' using errcode = 'P0002';
    end if;
    select status into v_status from public.company_portal_access where company_id = v_company;
    if v_status is null or v_status = 'sem_senha' then
      raise exception 'A empresa % não tem a senha da Prefeitura configurada', v_name using errcode = '22023';
    end if;
    if v_status = 'senha_recusada' then
      raise exception 'A Prefeitura recusou a senha de %. Troque a senha antes de buscar de novo', v_name using errcode = '22023';
    end if;
    if exists (select 1 from public.portal_fee_jobs where company_id = v_company and status in ('na_fila', 'em_andamento', 'intervencao')) then
      raise exception 'Já existe uma busca em andamento para %', v_name using errcode = '23505';
    end if;
    insert into public.portal_fee_jobs (batch_id, company_id, fiscal_years, requested_by)
    values (v_batch, v_company, v_years, auth.uid());
  end loop;
  return v_batch;
end $$;

-- Cancela o que ainda está na fila; o que já começou recebe o pedido de cancelamento (o robô para na próxima etapa).
create or replace function public.cancel_portal_fee_batch(p_batch_id uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_queued  integer;
  v_running integer;
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite cancelar buscas' using errcode = '42501';
  end if;
  update public.portal_fee_jobs
    set status = 'cancelada', finished_at = now(), message = 'Cancelada antes de começar'
    where batch_id = p_batch_id and status = 'na_fila';
  get diagnostics v_queued = row_count;
  update public.portal_fee_jobs
    set cancel_requested = true
    where batch_id = p_batch_id and status in ('em_andamento', 'intervencao') and not cancel_requested;
  get diagnostics v_running = row_count;
  return v_queued + v_running;
end $$;

-- 6. Itens para revisão (conciliação). Uma decisão por item: depois de resolvido ou descartado,
-- o mesmo item não volta para a revisão nas próximas buscas.
create type public.fee_review_kind as enum (
  'tributo_desconhecido', 'identificador_insuficiente', 'possivel_duplicidade', 'sumiu_do_extrato', 'valor_alterado_apos_envio'
);
create type public.fee_review_status as enum ('pendente', 'resolvida', 'descartada');

create table public.fee_reviews (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies (id) on delete cascade,
  job_id      uuid references public.portal_fee_jobs (id) on delete set null,
  fee_id      uuid references public.company_fees (id) on delete cascade,
  kind        public.fee_review_kind not null,
  item_key    text not null,
  item        jsonb,
  status      public.fee_review_status not null default 'pendente',
  resolution  text,
  created_at  timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null,
  unique (company_id, kind, item_key)
);
create index fee_reviews_pending_idx on public.fee_reviews (company_id) where status = 'pendente';
alter table public.fee_reviews enable row level security;
create policy fee_reviews_select_members on public.fee_reviews for select to authenticated using (public.is_member());

-- Item do extrato normalizado (chaves em inglês, valores do portal; campo ausente continua ausente/nulo).
create or replace function public.portal_item(p_item jsonb, p_registration text) returns jsonb
language sql immutable set search_path = public as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'municipal_registration', public.normalize_registration(p_registration),
    'tax_name', nullif(trim(p_item ->> 'tax_name'), ''),
    'fiscal_year', (p_item ->> 'fiscal_year')::integer,
    'installment', nullif(trim(p_item ->> 'installment'), ''),
    'entry_code', nullif(trim(p_item ->> 'entry_code'), ''),
    'due_date', (p_item ->> 'due_date')::date,
    'launched_amount', (p_item ->> 'launched_amount')::numeric(12, 2),
    'updated_amount', (p_item ->> 'updated_amount')::numeric(12, 2),
    'charges_amount', (p_item ->> 'charges_amount')::numeric(12, 2),
    'total', (p_item ->> 'total')::numeric(12, 2),
    'days_overdue', (p_item ->> 'days_overdue')::integer,
    'municipal_status', nullif(trim(p_item ->> 'municipal_status'), '')
  ))
$$;

create or replace function public.portal_fee_label(p_tax text, p_year integer, p_installment text) returns text
language sql immutable set search_path = public as $$
  select p_tax || ' ' || p_year || ' · parcela ' || p_installment
$$;

-- Grava um item para revisão. Devolve true se o item está (ou continua) pendente.
create or replace function public.add_fee_review(
  p_company uuid, p_job uuid, p_fee uuid, p_kind public.fee_review_kind, p_key text, p_item jsonb
) returns boolean language plpgsql set search_path = public as $$
declare
  v_status public.fee_review_status;
begin
  insert into public.fee_reviews (company_id, job_id, fee_id, kind, item_key, item)
  values (p_company, p_job, p_fee, p_kind, p_key, p_item)
  on conflict (company_id, kind, item_key) do nothing;
  select status into v_status from public.fee_reviews where company_id = p_company and kind = p_kind and item_key = p_key;
  return v_status = 'pendente';
end $$;

-- Taxa nova da Prefeitura a partir de um item normalizado (chamada só dentro da importação/conciliação).
create or replace function public.insert_portal_fee(p_company uuid, p_item jsonb) returns uuid
language plpgsql set search_path = public as $$
declare
  v_id uuid;
begin
  insert into public.company_fees (
    company_id, origin, municipal_registration, tax_name, fiscal_year, installment, entry_code,
    description, amount, due_date, launched_amount, updated_amount, charges_amount, days_overdue, municipal_status, portal_updated_at
  ) values (
    p_company, 'prefeitura', coalesce(p_item ->> 'municipal_registration', ''), p_item ->> 'tax_name',
    (p_item ->> 'fiscal_year')::integer, p_item ->> 'installment', p_item ->> 'entry_code',
    public.portal_fee_label(p_item ->> 'tax_name', (p_item ->> 'fiscal_year')::integer, p_item ->> 'installment'),
    (p_item ->> 'total')::numeric, (p_item ->> 'due_date')::date,
    (p_item ->> 'launched_amount')::numeric, (p_item ->> 'updated_amount')::numeric, (p_item ->> 'charges_amount')::numeric,
    (p_item ->> 'days_overdue')::integer, p_item ->> 'municipal_status', now()
  ) returning id into v_id;
  return v_id;
end $$;

-- Importa o extrato lido pelo robô para uma busca em andamento.
--   p_registration: inscrição municipal conferida no portal; p_complete: consulta válida e todas as páginas lidas.
-- Regras: fora dos exercícios escolhidos → ignorado; mesmo lançamento (inscrição, código, exercício, parcela) →
-- atualiza só os dados da Prefeitura; tributo não aceito, identificação incompleta ou possível duplicidade com
-- taxa manual → revisão; com a consulta completa, taxa não paga que sumiu do extrato → revisão (nunca "paga").
-- Etapa 1: chamada pela equipe nos testes; na etapa 2 passa a ser exclusiva do robô.
create or replace function public.import_portal_fees(p_job_id uuid, p_registration text, p_items jsonb, p_complete boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_job      public.portal_fee_jobs;
  v_reg      text := public.normalize_registration(p_registration);
  v_names    text[];
  v_raw      jsonb;
  v_item     jsonb;
  v_fee      public.company_fees;
  v_match    uuid;
  v_new      uuid;
  v_key      text;
  v_year     integer;
  v_seen     uuid[] := '{}';
  v_included integer := 0;
  v_updated  integer := 0;
  v_kept     integer := 0;
  v_review   integer := 0;
  v_outside  integer := 0;
  v_result   jsonb;
begin
  if not public.is_staff() then
    raise exception 'Sem permissão para importar taxas da Prefeitura' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Extrato inválido' using errcode = '22023';
  end if;
  select * into v_job from public.portal_fee_jobs where id = p_job_id for update;
  if not found then
    raise exception 'Busca não encontrada' using errcode = 'P0002';
  end if;
  if v_job.status not in ('em_andamento', 'intervencao') then
    raise exception 'A busca não está em andamento' using errcode = '22023';
  end if;
  select coalesce(array_agg(public.normalize_tax_name(n)), '{}') into v_names
  from jsonb_array_elements_text(coalesce((select value from public.system_settings where key = 'portal_fee_tax_names'), '[]'::jsonb)) n;

  perform set_config('app.portal_import', 'on', true);

  for v_raw in select * from jsonb_array_elements(p_items) loop
    v_item := public.portal_item(v_raw, v_reg);
    v_year := (v_item ->> 'fiscal_year')::integer;

    -- Identificação incompleta: não dá para saber se é o mesmo lançamento de antes.
    if v_item ->> 'tax_name' is null or v_year is null or v_item ->> 'installment' is null or v_item ->> 'entry_code' is null
       or v_item ->> 'due_date' is null or v_item ->> 'total' is null then
      v_key := 'incompleto:' || md5(v_item::text);
      if public.add_fee_review(v_job.company_id, v_job.id, null, 'identificador_insuficiente', v_key, v_item) then
        v_review := v_review + 1;
      else
        v_kept := v_kept + 1;
      end if;
      continue;
    end if;

    if v_job.fiscal_years is not null and not (v_year = any (v_job.fiscal_years)) then
      v_outside := v_outside + 1;
      continue;
    end if;

    v_key := concat_ws('|', v_reg, v_item ->> 'entry_code', v_year, v_item ->> 'installment');
    select * into v_fee from public.company_fees
    where company_id = v_job.company_id and origin = 'prefeitura' and municipal_registration = v_reg
      and entry_code = v_item ->> 'entry_code' and fiscal_year = v_year and installment = v_item ->> 'installment';

    if found then
      v_seen := v_seen || v_fee.id;
      if (v_fee.amount, v_fee.due_date, v_fee.tax_name, v_fee.launched_amount, v_fee.updated_amount, v_fee.charges_amount,
          v_fee.days_overdue, v_fee.municipal_status)
         is distinct from
         ((v_item ->> 'total')::numeric, (v_item ->> 'due_date')::date, v_item ->> 'tax_name', (v_item ->> 'launched_amount')::numeric,
          (v_item ->> 'updated_amount')::numeric, (v_item ->> 'charges_amount')::numeric, (v_item ->> 'days_overdue')::integer,
          v_item ->> 'municipal_status') then
        if v_fee.status = 'enviada' and v_fee.amount is distinct from (v_item ->> 'total')::numeric then
          if public.add_fee_review(v_job.company_id, v_job.id, v_fee.id, 'valor_alterado_apos_envio',
               v_fee.id::text || ':' || (v_item ->> 'total'), v_item || jsonb_build_object('previous_total', v_fee.amount)) then
            v_review := v_review + 1;
          end if;
        end if;
        update public.company_fees set
          amount = (v_item ->> 'total')::numeric,
          due_date = (v_item ->> 'due_date')::date,
          tax_name = v_item ->> 'tax_name',
          description = public.portal_fee_label(v_item ->> 'tax_name', v_year, v_item ->> 'installment'),
          launched_amount = (v_item ->> 'launched_amount')::numeric,
          updated_amount = (v_item ->> 'updated_amount')::numeric,
          charges_amount = (v_item ->> 'charges_amount')::numeric,
          days_overdue = (v_item ->> 'days_overdue')::integer,
          municipal_status = v_item ->> 'municipal_status',
          portal_updated_at = now()
        where id = v_fee.id;
        v_updated := v_updated + 1;
      else
        v_kept := v_kept + 1;
      end if;
      continue;
    end if;

    -- Lançamento novo.
    if not (public.normalize_tax_name(v_item ->> 'tax_name') = any (v_names)) then
      if public.add_fee_review(v_job.company_id, v_job.id, null, 'tributo_desconhecido', v_key, v_item) then
        v_review := v_review + 1;
      else
        v_kept := v_kept + 1;
      end if;
      continue;
    end if;

    select id into v_match from public.company_fees
    where company_id = v_job.company_id and origin = 'manual'
      and due_date = (v_item ->> 'due_date')::date and amount = (v_item ->> 'total')::numeric
    order by created_at
    limit 1;
    if v_match is not null then
      if public.add_fee_review(v_job.company_id, v_job.id, v_match, 'possivel_duplicidade', v_key, v_item) then
        v_review := v_review + 1;
      else
        v_kept := v_kept + 1;
      end if;
      continue;
    end if;

    v_new := public.insert_portal_fee(v_job.company_id, v_item);
    v_seen := v_seen || v_new;
    v_included := v_included + 1;
  end loop;

  -- Só com a consulta completa: o que não apareceu no extrato vai para revisão (nunca vira "paga").
  if p_complete then
    for v_fee in
      select * from public.company_fees
      where company_id = v_job.company_id and origin = 'prefeitura' and municipal_registration = v_reg and status <> 'paga'
        and (v_job.fiscal_years is null or fiscal_year = any (v_job.fiscal_years))
        and not (id = any (v_seen))
    loop
      if public.add_fee_review(v_job.company_id, v_job.id, v_fee.id, 'sumiu_do_extrato', v_fee.id::text,
           jsonb_build_object('description', v_fee.description, 'total', v_fee.amount, 'due_date', v_fee.due_date)) then
        v_review := v_review + 1;
      end if;
    end loop;
  end if;

  v_result := jsonb_build_object(
    'incluidas', v_included, 'atualizadas', v_updated, 'mantidas', v_kept, 'revisao', v_review,
    'fora_do_filtro', v_outside, 'lidas', jsonb_array_length(p_items), 'completa', coalesce(p_complete, false)
  );
  update public.portal_fee_jobs set result = v_result, municipal_registration = v_reg where id = p_job_id;
  return v_result;
end $$;

-- Decisão da equipe sobre um item em revisão.
--   possivel_duplicidade: 'mesma_taxa' (liga a taxa manual ao lançamento, mantendo envio/pagamento/observações) ou 'taxa_nova'
--   tributo_desconhecido: 'importar' ou 'ignorar' · identificador_insuficiente: 'importar' (como taxa manual) ou 'ignorar'
--   sumiu_do_extrato / valor_alterado_apos_envio: 'ciente'
create or replace function public.resolve_fee_review(p_review_id uuid, p_action text)
returns public.fee_reviews language plpgsql security definer set search_path = public as $$
declare
  v_review public.fee_reviews;
  v_item   jsonb;
  v_status public.fee_review_status := 'resolvida';
begin
  if not public.is_staff() then
    raise exception 'Seu perfil não permite revisar taxas' using errcode = '42501';
  end if;
  select * into v_review from public.fee_reviews where id = p_review_id for update;
  if not found then
    raise exception 'Item não encontrado' using errcode = 'P0002';
  end if;
  if v_review.status <> 'pendente' then
    raise exception 'Este item já foi revisado' using errcode = '22023';
  end if;
  v_item := v_review.item;
  perform set_config('app.portal_import', 'on', true);

  if v_review.kind = 'possivel_duplicidade' and p_action = 'mesma_taxa' then
    update public.company_fees set
      origin = 'prefeitura',
      municipal_registration = coalesce(v_item ->> 'municipal_registration', ''),
      tax_name = v_item ->> 'tax_name',
      fiscal_year = (v_item ->> 'fiscal_year')::integer,
      installment = v_item ->> 'installment',
      entry_code = v_item ->> 'entry_code',
      launched_amount = (v_item ->> 'launched_amount')::numeric,
      updated_amount = (v_item ->> 'updated_amount')::numeric,
      charges_amount = (v_item ->> 'charges_amount')::numeric,
      days_overdue = (v_item ->> 'days_overdue')::integer,
      municipal_status = v_item ->> 'municipal_status',
      portal_updated_at = now()
    where id = v_review.fee_id;
  elsif (v_review.kind = 'possivel_duplicidade' and p_action = 'taxa_nova')
     or (v_review.kind = 'tributo_desconhecido' and p_action = 'importar') then
    perform public.insert_portal_fee(v_review.company_id, v_item);
  elsif v_review.kind = 'identificador_insuficiente' and p_action = 'importar' then
    if v_item ->> 'due_date' is null or v_item ->> 'total' is null then
      raise exception 'Faltam o vencimento ou o valor: cadastre esta taxa pelo botão "Nova taxa"' using errcode = '22023';
    end if;
    insert into public.company_fees (company_id, description, amount, due_date, notes)
    values (
      v_review.company_id,
      coalesce(nullif(concat_ws(' ', v_item ->> 'tax_name', v_item ->> 'fiscal_year'), ''), 'Taxa da Prefeitura'),
      (v_item ->> 'total')::numeric, (v_item ->> 'due_date')::date,
      'Importada da Prefeitura sem identificação completa do lançamento'
    );
  elsif v_review.kind in ('tributo_desconhecido', 'identificador_insuficiente') and p_action = 'ignorar' then
    v_status := 'descartada';
  elsif v_review.kind in ('sumiu_do_extrato', 'valor_alterado_apos_envio') and p_action = 'ciente' then
    null;
  else
    raise exception 'Ação inválida para este item' using errcode = '22023';
  end if;

  update public.fee_reviews
    set status = v_status, resolution = p_action, resolved_at = now(), resolved_by = auth.uid()
    where id = p_review_id
    returning * into v_review;
  return v_review;
end $$;

-- Funções expostas à equipe; auxiliares internas não podem ser chamadas pela API.
grant execute on function
  public.create_company(jsonb, text, text[], jsonb),
  public.update_company(uuid, jsonb, text, text[]),
  public.set_portal_secret(uuid, uuid, text),
  public.clear_portal_secret(uuid),
  public.request_portal_fee_jobs(uuid[], integer[]),
  public.cancel_portal_fee_batch(uuid),
  public.import_portal_fees(uuid, text, jsonb, boolean),
  public.resolve_fee_review(uuid, text)
to authenticated;

revoke execute on function
  public.set_portal_secret(uuid, uuid, text),
  public.clear_portal_secret(uuid),
  public.request_portal_fee_jobs(uuid[], integer[]),
  public.cancel_portal_fee_batch(uuid),
  public.import_portal_fees(uuid, text, jsonb, boolean),
  public.resolve_fee_review(uuid, text)
from anon, public;

revoke execute on function
  public.add_fee_review(uuid, uuid, uuid, public.fee_review_kind, text, jsonb),
  public.insert_portal_fee(uuid, jsonb)
from anon, authenticated, public;
