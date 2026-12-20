-- =====================================================================
-- 20261220000200: excluir uma empresa de vez, mesmo com histórico (pedido do usuário em 2026-12-20).
--
-- Antes: só empresa sem histórico podia ser excluída (consultas, alterações e simulações são imutáveis).
-- Agora: o administrador pode apagar a empresa e tudo dela, digitando EXCLUIR para confirmar:
--   licenças, consultas, alterações, documentos, alertas (com notas e avisos enviados), taxas, guias,
--   extratos, senha e buscas da Prefeitura, revisões e simulações feitas para a empresa.
--
-- O histórico continua imutável em todos os outros casos. A única exceção é dentro de purge_company
-- (app.company_purge = 'on', só nesta transação; ninguém liga isso de fora). A auditoria NÃO é apagada:
-- fica uma linha com quem excluiu, a razão social, o CNPJ e quanto foi apagado.
--
-- Arquivos (documentos das licenças e anexos das taxas): a função devolve os caminhos e o site apaga pelo
-- Storage. Política nova: só o administrador apaga arquivos desses dois baldes.
-- =====================================================================

-- Histórico imutável, com a única exceção da exclusão definitiva de uma empresa.
create or replace function public.forbid_history_mutation()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and tg_table_name <> 'audit_logs'
     and coalesce(current_setting('app.company_purge', true), '') = 'on' then
    return old;
  end if;
  raise exception 'Histórico imutável: % não permite %', tg_table_name, tg_op
    using errcode = '42501', hint = 'Registre uma nova consulta em vez de alterar a anterior.';
end $$;

-- Auditoria linha a linha, menos durante a exclusão definitiva (que grava uma linha de resumo).
create or replace function public.audit_row()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_row      jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_old      jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new      jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_user     uuid := auth.uid();
  v_header   text;
  v_origin   public.audit_origin;
  v_company  uuid;
  v_name     text;
  k          text;
begin
  if coalesce(current_setting('app.company_purge', true), '') = 'on' then
    return coalesce(new, old);
  end if;

  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(v_new) loop
      if (v_new -> k) is not distinct from (v_old -> k) then
        v_new := v_new - k;
        v_old := v_old - k;
      end if;
    end loop;
    v_new := v_new - 'updated_at' - 'updated_by';
    v_old := v_old - 'updated_at' - 'updated_by';
    if v_new = '{}'::jsonb then
      return new;
    end if;
  end if;

  begin
    v_header := nullif(current_setting('request.headers', true), '')::json ->> 'x-app-origin';
  exception when others then
    v_header := null;
  end;
  v_origin := case
    when v_header in ('app', 'rotina', 'integracao', 'sistema') then v_header::public.audit_origin
    when v_user is null then 'sistema'
    else 'app'
  end;

  v_company := case when tg_table_name = 'companies' then (v_row ->> 'id')::uuid else (v_row ->> 'company_id')::uuid end;
  select full_name into v_name from public.profiles where id = v_user;

  insert into public.audit_logs (user_id, user_name, action, table_name, record_id, company_id, old_values, new_values, origin)
  values (
    v_user,
    v_name,
    lower(tg_op),
    tg_table_name,
    coalesce(v_row ->> 'id', v_row ->> 'key', v_row ->> 'code'),
    v_company,
    v_old,
    v_new,
    v_origin
  );
  return coalesce(new, old);
end $$;

-- Quanto a empresa tem de histórico (mostrado antes de confirmar a exclusão).
create or replace function public.company_history_counts(p_company_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só o administrador pode excluir empresas.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.companies where id = p_company_id) then
    raise exception 'Empresa não encontrada.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'licencas', (select count(*) from public.company_licenses where company_id = p_company_id),
    'consultas', (select count(*) from public.license_consultations where company_id = p_company_id),
    'documentos', (select count(*) from public.license_documents where company_id = p_company_id),
    'alertas', (select count(*) from public.alerts where company_id = p_company_id),
    'taxas', (select count(*) from public.company_fees where company_id = p_company_id),
    'guias', (select count(*) from public.portal_guides where company_id = p_company_id),
    'extratos', (select count(*) from public.portal_statements where company_id = p_company_id),
    'simulacoes', (select count(*) from public.simulation_runs where company_id = p_company_id)
  );
end $$;

-- Exclusão definitiva. Devolve o que foi apagado e os caminhos dos arquivos para o site apagar do Storage.
create or replace function public.purge_company(p_company_id uuid, p_confirmation text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_company   public.companies;
  v_counts    jsonb;
  v_docs      text[];
  v_fee_files text[];
  v_runs      uuid[];
  v_alerts    uuid[];
begin
  if not public.is_admin() then
    raise exception 'Só o administrador pode excluir empresas.' using errcode = '42501';
  end if;
  if upper(btrim(coalesce(p_confirmation, ''))) <> 'EXCLUIR' then
    raise exception 'Para confirmar, digite EXCLUIR.' using errcode = '22023';
  end if;
  select * into v_company from public.companies where id = p_company_id for update;
  if not found then
    raise exception 'Empresa não encontrada.' using errcode = 'P0002';
  end if;

  v_counts := public.company_history_counts(p_company_id);
  select coalesce(array_agg(storage_path) filter (where storage_path is not null), '{}')
    into v_docs from public.license_documents where company_id = p_company_id;
  select coalesce(array_agg(storage_path) filter (where storage_path is not null), '{}')
    into v_fee_files from public.company_fees where company_id = p_company_id;
  select coalesce(array_agg(id), '{}') into v_runs from public.simulation_runs where company_id = p_company_id;
  select coalesce(array_agg(id), '{}') into v_alerts from public.alerts where company_id = p_company_id;

  perform set_config('app.company_purge', 'on', true);

  -- alertas (e o que aponta para eles)
  delete from public.notification_logs where alert_id = any (v_alerts);
  delete from public.alert_notes where alert_id = any (v_alerts);
  delete from public.alerts where id = any (v_alerts);
  -- documentos, alterações e consultas
  delete from public.license_documents where company_id = p_company_id;
  delete from public.license_changes where company_id = p_company_id;
  delete from public.license_consultations where company_id = p_company_id;
  -- simulações feitas para a empresa (e simulações de outros aplicadas nela)
  delete from public.simulation_applications where company_id = p_company_id or run_id = any (v_runs);
  delete from public.simulation_results where run_id = any (v_runs);
  delete from public.simulation_answers where run_id = any (v_runs);
  delete from public.simulation_cnaes where run_id = any (v_runs);
  delete from public.simulation_runs where id = any (v_runs);
  -- taxas (revisões, guias e extratos da Prefeitura saem junto com a empresa)
  delete from public.company_fees where company_id = p_company_id;
  -- a empresa (licenças, CNAEs, senha e buscas da Prefeitura saem em cascata)
  delete from public.companies where id = p_company_id;

  perform set_config('app.company_purge', 'off', true);

  insert into public.audit_logs (user_id, user_name, action, table_name, record_id, company_id, old_values, new_values, origin)
  values (
    auth.uid(),
    (select full_name from public.profiles where id = auth.uid()),
    'empresa_excluida_com_historico',
    'companies',
    p_company_id::text,
    p_company_id,
    jsonb_build_object('razao_social', v_company.legal_name, 'cnpj', v_company.cnpj, 'apagados', v_counts),
    null,
    'app'
  );

  return jsonb_build_object(
    'apagados', v_counts,
    'arquivos', jsonb_build_object('license-documents', to_jsonb(v_docs), 'fee-documents', to_jsonb(v_fee_files))
  );
end $$;

revoke execute on function public.company_history_counts(uuid) from public, anon;
revoke execute on function public.purge_company(uuid, text) from public, anon;
grant execute on function public.company_history_counts(uuid) to authenticated;
grant execute on function public.purge_company(uuid, text) to authenticated;

-- Arquivos da empresa excluída: só o administrador apaga (os demais continuam sem poder apagar arquivos).
create policy license_documents_delete_admin on storage.objects for delete to authenticated
  using (bucket_id = 'license-documents' and public.is_admin());
create policy fee_documents_delete_admin on storage.objects for delete to authenticated
  using (bucket_id = 'fee-documents' and public.is_admin());
