-- =====================================================================
-- "Atualizar extrato" também confere as taxas.
--
-- Antes de clicar em "Extrato Débito", o robô lê a lista de débitos da mesma tela (a mesma leitura da
-- "Buscar na Prefeitura") e manda junto com o PDF. O sistema concilia como numa busca completa:
--   * taxa nova entra; valor/vencimento atualizados;
--   * taxa que sumiu da lista vai para "Revisão da Prefeitura" (o cliente pode ter pago). Nunca vira "paga" sozinha.
-- Na revisão, a equipe pode marcar "Cliente pagou" (a taxa vira paga com a data de hoje) ou só "Ciente".
--
-- Compatível com o robô anterior: os parâmetros novos são opcionais (sem a lista, só o PDF é guardado).
-- =====================================================================

-- 1. Fim da tarefa de extrato, agora com a lista de débitos opcional.
drop function public.robot_finish_statement_job(text, uuid, text, text, text, text, text, jsonb);

create function public.robot_finish_statement_job(
  p_token text, p_job_id uuid, p_outcome text, p_message text, p_failed_step text,
  p_pdf_base64 text, p_file_name text, p_checks jsonb,
  p_registration text default null, p_items jsonb default null, p_complete boolean default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_robot   uuid := public.portal_robot_from_token(p_token);
  v_job     public.portal_fee_jobs;
  v_message text := nullif(left(trim(coalesce(p_message, '')), 400), '');
  v_step    text := nullif(left(trim(coalesce(p_failed_step, '')), 120), '');
  v_pdf     bytea;
  v_ok      boolean := coalesce((p_checks ->> 'ok')::boolean, false);
  v_reg     text := public.normalize_registration(p_registration);
  v_result  jsonb;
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
  elsif p_outcome not in ('falhou', 'senha_recusada', 'intervencao', 'cancelada') then
    raise exception 'Resultado inválido' using errcode = '22023';
  end if;

  -- Lista de débitos lida na tela do extrato (antes do clique): concilia as taxas como uma busca.
  -- Sem inscrição conferida não concilia (evita duplicar lançamentos). Um problema aqui nunca derruba o PDF.
  if p_items is not null and p_outcome in ('emitido', 'falhou') and v_reg <> '' then
    begin
      v_result := public.import_portal_fees(p_job_id, v_reg, p_items, coalesce(p_complete, false));
      perform set_config('app.portal_import', 'off', true);
      update public.companies set municipal_registration = v_reg where id = v_job.company_id and municipal_registration = '';
    exception when others then
      v_result := jsonb_build_object('erro', left(sqlerrm, 200));
      update public.portal_fee_jobs set result = v_result where id = p_job_id;
    end;
  end if;

  if p_outcome = 'emitido' then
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
  else -- cancelada
    update public.portal_fee_jobs set status = 'cancelada', message = 'Cancelada durante a tarefa', step = null, finished_at = now() where id = p_job_id;
    update public.portal_statements set status = 'cancelado', message = coalesce(message, 'Cancelado') where id = v_job.statement_id;
  end if;
  return coalesce(v_result, '{}'::jsonb);
end $$;

grant execute on function
  public.robot_finish_statement_job(text, uuid, text, text, text, text, text, jsonb, text, jsonb, boolean)
to anon, authenticated;
revoke execute on function
  public.robot_finish_statement_job(text, uuid, text, text, text, text, text, jsonb, text, jsonb, boolean)
from public;

-- 2. Revisão: "Cliente pagou" para a taxa que sumiu do extrato (decisão da equipe, nunca automática).
--   possivel_duplicidade: 'mesma_taxa' (liga a taxa manual ao lançamento, mantendo envio/pagamento/observações) ou 'taxa_nova'
--   tributo_desconhecido: 'importar' ou 'ignorar' · identificador_insuficiente: 'importar' (como taxa manual) ou 'ignorar'
--   sumiu_do_extrato: 'marcar_paga' (paga com a data de hoje) ou 'ciente' · valor_alterado_apos_envio: 'ciente'
create or replace function public.resolve_fee_review(p_review_id uuid, p_action text)
returns public.fee_reviews language plpgsql security definer set search_path = public as $$
declare
  v_review public.fee_reviews;
  v_item   jsonb;
  v_status public.fee_review_status := 'resolvida';
  v_today  date := (now() at time zone 'America/Sao_Paulo')::date;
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
  elsif v_review.kind = 'sumiu_do_extrato' and p_action = 'marcar_paga' then
    update public.company_fees
      set status = 'paga', paid_at = greatest(v_today, coalesce(sent_at, v_today))
      where id = v_review.fee_id and status <> 'paga';
  elsif v_review.kind in ('sumiu_do_extrato', 'valor_alterado_apos_envio') and p_action = 'ciente' then
    null;
  else
    raise exception 'Ação inválida para este item' using errcode = '22023';
  end if;
  perform set_config('app.portal_import', 'off', true);

  update public.fee_reviews
    set status = v_status, resolution = p_action, resolved_at = now(), resolved_by = auth.uid()
    where id = p_review_id
    returning * into v_review;
  return v_review;
end $$;
