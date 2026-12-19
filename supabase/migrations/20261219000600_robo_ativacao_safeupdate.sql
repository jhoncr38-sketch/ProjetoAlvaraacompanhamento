-- Correção da ativação do robô: no Supabase, chamadas pela API rodam com pg_safeupdate, que recusa DELETE/UPDATE
-- sem WHERE ("DELETE requires a WHERE clause"). Ao ativar um robô novo, todas as senhas trancadas para o robô
-- anterior são descartadas: agora com "where true". O resto da função é igual ao de 20261219000500.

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
  delete from public.company_portal_secrets where true;  -- o Supabase (pg_safeupdate) recusa DELETE sem WHERE

  insert into public.portal_robots (name, public_key, token_hash, activated_by)
  values (v_name, p_public_key, p_token_hash, v_act.created_by)
  returning * into v_robot;
  update public.portal_robot_activations set used_at = now(), robot_id = v_robot.id where code_hash = v_act.code_hash;
  return jsonb_build_object('robot_id', v_robot.id, 'name', v_robot.name);
end $$;
