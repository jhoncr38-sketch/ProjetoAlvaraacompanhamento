-- Registrar a situação de uma licença no órgão confirma que ela se aplica à empresa:
-- o serviço envia applicability = 'aplicavel' quando a licença estava "em análise".
-- Sem a chave, a aplicabilidade atual é mantida (compatível com versões anteriores do sistema).
create or replace function public.record_consultation(
  p_consultation jsonb,
  p_change jsonb,
  p_license_update jsonb,
  p_alerts jsonb,
  p_document jsonb,
  p_expected_previous uuid
)
returns public.license_consultations language plpgsql security invoker set search_path = public as $$
declare
  v_license public.company_licenses;
  v_latest uuid;
  v_row public.license_consultations;
begin
  select * into v_license
  from public.company_licenses
  where id = (p_consultation ->> 'company_license_id')::uuid
  for update;
  if not found then
    raise exception 'Licença não encontrada' using errcode = 'P0002';
  end if;

  select id into v_latest
  from public.license_consultations
  where company_license_id = v_license.id and outcome = 'sucesso'
  order by consulted_at desc, created_at desc
  limit 1;

  if v_latest is distinct from p_expected_previous then
    raise exception 'CONCURRENT_UPDATE' using errcode = 'P0001', hint = 'Outra consulta desta licença foi registrada.';
  end if;

  insert into public.license_consultations (
    id, company_license_id, company_id, license_type_id, consulted_at, type, outcome, error_message, situation,
    issued_at, expires_at, provider_code, source_label, document_number, protocol_number, notes, responsible_id,
    responsible_name, previous_consultation_id, change_detected, raw_payload
  ) values (
    coalesce((p_consultation ->> 'id')::uuid, gen_random_uuid()),
    v_license.id,
    v_license.company_id,
    v_license.license_type_id,
    (p_consultation ->> 'consulted_at')::timestamptz,
    (p_consultation ->> 'type')::public.consultation_type,
    (p_consultation ->> 'outcome')::public.consultation_outcome,
    p_consultation ->> 'error_message',
    (p_consultation ->> 'situation')::public.license_situation,
    (p_consultation ->> 'issued_at')::date,
    (p_consultation ->> 'expires_at')::date,
    p_consultation ->> 'provider_code',
    p_consultation ->> 'source_label',
    p_consultation ->> 'document_number',
    p_consultation ->> 'protocol_number',
    p_consultation ->> 'notes',
    auth.uid(),
    p_consultation ->> 'responsible_name',
    v_latest,
    coalesce((p_consultation ->> 'change_detected')::boolean, false),
    p_consultation -> 'raw_payload'
  ) returning * into v_row;

  if p_change is not null and jsonb_typeof(p_change) = 'object' and v_latest is not null then
    insert into public.license_changes (id, company_license_id, company_id, consultation_id, previous_consultation_id, changes, detected_at)
    values (
      coalesce((p_change ->> 'id')::uuid, gen_random_uuid()), v_license.id, v_license.company_id, v_row.id, v_latest,
      p_change -> 'changes', v_row.consulted_at
    );
  end if;

  if p_license_update is not null and jsonb_typeof(p_license_update) = 'object' then
    update public.company_licenses set
      applicability = coalesce((p_license_update ->> 'applicability')::public.license_applicability, applicability),
      situation = (p_license_update ->> 'situation')::public.license_situation,
      expires_at = (p_license_update ->> 'expires_at')::date,
      issued_at = (p_license_update ->> 'issued_at')::date,
      document_number = p_license_update ->> 'document_number',
      protocol_number = p_license_update ->> 'protocol_number',
      provider_code = p_license_update ->> 'provider_code',
      last_consultation_id = v_row.id,
      last_checked_at = v_row.consulted_at,
      updated_by = auth.uid()
    where id = v_license.id;
  end if;

  perform public.create_alerts(p_alerts);

  if p_document is not null and jsonb_typeof(p_document) = 'object' then
    insert into public.license_documents (
      company_license_id, company_id, consultation_id, document_type, name, number, issuing_agency, issued_at,
      expires_at, storage_path, file_name, mime_type, size_bytes, uploaded_by_name
    ) values (
      v_license.id, v_license.company_id, v_row.id, p_document ->> 'document_type', p_document ->> 'name',
      p_document ->> 'number', p_document ->> 'issuing_agency', (p_document ->> 'issued_at')::date,
      (p_document ->> 'expires_at')::date, p_document ->> 'storage_path', p_document ->> 'file_name',
      p_document ->> 'mime_type', (p_document ->> 'size_bytes')::bigint, coalesce(p_document ->> 'uploaded_by_name', '')
    );
  end if;

  return v_row;
end $$;
