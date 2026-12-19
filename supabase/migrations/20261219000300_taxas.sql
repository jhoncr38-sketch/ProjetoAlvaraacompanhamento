-- =====================================================================
-- Taxas das empresas: controle de envio da guia ao cliente e de pagamento.
-- "Vencida" não é gravada: é calculada no sistema (não paga e vencimento já passou).
-- Guias em armazenamento privado, caminho {company_id}/{uuid}-{arquivo}; arquivos são preservados.
-- =====================================================================

create type public.fee_status as enum ('a_enviar', 'enviada', 'paga');

create table public.company_fees (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references public.companies (id) on delete restrict,
  company_license_id  uuid references public.company_licenses (id) on delete set null,
  description         text not null check (length(trim(description)) > 0),
  amount              numeric(12, 2) check (amount is null or amount >= 0),
  due_date            date not null,
  status              public.fee_status not null default 'a_enviar',
  sent_at             date,
  paid_at             date,
  notes               text,
  storage_path        text,
  file_name           text,
  mime_type           text,
  size_bytes          bigint,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  created_by          uuid default auth.uid() references public.profiles (id) on delete set null,
  check (status <> 'enviada' or sent_at is not null),
  check (status <> 'paga' or paid_at is not null),
  check (sent_at is null or paid_at is null or paid_at >= sent_at)
);
create index company_fees_company_idx on public.company_fees (company_id, due_date);
create index company_fees_open_idx on public.company_fees (due_date) where status <> 'paga';

-- A licença escolhida precisa ser da mesma empresa.
create or replace function public.check_fee_license()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.company_license_id is not null and not exists (
    select 1 from public.company_licenses where id = new.company_license_id and company_id = new.company_id
  ) then
    raise exception 'A licença escolhida não é desta empresa' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger company_fees_check_license before insert or update on public.company_fees
  for each row execute function public.check_fee_license();

create trigger company_fees_updated_at before update on public.company_fees
  for each row execute function public.set_updated_at();

create trigger company_fees_audit after insert or update or delete on public.company_fees
  for each row execute function public.audit_row();

-- Acesso: qualquer membro ativo lê; a equipe (administrador, contador, colaborador) cadastra, altera e exclui.
alter table public.company_fees enable row level security;
create policy company_fees_select_members on public.company_fees for select to authenticated using (public.is_member());
create policy company_fees_insert_staff on public.company_fees for insert to authenticated with check (public.is_staff());
create policy company_fees_update_staff on public.company_fees for update to authenticated using (public.is_staff()) with check (public.is_staff());
create policy company_fees_delete_staff on public.company_fees for delete to authenticated using (public.is_staff());

-- Guias: armazenamento privado. Sem UPDATE/DELETE: arquivos enviados são preservados.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('fee-documents', 'fee-documents', false, 20971520, array['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

create policy fee_documents_read on storage.objects for select to authenticated
  using (bucket_id = 'fee-documents' and public.is_member());

create policy fee_documents_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'fee-documents' and public.is_staff());
