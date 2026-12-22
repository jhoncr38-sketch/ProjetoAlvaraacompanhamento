/**
 * Valida as migrations do Supabase num PostgreSQL em memória (PGlite), sem Docker.
 * Cria stubs mínimos de `auth` e `storage`, aplica migrations + seed e testa RLS,
 * imutabilidade do histórico, concorrência, deduplicação de alertas, auditoria, busca e as
 * regras, o versionamento, a base legal (anexos, alterações, importação revisada) e o histórico da
 * Simulação de Licenciamento.
 * Uso: npm run db:validate
 */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'

const root = fileURLToPath(new URL('..', import.meta.url))
const db = await PGlite.create({ extensions: { pg_trgm, btree_gist } })

let failures = 0
const ok = (msg) => console.log(`  ✓ ${msg}`)
const fail = (msg, err) => {
  failures += 1
  console.log(`  ✗ ${msg}${err ? `\n      ${err.message ?? err}` : ''}`)
}
async function expectOk(msg, fn) {
  try {
    await fn()
    ok(msg)
  } catch (err) {
    fail(msg, err)
  }
}
async function expectError(msg, fn, pattern) {
  try {
    await fn()
    fail(`${msg} (deveria falhar)`)
  } catch (err) {
    if (pattern && !pattern.test(err.message)) fail(`${msg} (erro inesperado)`, err)
    else ok(msg)
  }
}
async function expectErrorInline(fn, pattern) {
  let error
  try {
    await fn()
  } catch (e) {
    error = e
  }
  if (!error || !pattern.test(error.message)) throw new Error(`esperava erro ${pattern}, veio ${error?.message ?? 'nenhum'}`)
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

// --- stubs do Supabase -------------------------------------------------
await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`)

// --- migrations + seed -----------------------------------------------
console.log('Migrations')
const dir = join(root, 'supabase', 'migrations')
for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  await expectOk(file, () => db.exec(readFileSync(join(dir, file), 'utf8')))
}
await expectOk('seed.sql', () => db.exec(readFileSync(join(root, 'supabase', 'seed.sql'), 'utf8')))
if (failures) {
  console.log(`\n${failures} falha(s) ao aplicar migrations.`)
  process.exit(1)
}

// No Supabase, o que roda pela API passa pelo pg_safeupdate: DELETE/UPDATE sem WHERE é recusado ("DELETE requires
// a WHERE clause"). O PGlite não tem essa extensão, então a versão final de cada função é conferida aqui.
console.log('\nFunções sem DELETE/UPDATE sem WHERE (pg_safeupdate do Supabase)')
{
  const { rows: fns } = await db.query(`
    select p.proname, p.prosrc from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    join pg_language l on l.oid = p.prolang
    where n.nspname = 'public' and l.lanname in ('plpgsql', 'sql')`)
  const offenders = []
  for (const { proname, prosrc } of fns) {
    const code = prosrc.replace(/--[^\n]*/g, ' ').replace(/'(?:[^']|'')*'/g, "''")
    for (const chunk of code.split(';')) {
      const m = chunk.match(/\b(delete\s+from\s+[\w."]+|update\s+[\w."]+\s+set)\b/i)
      if (m && !/\bwhere\b/i.test(chunk.slice(m.index))) offenders.push(`${proname}: ${m[0].replace(/\s+/g, ' ')}`)
    }
  }
  if (offenders.length) {
    for (const o of offenders) console.log(`  ✗ ${o} sem WHERE`)
    failures += offenders.length
    console.log(`\n${failures} falha(s): use um WHERE (ex.: "where true") nessas instruções.`)
    process.exit(1)
  }
  console.log(`  ✓ ${fns.length} funções conferidas`)
}

const one = async (sql, params) => (await db.query(sql, params)).rows[0]
const count = async (sql, params) => Number(Object.values(await one(sql, params))[0])

console.log('\nCatálogo')
await expectOk('9 setores, 14 licenças, 11 fontes pendentes, 30 CNAEs, 5 configurações', async () => {
  assert((await count('select count(*) from public.sectors')) === 9, 'setores')
  assert((await count('select count(*) from public.license_types')) === 14, 'licenças')
  assert((await count("select count(*) from public.integration_providers where status = 'pendente'")) === 11, 'fontes')
  assert((await count('select count(*) from public.cnaes')) === 30, 'cnaes')
  assert((await count('select count(*) from public.system_settings')) === 5, 'configurações')
})

// --- usuários ----------------------------------------------------------
const ADMIN = '00000000-0000-4000-8000-000000000001'
const COLAB = '00000000-0000-4000-8000-000000000002'
const READER = '00000000-0000-4000-8000-000000000003'
await db.exec(`
  insert into auth.users (id, email, raw_user_meta_data) values
    ('${ADMIN}', 'admin@exemplo.com.br', '{"full_name":"Admin Teste"}'),
    ('${COLAB}', 'colab@exemplo.com.br', '{"full_name":"Colaborador Teste"}'),
    ('${READER}', 'leitor@exemplo.com.br', '{}');
`)

async function as(userId, fn) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId}', false);`)
  try {
    return await fn()
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`)
  }
}

console.log('\nPerfis')
await expectOk('novo usuário entra como "consulta"', async () => {
  assert((await one('select role from public.profiles where id = $1', [READER])).role === 'consulta', 'perfil')
})
await expectOk('primeiro administrador definido via SQL (sem usuário logado)', async () => {
  await db.exec(`update public.profiles set role = 'administrador' where id = '${ADMIN}'`)
  await db.exec(`update public.profiles set role = 'colaborador' where id = '${COLAB}'`)
})
await expectError('colaborador não altera o próprio perfil', () => as(COLAB, () => db.exec(`update public.profiles set role = 'administrador' where id = '${COLAB}'`)), /próprio perfil/)
await expectOk('colaborador não altera perfil de outro', async () => {
  await as(COLAB, () => db.exec(`update public.profiles set role = 'administrador' where id = '${READER}'`)).catch(() => undefined)
  assert((await one('select role from public.profiles where id = $1', [READER])).role === 'consulta', 'perfil alterado')
})

const sector = (await one("select id from public.sectors where slug = 'restaurante-padaria'")).id
const alvara = (await one("select id from public.license_types where code = 'alvara'")).id
const bombeiros = (await one("select id from public.license_types where code = 'bombeiros'")).id

console.log('\nRLS')
await expectError('perfil Consulta não cadastra empresa', () =>
  as(READER, () =>
    db.query(`select public.create_company($1::jsonb, '5611201', '{}', '[]'::jsonb)`, [
      JSON.stringify({ legal_name: 'Teste LTDA', cnpj: '11222333000181', sector_id: sector, city: 'Teresina', state: 'PI' }),
    ]),
  ),
  /row-level security/,
)

let companyId
await expectOk('colaborador cadastra empresa com CNAEs e licenças (transação única)', async () => {
  const row = await as(COLAB, () =>
    one(`select * from public.create_company($1::jsonb, '5611201', '{5611203}', $2::jsonb)`, [
      JSON.stringify({ legal_name: 'Padaria Teste LTDA', cnpj: '11222333000181', sector_id: sector, city: 'Teresina', state: 'PI' }),
      JSON.stringify([
        { license_type_id: alvara, applicability: 'aplicavel', provider_code: 'slic' },
        { license_type_id: bombeiros, applicability: 'aplicavel', provider_code: 'cbmepi' },
      ]),
    ]),
  )
  companyId = row.id
  assert((await count('select count(*) from public.company_licenses where company_id = $1', [companyId])) === 2, 'licenças')
  assert((await count('select count(*) from public.company_cnaes where company_id = $1 and is_primary', [companyId])) === 1, 'cnae principal')
})

await expectError('CNPJ duplicado é recusado', () =>
  as(COLAB, () =>
    db.query(`select public.create_company($1::jsonb, null, '{}', '[]'::jsonb)`, [
      JSON.stringify({ legal_name: 'Outra LTDA', cnpj: '11222333000181', sector_id: sector, city: 'Teresina', state: 'PI' }),
    ]),
  ),
  /duplicate key|unique/,
)

await expectOk('colaborador não altera configurações críticas (RLS filtra)', async () => {
  await as(COLAB, () => db.exec(`update public.system_settings set value = '{}' where key = 'expiration_thresholds'`))
  const v = (await one("select value from public.system_settings where key = 'expiration_thresholds'")).value
  assert(v.preventiveDays === 60, 'valor alterado indevidamente')
})
await expectOk('administrador altera configurações', async () => {
  await as(ADMIN, () => db.exec(`update public.system_settings set value = jsonb_set(value, '{criticalDays}', '5') where key = 'expiration_thresholds'`))
  const v = (await one("select value from public.system_settings where key = 'expiration_thresholds'")).value
  assert(v.criticalDays === 5, 'não alterou')
})

console.log('\nHistórico de consultas')
const license = (await one('select id from public.company_licenses where company_id = $1 and license_type_id = $2', [companyId, bombeiros])).id
const consultation = (id, situation, expires, changed = false) =>
  JSON.stringify({
    id,
    company_license_id: license,
    consulted_at: new Date().toISOString(),
    type: 'manual',
    outcome: 'sucesso',
    situation,
    expires_at: expires,
    provider_code: 'cbmepi',
    source_label: 'CBMEPI',
    responsible_name: 'Colaborador Teste',
    change_detected: changed,
  })
const update = (situation, expires) =>
  JSON.stringify({ situation, expires_at: expires, issued_at: null, document_number: 'CBM-1', protocol_number: null, provider_code: 'cbmepi' })
const C1 = '10000000-0000-4000-8000-000000000001'
const C2 = '10000000-0000-4000-8000-000000000002'
const CH = '20000000-0000-4000-8000-000000000001'

await expectOk('primeira consulta grava histórico e atualiza a licença', async () => {
  await as(COLAB, () =>
    db.query('select public.record_consultation($1::jsonb, null, $2::jsonb, $3::jsonb, null, null)', [consultation(C1, 'regular', '2026-11-20'), update('regular', '2026-11-20'), '[]']),
  )
  const l = await one('select situation, expires_at::text, last_consultation_id from public.company_licenses where id = $1', [license])
  assert(l.situation === 'regular' && l.expires_at === '2026-11-20' && l.last_consultation_id === C1, JSON.stringify(l))
})

await expectOk('nova consulta com alteração: registro novo + alteração + alerta', async () => {
  const change = JSON.stringify({ id: CH, changes: [{ field: 'situation', previous: 'regular', current: 'vencida' }] })
  const alerts = JSON.stringify([
    { company_id: companyId, company_license_id: license, category: 'alteracao_detectada', priority: 'alta', title: 'Alteração detectada — Bombeiros', message: 'Regular → Vencida', consultation_id: C2, change_id: CH },
  ])
  await as(COLAB, () =>
    db.query('select public.record_consultation($1::jsonb, $2::jsonb, $3::jsonb, $4::jsonb, null, $5)', [consultation(C2, 'vencida', '2026-11-20', true), change, update('vencida', '2026-11-20'), alerts, C1]),
  )
  assert((await count('select count(*) from public.license_consultations where company_license_id = $1', [license])) === 2, 'histórico')
  assert((await one('select previous_consultation_id from public.license_consultations where id = $1', [C2])).previous_consultation_id === C1, 'anterior')
  assert((await count('select count(*) from public.license_changes where consultation_id = $1', [C2])) === 1, 'alteração')
  assert((await count("select count(*) from public.alerts where change_id = $1", [CH])) === 1, 'alerta')
  assert((await one('select situation from public.license_consultations where id = $1', [C1])).situation === 'regular', 'anterior preservado')
})

await expectError('gravação concorrente é recusada', () =>
  as(COLAB, () => db.query('select public.record_consultation($1::jsonb, null, null, null, null, $2)', [consultation(crypto.randomUUID(), 'regular', '2027-01-01'), C1])),
  /CONCURRENT_UPDATE/,
)

await expectOk('registrar a situação confirma a licença com aplicabilidade em análise', async () => {
  const C3 = '10000000-0000-4000-8000-000000000003'
  await db.exec(`update public.company_licenses set applicability = 'em_analise' where id = '${license}'`)
  const upd = JSON.stringify({ ...JSON.parse(update('vencida', '2026-11-20')), applicability: 'aplicavel' })
  await as(COLAB, () =>
    db.query('select public.record_consultation($1::jsonb, null, $2::jsonb, $3::jsonb, null, $4)', [consultation(C3, 'vencida', '2026-11-20'), upd, '[]', C2]),
  )
  const l = await one('select applicability, situation from public.company_licenses where id = $1', [license])
  assert(l.applicability === 'aplicavel' && l.situation === 'vencida', JSON.stringify(l))
})

await expectOk('equipe não consegue editar consulta antiga (RLS)', async () => {
  await as(COLAB, () => db.exec(`update public.license_consultations set situation = 'regular' where id = '${C2}'`))
  assert((await one('select situation from public.license_consultations where id = $1', [C2])).situation === 'vencida', 'alterou')
})
await expectError('nem o dono do banco altera o histórico (trigger)', () => db.exec(`delete from public.license_consultations where id = '${C1}'`), /Histórico imutável/)

console.log('\nTaxas')
const FEE = '30000000-0000-4000-8000-000000000001'
await expectOk('equipe cadastra taxa ligada a uma licença e marca como enviada e paga (com auditoria)', async () => {
  await as(COLAB, () =>
    db.query(
      "insert into public.company_fees (id, company_id, company_license_id, description, amount, due_date) values ($1, $2, $3, 'Taxa dos Bombeiros', 186.90, '2027-01-10')",
      [FEE, companyId, license],
    ),
  )
  await as(COLAB, () => db.exec(`update public.company_fees set status = 'enviada', sent_at = '2026-12-19' where id = '${FEE}'`))
  await as(COLAB, () => db.exec(`update public.company_fees set status = 'paga', paid_at = '2026-12-20' where id = '${FEE}'`))
  const f = await one('select status, amount::text, created_by from public.company_fees where id = $1', [FEE])
  assert(f.status === 'paga' && f.amount === '186.90' && f.created_by === COLAB, JSON.stringify(f))
  assert((await count("select count(*) from public.audit_logs where table_name = 'company_fees' and record_id = $1", [FEE])) === 3, 'auditoria')
})
await expectError('taxa "enviada" exige a data de envio', () =>
  as(COLAB, () => db.exec(`insert into public.company_fees (company_id, description, due_date, status) values ('${companyId}', 'X', '2027-01-10', 'enviada')`)),
  /check/,
)
await expectError('licença de outra empresa é recusada', async () => {
  const other = await as(COLAB, () => one("insert into public.companies (legal_name, cnpj, sector_id, city, state) values ('Outra Empresa', '00000000000191', (select id from public.sectors limit 1), 'Teresina', 'PI') returning id"))
  await as(COLAB, () => db.query("insert into public.company_fees (company_id, company_license_id, description, due_date) values ($1, $2, 'X', '2027-01-10')", [other.id, license]))
}, /não é desta empresa/)
await expectError('perfil Consulta não cadastra taxa', () =>
  as(READER, () => db.exec(`insert into public.company_fees (company_id, description, due_date) values ('${companyId}', 'X', '2027-01-10')`)),
  /row-level security/,
)
await expectOk('perfil Consulta lê as taxas', async () => {
  assert((await as(READER, () => count('select count(*) from public.company_fees'))) >= 1, 'não leu')
})
await expectOk('perfil Consulta não exclui taxa (nada acontece)', async () => {
  await as(READER, () => db.exec(`delete from public.company_fees where id = '${FEE}'`))
  assert((await count('select count(*) from public.company_fees where id = $1', [FEE])) === 1, 'excluiu')
})
await expectError('empresa com taxa não pode ser excluída', () => db.exec(`delete from public.companies where id = '${companyId}'`), /foreign key|violates/)

console.log('\nTaxas da Prefeitura (busca no extrato)')
// Chave pública fictícia (só o formato importa aqui) e senha "trancada" fictícia em base64 (344 caracteres = RSA-2048).
const PUBLIC_JWK = { kty: 'RSA', n: 'x'.repeat(342), e: 'AQAB', alg: 'RSA-OAEP-256' }
const SEALED = 'A'.repeat(340) + 'AA=='
const REG = '001.234-5'
let robotId
let keyId
await expectOk('inscrição municipal: sem pontuação, zeros preservados; sem a chave, a inscrição é mantida', async () => {
  await as(COLAB, () =>
    db.query(
      `select public.update_company(c.id, to_jsonb(c) || '{"municipal_registration":"001.234-5"}'::jsonb, '5611201', '{}') from public.companies c where c.id = $1`,
      [companyId],
    ),
  )
  assert((await one('select municipal_registration from public.companies where id = $1', [companyId])).municipal_registration === '0012345', 'normalização')
  await as(COLAB, () =>
    db.query(`select public.update_company(c.id, to_jsonb(c) - 'municipal_registration', '5611201', '{}') from public.companies c where c.id = $1`, [companyId]),
  )
  assert((await one('select municipal_registration from public.companies where id = $1', [companyId])).municipal_registration === '0012345', 'apagou')
})
const TOKEN = 'token-ficticio-do-robo-' + 'x'.repeat(40)
const sha256hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
async function asAnon(fn) {
  await db.exec("set role anon; select set_config('request.jwt.claim.sub', '', false);")
  try {
    return await fn()
  } finally {
    await db.exec('reset role;')
  }
}
const robot = (sql, params) => asAnon(() => one(sql, params))
const newActivation = async () => (await as(ADMIN, () => one('select public.create_portal_robot_activation() as a'))).a
const claim = async () => (await robot('select public.robot_claim_portal_job($1) as j', [TOKEN])).j

await expectError('só o administrador gera o código de ativação do robô', () => as(COLAB, () => db.query('select public.create_portal_robot_activation()')), /administrador/)
await expectError('robô com chave PRIVADA é recusado na ativação', async () => {
  const { code } = await newActivation()
  await robot('select public.activate_portal_robot($1, $2, $3::jsonb, $4) as r', [code, 'Robô', JSON.stringify({ ...PUBLIC_JWK, d: 'segredo' }), sha256hex(TOKEN)])
}, /check/)
await expectOk('robô se ativa com o código (uma vez só) e se apresenta com o token', async () => {
  const act = await newActivation()
  assert(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(act.code), act.code)
  const r = (await robot('select public.activate_portal_robot($1, $2, $3::jsonb, $4) as r', [act.code.toLowerCase().replace('-', ' '), 'Robô do escritório', JSON.stringify(PUBLIC_JWK), sha256hex(TOKEN)])).r
  robotId = r.robot_id
  let reused = false
  await robot('select public.activate_portal_robot($1, $2, $3::jsonb, $4) as r', [act.code, 'Outro', JSON.stringify(PUBLIC_JWK), sha256hex('outro')]).catch((e) => {
    reused = /inválido ou vencido/.test(e.message)
  })
  assert(reused, 'código usado duas vezes')
  const hello = (await robot('select public.robot_hello($1) as h', [TOKEN])).h
  assert(hello.robot_id === robotId && hello.tax_names.includes('TLFF'), JSON.stringify(hello))
  const seen = await as(ADMIN, () => one('select name, active, last_seen_at, key_id from public.portal_robots where id = $1', [robotId]))
  assert(seen.active && seen.name === 'Robô do escritório' && seen.last_seen_at, JSON.stringify(seen))
  // Primeiro computador: a chave própria dele vira a chave das senhas do escritório.
  keyId = (await as(ADMIN, () => one('select id, public_key from public.portal_secret_keys where active'))).id
  assert(seen.key_id === keyId && hello.key_ready === true && hello.key_id === keyId && hello.key.n === PUBLIC_JWK.n, JSON.stringify({ seen, hello }))
})
await expectError('o hash do token não sai pela API', () => as(ADMIN, () => db.query('select token_hash from public.portal_robots')), /permission denied/)
await expectError('robô não é cadastrado por fora da ativação', () =>
  as(ADMIN, () => db.query('insert into public.portal_robots (name, public_key) values ($1, $2::jsonb)', ['X', JSON.stringify(PUBLIC_JWK)])),
  /permission denied/,
)
await expectError('token errado não fala com o banco', () => robot('select public.robot_hello($1) as h', ['token-errado']), /não autorizado/)
await expectOk('administrador guarda a senha trancada (status "pronta", com auditoria)', async () => {
  const row = await as(ADMIN, () => one('select (public.set_portal_secret($1, $2, $3)).*', [companyId, keyId, SEALED]))
  assert(row.status === 'pronta' && row.secret_set_by === ADMIN, JSON.stringify(row))
  const log = await one("select new_values from public.audit_logs where table_name = 'company_portal_access' order by occurred_at desc limit 1")
  assert(!JSON.stringify(log.new_values).includes(SEALED), 'senha trancada na auditoria')
})
await expectError('colaborador não configura a senha', () => as(COLAB, () => db.query('select public.set_portal_secret($1, $2, $3)', [companyId, keyId, SEALED])), /administrador/)
await expectError('ninguém lê a senha trancada pela API', () => as(ADMIN, () => db.query('select sealed_secret from public.company_portal_secrets')), /permission denied/)
await expectError('busca exige a senha da Prefeitura configurada', async () => {
  const other = await one("select id from public.companies where cnpj = '00000000000191'")
  await as(COLAB, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${other.id}}`]))
}, /não tem a senha/)
await expectError('perfil Consulta não pede busca', () => as(READER, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${companyId}}`])), /não permite/)

async function startJob(years) {
  const batch = (await as(COLAB, () => one('select public.request_portal_fee_jobs($1::uuid[], $2::integer[]) as b', [`{${companyId}}`, years ? `{${years.join(',')}}` : null]))).b
  const claimed = await claim()
  assert(claimed?.sealed_secret === SEALED && claimed.cnpj && claimed.municipal_registration === '0012345', JSON.stringify(claimed))
  return { batch, job: claimed.job_id }
}
async function importItems(job, items, complete = true) {
  const r = await robot('select public.robot_finish_portal_job($1, $2, $3, null, null, $4, $5::jsonb, $6) as r', [TOKEN, job, 'concluida', REG, JSON.stringify(items), complete])
  return r.r
}
const LIC_3 = { tax_name: 'TAXA LICENCA OPERACAO', fiscal_year: 2026, installment: '3', entry_code: '0004471', due_date: '2026-09-10', launched_amount: 520.0, updated_amount: 560.12, charges_amount: 41.38, total: 601.5, days_overdue: 100, municipal_status: 'ABERTO' }
const TLFF_1 = { tax_name: 'TLFF', fiscal_year: 2026, installment: '1', entry_code: '0009102', due_date: '2026-03-10', launched_amount: 130.0, updated_amount: 139.4, charges_amount: 9.41, total: 148.81, days_overdue: 284, municipal_status: 'ABERTO' }
const LIC_4_2027 = { tax_name: 'TAXA LICENCA OPERACAO', fiscal_year: 2027, installment: '4', entry_code: '0004472', due_date: '2027-01-10', total: 520.0 }
const portalFees = () => db.query("select * from public.company_fees where company_id = $1 and origin = 'prefeitura' order by due_date", [companyId]).then((r) => r.rows)

await expectOk('uma busca ativa por empresa; cancelar o lote tira da fila', async () => {
  const { batch } = await (async () => {
    const b = (await as(COLAB, () => one('select public.request_portal_fee_jobs($1::uuid[], null) as b', [`{${companyId}}`]))).b
    return { batch: b }
  })()
  let blocked = false
  await as(COLAB, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${companyId}}`])).catch((e) => {
    blocked = /em andamento/.test(e.message)
  })
  assert(blocked, 'permitiu duas buscas')
  assert((await as(COLAB, () => one('select public.cancel_portal_fee_batch($1) as n', [batch]))).n === 1, 'cancelou')
  assert((await one('select status from public.portal_fee_jobs where batch_id = $1', [batch])).status === 'cancelada', 'status')
})
await expectOk('gravação: exercício 2026 importa as 2 taxas (R$ 601,50 + R$ 148,81 = R$ 750,31); 2027 fica fora', async () => {
  const { job } = await startJob([2026])
  const r = await importItems(job, [LIC_3, TLFF_1, LIC_4_2027])
  assert(r.incluidas === 2 && r.fora_do_filtro === 1 && r.revisao === 0, JSON.stringify(r))
  const fees = await portalFees()
  assert(fees.length === 2, 'quantidade')
  assert(fees.reduce((s, f) => s + Number(f.amount), 0).toFixed(2) === '750.31', 'soma')
  assert(fees[0].description === 'TLFF 2026 · parcela 1' && fees[1].description === 'TAXA LICENCA OPERACAO 2026 · parcela 3', fees.map((f) => f.description).join())
  assert(fees.every((f) => f.status === 'a_enviar' && f.municipal_registration === '0012345' && f.entry_code.startsWith('000')), 'campos')
  assert((await one('select municipal_registration from public.portal_fee_jobs where id = $1', [job])).municipal_registration === '0012345', 'inscrição na busca')
})
await expectOk('repetir a busca não duplica: continuam 2 lançamentos de 2026', async () => {
  const { job } = await startJob([2026])
  const r = await importItems(job, [LIC_3, TLFF_1, LIC_4_2027])
  assert(r.incluidas === 0 && r.mantidas === 2 && r.atualizadas === 0, JSON.stringify(r))
  assert((await portalFees()).length === 2, 'duplicou')
})
await expectOk('envio e pagamento continuam editáveis; valor, vencimento e descrição da Prefeitura não', async () => {
  const tlff = (await portalFees())[0]
  await as(COLAB, () => db.query("update public.company_fees set status = 'enviada', sent_at = '2026-12-19', amount = 1, description = 'X', notes = 'pelo WhatsApp' where id = $1", [tlff.id]))
  const f = await one('select status, sent_at::text, amount::text, description, notes from public.company_fees where id = $1', [tlff.id])
  assert(f.status === 'enviada' && f.notes === 'pelo WhatsApp' && f.amount === '148.81' && f.description === 'TLFF 2026 · parcela 1', JSON.stringify(f))
})
await expectError('taxa "da Prefeitura" não entra por fora da busca', () =>
  as(COLAB, () => db.query("insert into public.company_fees (company_id, description, due_date, origin, tax_name, fiscal_year, installment, entry_code) values ($1, 'X', '2027-01-10', 'prefeitura', 'TLFF', 2026, '9', '1')", [companyId])),
  /só entram pela busca/,
)
await expectError('ninguém da equipe importa extrato direto (só o robô)', () =>
  as(ADMIN, () => db.query('select public.import_portal_fees($1, $2, $3::jsonb, true)', ['00000000-0000-0000-0000-000000000000', REG, '[]'])),
  /permission denied/,
)
await expectOk('consulta incompleta não aponta taxa sumida', async () => {
  const { job } = await startJob([2026])
  const r = await importItems(job, [], false)
  assert(r.revisao === 0 && r.lidas === 0 && r.completa === false, JSON.stringify(r))
})
await expectOk('valor mudou depois do envio e taxa sumiu do extrato: as duas vão para revisão, nada vira "paga"', async () => {
  const { job } = await startJob([2026])
  const r = await importItems(job, [{ ...TLFF_1, updated_amount: 142.5, charges_amount: 9.5, total: 152 }])
  assert(r.atualizadas === 1 && r.revisao === 2, JSON.stringify(r))
  const fees = await portalFees()
  assert(fees.length === 2 && fees.every((f) => f.status !== 'paga'), 'marcou paga ou excluiu')
  assert(fees[0].amount === '152.00' && fees[0].status === 'enviada', JSON.stringify(fees[0]))
  const kinds = (await db.query("select kind from public.fee_reviews where company_id = $1 and status = 'pendente' order by kind", [companyId])).rows.map((x) => x.kind)
  assert(kinds.join() === 'sumiu_do_extrato,valor_alterado_apos_envio', kinds.join())
})
await expectOk('tributo desconhecido, identificação incompleta e possível duplicidade com taxa manual vão para revisão', async () => {
  await as(COLAB, () => db.query("insert into public.company_fees (company_id, description, amount, due_date, status, sent_at, notes) values ($1, 'TLFF 2ª parcela', 99.90, '2026-08-10', 'enviada', '2026-07-30', 'manual')", [companyId]))
  const { job } = await startJob([2026])
  const r = await importItems(job, [
    { ...TLFF_1, total: 152 },
    { tax_name: 'TAXA DE PUBLICIDADE', fiscal_year: 2026, installment: '1', entry_code: '0007000', due_date: '2026-05-10', total: 80 },
    { tax_name: 'TLFF', fiscal_year: 2026, installment: '2', entry_code: '0009103', due_date: '2026-08-10', total: 99.9 },
    { tax_name: 'TLFF', fiscal_year: 2026, due_date: '2026-11-10', total: 60 },
  ])
  assert(r.revisao === 4 && r.incluidas === 0, JSON.stringify(r)) // 3 novos + a taxa que continua sumida
  assert((await portalFees()).length === 2, 'importou sem revisão')
})
await expectError('perfil Consulta não resolve revisão', async () => {
  const rv = await one("select id from public.fee_reviews where kind = 'tributo_desconhecido'")
  await as(READER, () => db.query('select public.resolve_fee_review($1, $2)', [rv.id, 'ignorar']))
}, /não permite/)
await expectOk('"mesma taxa" liga a taxa manual ao lançamento, preservando envio e observações; ignorado não volta', async () => {
  const dup = await one("select id, fee_id from public.fee_reviews where kind = 'possivel_duplicidade'")
  await as(COLAB, () => db.query('select public.resolve_fee_review($1, $2)', [dup.id, 'mesma_taxa']))
  const f = await one('select origin, entry_code, status, notes, description from public.company_fees where id = $1', [dup.fee_id])
  assert(f.origin === 'prefeitura' && f.entry_code === '0009103' && f.status === 'enviada' && f.notes === 'manual' && f.description === 'TLFF 2ª parcela', JSON.stringify(f))
  const unknown = await one("select id from public.fee_reviews where kind = 'tributo_desconhecido'")
  await as(COLAB, () => db.query('select public.resolve_fee_review($1, $2)', [unknown.id, 'ignorar']))
  let again = false
  await as(COLAB, () => db.query('select public.resolve_fee_review($1, $2)', [unknown.id, 'ignorar'])).catch(() => {
    again = true
  })
  assert(again, 'revisou duas vezes')
  const { job } = await startJob([2026])
  const r = await importItems(job, [
    { ...TLFF_1, total: 152 },
    { tax_name: 'TAXA DE PUBLICIDADE', fiscal_year: 2026, installment: '1', entry_code: '0007000', due_date: '2026-05-10', total: 80 },
    { tax_name: 'TLFF', fiscal_year: 2026, installment: '2', entry_code: '0009103', due_date: '2026-08-10', total: 99.9 },
  ], false)
  assert(r.incluidas === 0 && r.mantidas === 3, JSON.stringify(r))
  assert((await count("select count(*) from public.fee_reviews where kind = 'tributo_desconhecido'")) === 1, 'voltou para a revisão')
})
await expectOk('busca concluída: acesso fica "pronto" com a data da última busca certa', async () => {
  const acc = await one('select status, last_success_at from public.company_portal_access where company_id = $1', [companyId])
  assert(acc.status === 'pronta' && acc.last_success_at, JSON.stringify(acc))
})
await expectOk('etapa: o robô informa onde está e fica sabendo do cancelamento', async () => {
  const batch = (await as(COLAB, () => one('select public.request_portal_fee_jobs($1::uuid[], null) as b', [`{${companyId}}`]))).b
  const j = await claim()
  assert((await robot('select public.robot_portal_job_step($1, $2, $3) as c', [TOKEN, j.job_id, 'Lendo o extrato (Extrato/Guia)'])).c === false, 'cancelamento falso')
  assert((await one('select step from public.portal_fee_jobs where id = $1', [j.job_id])).step === 'Lendo o extrato (Extrato/Guia)', 'etapa')
  await as(COLAB, () => db.query('select public.cancel_portal_fee_batch($1)', [batch]))
  assert((await robot('select public.robot_portal_job_step($1, $2, $3) as c', [TOKEN, j.job_id, 'Importando as taxas'])).c === true, 'não viu o cancelamento')
  await robot("select public.robot_finish_portal_job($1, $2, 'cancelada', null, null, null, null, null) as r", [TOKEN, j.job_id])
  assert((await one('select status from public.portal_fee_jobs where id = $1', [j.job_id])).status === 'cancelada', 'status')
})
await expectOk('fila vazia: o robô não recebe nada', async () => {
  assert((await claim()) === null, 'pegou algo')
})
await expectError('robô não mexe em busca que já terminou', async () => {
  const done = await one("select id from public.portal_fee_jobs where status = 'concluida' limit 1")
  await robot("select public.robot_finish_portal_job($1, $2, 'falhou', 'x', null, null, null, null) as r", [TOKEN, done.id])
}, /não está com este robô/)
await expectOk('programa fechado no meio: a busca vira falha quando o robô volta', async () => {
  await as(COLAB, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${companyId}}`]))
  const j = await claim()
  assert((await claim()) === null, 'pegou outra')
  const row = await one('select status, message, failed_step from public.portal_fee_jobs where id = $1', [j.job_id])
  assert(row.status === 'falhou' && /fechado durante a tarefa/.test(row.message) && row.failed_step === 'Abrindo o portal da Prefeitura', JSON.stringify(row))
})
await expectOk('senha recusada: a busca falha, o acesso fica "senha recusada" e nova busca espera a troca da senha', async () => {
  await as(COLAB, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${companyId}}`]))
  const j = await claim()
  await robot("select public.robot_finish_portal_job($1, $2, 'senha_recusada', null, 'Entrando com a senha da empresa', null, null, null) as r", [TOKEN, j.job_id])
  assert((await one('select status from public.company_portal_access where company_id = $1', [companyId])).status === 'senha_recusada', 'acesso')
  let blocked = false
  await as(COLAB, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${companyId}}`])).catch((e) => {
    blocked = /recusou a senha/.test(e.message)
  })
  assert(blocked, 'deixou buscar com a senha recusada')
  await as(ADMIN, () => db.query('select public.set_portal_secret($1, $2, $3)', [companyId, keyId, SEALED]))
})
await expectOk('intervenção (ex.: mais de um cadastro de Empresa): para com a mensagem e a etapa', async () => {
  await as(COLAB, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${companyId}}`]))
  const j = await claim()
  await robot("select public.robot_finish_portal_job($1, $2, 'intervencao', 'mais de um cadastro de Empresa para o CNPJ', 'Conferindo o cadastro (CNPJ e inscrição)', null, null, null) as r", [TOKEN, j.job_id])
  const row = await one('select status, message, failed_step from public.portal_fee_jobs where id = $1', [j.job_id])
  assert(row.status === 'falhou' && row.message.startsWith('Intervenção necessária: mais de um') && row.failed_step.startsWith('Conferindo'), JSON.stringify(row))
  assert((await one('select status from public.company_portal_access where company_id = $1', [companyId])).status === 'intervencao', 'acesso')
})
console.log('\nGuias da Prefeitura (prévia, confirmação e emissão)')
const ALL_KINDS = '{consulta,previa_guia,emissao_guia}'
const claimAny = async () => (await robot('select public.robot_claim_portal_job($1, $2::text[]) as j', [TOKEN, ALL_KINDS])).j
const PDF = Buffer.from('%PDF-1.4\n' + 'x'.repeat(400) + '\n%%EOF').toString('base64')
const previewOf = (items, total, emolument = '3.88') => ({
  items: items.map((i) => ({ fee_id: i.fee_id, entry_code: i.entry_code, fiscal_year: i.fiscal_year, installment: i.installment, total: String(i.total), due_date: i.due_date, found: true })),
  summary: { count: items.length, total, emolument, guides: 1 },
})
const finishGuide = (job, outcome, { message = null, preview = null, pdf = null, checks = null } = {}) =>
  robot('select public.robot_finish_guide_job($1, $2, $3, $4, null, $5::jsonb, $6, $7, $8::jsonb) as r', [
    TOKEN, job, outcome, message, preview && JSON.stringify(preview), pdf, pdf && 'guia.pdf', checks && JSON.stringify(checks),
  ])
const feeByCode = async (code) => one("select id from public.company_fees where company_id = $1 and entry_code = $2", [companyId, code])
let guideFees
await expectError('guia: só taxas que vieram da Prefeitura', async () => {
  const manual = await one("select id from public.company_fees where company_id = $1 and origin = 'manual' limit 1", [companyId])
    ?? (await as(COLAB, () => one("insert into public.company_fees (company_id, description, due_date) values ($1, 'Taxa manual', '2026-10-10') returning id", [companyId])))
  await as(COLAB, () => db.query('select public.request_portal_guide($1::uuid[])', [`{${manual.id}}`]))
}, /extrato da Prefeitura/)
await expectError('perfil Consulta não pede guia', async () => {
  const lic = await feeByCode('0004471')
  await as(READER, () => db.query('select public.request_portal_guide($1::uuid[])', [`{${lic.id}}`]))
}, /não permite/)
await expectOk('prévia: o robô antigo (só busca) não pega; o novo recebe as taxas e a inscrição da guia', async () => {
  const lic = await feeByCode('0004471')
  const tlff = await feeByCode('0009102')
  guideFees = [lic.id, tlff.id]
  const guide = (await as(COLAB, () => one('select public.request_portal_guide($1::uuid[]) as g', [`{${guideFees.join(',')}}`]))).g
  assert((await claim()) === null, 'robô sem a emissão pegou tarefa de guia')
  const j = await claimAny()
  assert(j.kind === 'previa_guia' && j.guide.guide_id === guide && j.guide.items.length === 2 && j.municipal_registration === '0012345' && j.sealed_secret === SEALED, JSON.stringify(j))
  assert(j.guide.confirmed_preview === null, 'prévia confirmada antes da hora')
  let refused = false
  await robot("select public.robot_finish_portal_job($1, $2, 'concluida', null, null, $3, '[]'::jsonb, true) as r", [TOKEN, j.job_id, REG]).catch((e) => {
    refused = /não está com este robô/.test(e.message)
  })
  assert(refused, 'tarefa de guia terminou como busca')
  await finishGuide(j.job_id, 'previa', { preview: previewOf(j.guide.items, '753.50') })
  const g = await one('select status, debts_total::text, emolument::text from public.portal_guides where id = $1', [guide])
  assert(g.status === 'aguardando_confirmacao' && g.debts_total === '753.50' && g.emolument === '3.88', JSON.stringify(g))
})
await expectError('a mesma taxa não entra em duas guias ao mesmo tempo', () =>
  as(COLAB, () => db.query('select public.request_portal_guide($1::uuid[])', [`{${guideFees[0]}}`])),
  /guia em andamento/,
)
await expectError('perfil Consulta não confirma guia', async () => {
  const g = await one("select id from public.portal_guides where status = 'aguardando_confirmacao'")
  await as(READER, () => db.query('select public.confirm_portal_guide($1)', [g.id]))
}, /não permite/)
await expectOk('emissão: o robô recebe a prévia confirmada; PDF guardado e ligado às duas taxas, sem mudar envio/pagamento', async () => {
  const g = await one("select id from public.portal_guides where status = 'aguardando_confirmacao'")
  const before = (await db.query('select id, status from public.company_fees where id = any ($1::uuid[]) order by id', [`{${guideFees.join(',')}}`])).rows
  await as(COLAB, () => db.query('select public.confirm_portal_guide($1)', [g.id]))
  const j = await claimAny()
  assert(j.kind === 'emissao_guia' && j.guide.confirmed_preview?.summary?.total === '753.50', JSON.stringify(j))
  await expectErrorInline(() => finishGuide(j.job_id, 'emitida', { pdf: Buffer.from('<html>Erro</html>' + 'x'.repeat(300)).toString('base64'), checks: { ok: true } }), /não é um PDF/)
  await finishGuide(j.job_id, 'emitida', { pdf: PDF, checks: { ok: true, cnpj: true, codigos: 2, esperados: 2 } })
  const row = await one('select status, file_size, file_sha256, emitted_at from public.portal_guides where id = $1', [g.id])
  assert(row.status === 'emitida' && row.file_size > 400 && /^[0-9a-f]{64}$/.test(row.file_sha256) && row.emitted_at, JSON.stringify(row))
  const after = (await db.query('select id, status, portal_guide_id from public.company_fees where id = any ($1::uuid[]) order by id', [`{${guideFees.join(',')}}`])).rows
  assert(after.every((f) => f.portal_guide_id === g.id), 'não ligou às taxas')
  assert(after.map((f) => f.status).join() === before.map((f) => f.status).join(), 'baixar a guia mudou a situação da taxa')
  const file = await as(READER, () => one('select public.get_portal_guide_file($1) as f', [g.id]))
  assert(file.f.content.replace(/\s/g, '') === PDF && file.f.file_name === 'guia.pdf', 'PDF diferente')
})
await expectError('ninguém lê o arquivo da guia direto pela API', () => as(ADMIN, () => db.query('select content from public.portal_guide_files')), /permission denied/)
await expectOk('a guia da taxa só muda pelo robô', async () => {
  await as(COLAB, () => db.query('update public.company_fees set portal_guide_id = null, notes = $2 where id = $1', [guideFees[0], 'teste']))
  const f = await one('select portal_guide_id, notes from public.company_fees where id = $1', [guideFees[0]])
  assert(f.portal_guide_id && f.notes === 'teste', JSON.stringify(f))
})
await expectOk('"Data do cálculo deve ser um dia útil.": guia pendente, nada guardado; conferir de novo; valores mudaram pedem nova confirmação', async () => {
  const p2 = await feeByCode('0009103')
  const guide = (await as(COLAB, () => one('select public.request_portal_guide($1::uuid[]) as g', [`{${p2.id}}`]))).g
  let j = await claimAny()
  await finishGuide(j.job_id, 'previa', { preview: previewOf(j.guide.items, '99.90') })
  await as(COLAB, () => db.query('select public.confirm_portal_guide($1)', [guide]))
  j = await claimAny()
  await finishGuide(j.job_id, 'pendente', { message: 'Data do cálculo deve ser um dia útil.' })
  let g = await one('select status, message, file_size from public.portal_guides where id = $1', [guide])
  assert(g.status === 'pendente' && g.message === 'Data do cálculo deve ser um dia útil.' && g.file_size === null, JSON.stringify(g))
  assert((await count('select count(*) from public.portal_guide_files where guide_id = $1', [guide])) === 0, 'guardou arquivo')
  await as(COLAB, () => db.query('select public.recheck_portal_guide($1)', [guide]))
  j = await claimAny()
  assert(j.kind === 'previa_guia', 'não pediu nova prévia')
  await finishGuide(j.job_id, 'previa', { preview: previewOf(j.guide.items, '99.90') })
  await as(COLAB, () => db.query('select public.confirm_portal_guide($1)', [guide]))
  j = await claimAny()
  await finishGuide(j.job_id, 'mudou', { preview: previewOf(j.guide.items, '104.20') })
  g = await one('select status, message, confirmed_preview, debts_total::text from public.portal_guides where id = $1', [guide])
  assert(g.status === 'aguardando_confirmacao' && /mudaram/.test(g.message) && g.confirmed_preview === null && g.debts_total === '104.20', JSON.stringify(g))
  await as(COLAB, () => db.query('select public.cancel_portal_guide($1)', [guide]))
  assert((await one('select status from public.portal_guides where id = $1', [guide])).status === 'cancelada', 'cancelar')
})
await expectOk('robô fechado durante a emissão: guia "incerta" bloqueia nova emissão até alguém conferir no portal', async () => {
  const p2 = await feeByCode('0009103')
  const guide = (await as(COLAB, () => one('select public.request_portal_guide($1::uuid[]) as g', [`{${p2.id}}`]))).g
  let j = await claimAny()
  await finishGuide(j.job_id, 'previa', { preview: previewOf(j.guide.items, '99.90') })
  await as(COLAB, () => db.query('select public.confirm_portal_guide($1)', [guide]))
  j = await claimAny()
  assert((await claimAny()) === null, 'pegou outra')  // o programa "voltou": a emissão interrompida vira incerta
  const g = await one('select status, message from public.portal_guides where id = $1', [guide])
  assert(g.status === 'incerta' && /confira no portal/.test(g.message), JSON.stringify(g))
  await expectErrorInline(() => as(COLAB, () => db.query('select public.request_portal_guide($1::uuid[])', [`{${p2.id}}`])), /guia em andamento/)
  await as(COLAB, () => db.query('select public.cancel_portal_guide($1)', [guide]))
  assert(/Conferida no portal/.test((await one('select message from public.portal_guides where id = $1', [guide])).message), 'mensagem')
  const again = (await as(COLAB, () => one('select public.request_portal_guide($1::uuid[]) as g', [`{${p2.id}}`]))).g
  await as(COLAB, () => db.query('select public.cancel_portal_guide($1)', [again]))
})
await expectOk('PDF que o robô não conferiu fica "conferir" até alguém aceitar', async () => {
  const lic = await feeByCode('0004471')
  const guide = (await as(COLAB, () => one('select public.request_portal_guide($1::uuid[]) as g', [`{${lic.id}}`]))).g
  let j = await claimAny()
  await finishGuide(j.job_id, 'previa', { preview: previewOf(j.guide.items, '601.50') })
  await as(COLAB, () => db.query('select public.confirm_portal_guide($1)', [guide]))
  j = await claimAny()
  await finishGuide(j.job_id, 'emitida', { pdf: PDF, checks: { ok: false, cnpj: false } })
  assert((await one('select status from public.portal_guides where id = $1', [guide])).status === 'conferir', 'status')
  await as(COLAB, () => db.query('select public.accept_portal_guide($1)', [guide]))
  assert((await one('select status from public.portal_guides where id = $1', [guide])).status === 'emitida', 'aceitar')
})

console.log('\nExtrato oficial da Prefeitura ("Extrato Débito")')
const ALL_WITH_STATEMENT = '{consulta,previa_guia,emissao_guia,extrato}'
const claimStatement = async () => (await robot('select public.robot_claim_portal_job($1, $2::text[]) as j', [TOKEN, ALL_WITH_STATEMENT])).j
const finishStatement = (job, outcome, { message = null, pdf = null, checks = null } = {}) =>
  robot('select public.robot_finish_statement_job($1, $2, $3, $4, null, $5, $6, $7::jsonb) as r', [
    TOKEN, job, outcome, message, pdf, pdf && 'extrato.pdf', checks && JSON.stringify(checks),
  ])
// Robô novo: manda também a lista de débitos lida na tela do extrato.
const finishStatementWithList = async (job, outcome, items, { complete = true, registration = REG, pdf = PDF } = {}) =>
  (
    await robot('select public.robot_finish_statement_job($1, $2, $3, null, null, $4, $5, $6::jsonb, $7, $8::jsonb, $9) as r', [
      TOKEN, job, outcome, outcome === 'emitido' ? pdf : null, outcome === 'emitido' ? 'extrato.pdf' : null,
      JSON.stringify({ ok: true, cnpj: true }), registration, JSON.stringify(items), complete,
    ])
  ).r
await expectError('perfil Consulta não pede o extrato', () => as(READER, () => db.query('select public.request_portal_statement($1)', [companyId])), /não permite/)
await expectOk('extrato: o robô sem o extrato não pega; o novo pega, guarda o PDF e nada muda nas taxas', async () => {
  const before = (await db.query('select id, status, amount::text from public.company_fees where company_id = $1 order by id', [companyId])).rows
  const st = (await as(COLAB, () => one('select public.request_portal_statement($1) as s', [companyId]))).s
  assert((await claimAny()) === null, 'robô sem o extrato pegou a tarefa')
  await expectErrorInline(() => as(COLAB, () => db.query('select public.request_portal_statement($1)', [companyId])), /já está trabalhando/)
  const j = await claimStatement()
  assert(j.kind === 'extrato' && j.statement_id === st && j.sealed_secret === SEALED && j.guide === null, JSON.stringify(j))
  let refused = false
  await finishGuide(j.job_id, 'previa', { preview: previewOf([], '0') }).catch(() => {
    refused = true
  })
  assert(refused, 'tarefa de extrato terminou como guia')
  await finishStatement(j.job_id, 'emitido', { pdf: PDF, checks: { ok: true, cnpj: true } })
  const s = await one('select status, file_size, file_name, emitted_at from public.portal_statements where id = $1', [st])
  assert(s.status === 'emitido' && s.file_size > 200 && s.file_name === 'extrato.pdf' && s.emitted_at, JSON.stringify(s))
  const file = await as(READER, () => one('select public.get_portal_statement_file($1) as f', [st]))
  assert(file.f.content.replace(/\s/g, '') === PDF, 'PDF diferente')
  const after = (await db.query('select id, status, amount::text from public.company_fees where company_id = $1 order by id', [companyId])).rows
  assert(JSON.stringify(after) === JSON.stringify(before), 'o extrato mudou as taxas')
})
await expectError('ninguém lê o arquivo do extrato direto pela API', () => as(ADMIN, () => db.query('select content from public.portal_statement_files')), /permission denied/)
await expectOk('extrato: arquivo que não é PDF é recusado; falha guarda a mensagem; sem conferir fica "conferir"', async () => {
  let st = (await as(COLAB, () => one('select public.request_portal_statement($1) as s', [companyId]))).s
  let j = await claimStatement()
  await expectErrorInline(() => finishStatement(j.job_id, 'emitido', { pdf: Buffer.from('<html>erro</html>' + ' '.repeat(300)).toString('base64') }), /não é um PDF/)
  await finishStatement(j.job_id, 'falhou', { message: 'O portal não devolveu o PDF do extrato a tempo.' })
  let s = await one('select status, message from public.portal_statements where id = $1', [st])
  assert(s.status === 'falhou' && /a tempo/.test(s.message), JSON.stringify(s))
  st = (await as(COLAB, () => one('select public.request_portal_statement($1) as s', [companyId]))).s
  j = await claimStatement()
  await finishStatement(j.job_id, 'emitido', { pdf: PDF, checks: { ok: false } })
  s = await one('select status, message from public.portal_statements where id = $1', [st])
  assert(s.status === 'conferir' && /confira/.test(s.message), JSON.stringify(s))
})
await expectOk('extrato na fila pode ser cancelado; robô fechado no meio deixa o extrato "falhou"', async () => {
  let st = (await as(COLAB, () => one('select public.request_portal_statement($1) as s', [companyId]))).s
  await as(COLAB, () => db.query('select public.cancel_portal_statement($1)', [st]))
  assert((await one('select status from public.portal_statements where id = $1', [st])).status === 'cancelado', 'cancelar')
  assert((await claimStatement()) === null, 'pegou a tarefa cancelada')
  st = (await as(COLAB, () => one('select public.request_portal_statement($1) as s', [companyId]))).s
  await claimStatement()
  assert((await claimStatement()) === null, 'pegou outra')
  const s = await one('select status, message from public.portal_statements where id = $1', [st])
  assert(s.status === 'falhou' && /fechado/.test(s.message), JSON.stringify(s))
})
await expectOk('atualizar extrato: a lista lida junto concilia as taxas; o que sumiu vai para revisão e só a equipe marca "Cliente pagou"', async () => {
  const NEW_2027 = { tax_name: 'TLFF', fiscal_year: 2027, installment: '1', entry_code: '0009901', due_date: '2027-03-10', total: 171.23, municipal_status: 'ABERTO' }
  let st = (await as(COLAB, () => one('select public.request_portal_statement($1) as s', [companyId]))).s
  let j = await claimStatement()
  let r = await finishStatementWithList(j.job_id, 'emitido', [NEW_2027])
  assert(r.incluidas === 1 && r.completa === true, JSON.stringify(r))
  assert((await one('select status from public.portal_statements where id = $1', [st])).status === 'emitido', 'PDF não guardado')
  assert((await one('select result from public.portal_fee_jobs where id = $1', [j.job_id])).result.incluidas === 1, 'resultado na tarefa')
  const fee = await one("select id, status from public.company_fees where company_id = $1 and entry_code = '0009901'", [companyId])
  assert(fee?.status === 'a_enviar', JSON.stringify(fee))
  // Na próxima atualização a taxa não aparece mais (o cliente pagou): vai para revisão, continua "a enviar".
  st = (await as(COLAB, () => one('select public.request_portal_statement($1) as s', [companyId]))).s
  j = await claimStatement()
  await finishStatementWithList(j.job_id, 'falhou', [])
  assert((await one('select status from public.portal_statements where id = $1', [st])).status === 'falhou', 'status do extrato')
  const rv = await one("select id from public.fee_reviews where fee_id = $1 and kind = 'sumiu_do_extrato' and status = 'pendente'", [fee.id])
  assert(rv, 'sem revisão para a taxa sumida')
  assert((await one('select status from public.company_fees where id = $1', [fee.id])).status === 'a_enviar', 'virou paga sozinha')
  await expectErrorInline(() => as(READER, () => db.query('select public.resolve_fee_review($1, $2)', [rv.id, 'marcar_paga'])), /não permite/)
  await as(COLAB, () => db.query('select public.resolve_fee_review($1, $2)', [rv.id, 'marcar_paga']))
  const paid = await one('select status, paid_at from public.company_fees where id = $1', [fee.id])
  assert(paid.status === 'paga' && paid.paid_at, JSON.stringify(paid))
  const done = await one('select status, resolution from public.fee_reviews where id = $1', [rv.id])
  assert(done.status === 'resolvida' && done.resolution === 'marcar_paga', JSON.stringify(done))
  // Valor e vencimento da Prefeitura continuam travados depois da revisão.
  await as(COLAB, () => db.query('update public.company_fees set amount = 1 where id = $1', [fee.id]))
  assert((await one('select amount::text from public.company_fees where id = $1', [fee.id])).amount === '171.23', 'trava da Prefeitura')
})
await expectOk('atualizar extrato: sem inscrição conferida a lista é ignorada (o PDF fica); "Cliente pagou" só vale para taxa sumida', async () => {
  const before = await count("select count(*) from public.company_fees where company_id = $1 and origin = 'prefeitura'", [companyId])
  const st = (await as(COLAB, () => one('select public.request_portal_statement($1) as s', [companyId]))).s
  const j = await claimStatement()
  const r = await finishStatementWithList(j.job_id, 'emitido', [{ tax_name: 'TLFF', fiscal_year: 2027, installment: '2', entry_code: '0009902', due_date: '2027-04-10', total: 50 }], { registration: '' })
  assert(JSON.stringify(r) === '{}', JSON.stringify(r))
  assert((await one('select status from public.portal_statements where id = $1', [st])).status === 'emitido', 'PDF')
  assert((await count("select count(*) from public.company_fees where company_id = $1 and origin = 'prefeitura'", [companyId])) === before, 'importou sem inscrição')
  const other = await one("select id from public.fee_reviews where company_id = $1 and kind <> 'sumiu_do_extrato' and status = 'pendente' limit 1", [companyId])
  if (other) await expectErrorInline(() => as(COLAB, () => db.query('select public.resolve_fee_review($1, $2)', [other.id, 'marcar_paga'])), /Ação inválida/)
})

console.log('\nRobô em vários computadores (a chave das senhas passa de um para o outro)')
const TOKEN2 = 'outro-token-ficticio-' + 'y'.repeat(40)
const TOKEN3 = 'terceiro-token-ficticio-' + 'z'.repeat(40)
const SEALED_KEY = 'B'.repeat(400)
let robot2
const activateAs = async (token, name) => {
  const act = await newActivation()
  return (await robot('select public.activate_portal_robot($1, $2, $3::jsonb, $4) as r', [act.code, name, JSON.stringify(PUBLIC_JWK), sha256hex(token)])).r
}
await expectOk('outro computador entra sem desativar o primeiro e sem apagar as senhas; fica aguardando a chave', async () => {
  const secrets = await count('select count(*) from public.company_portal_secrets')
  assert(secrets >= 1, 'sem senha para conferir')
  const r = await activateAs(TOKEN2, 'Robô do escritório (OUTRO-PC)')
  robot2 = r.robot_id
  assert(r.key_ready === false, JSON.stringify(r))
  assert((await count('select count(*) from public.portal_robots where active')) === 2, 'ativos')
  assert((await count('select count(*) from public.company_portal_secrets')) === secrets, 'senhas apagadas')
  assert((await one('select status from public.company_portal_access where company_id = $1', [companyId])).status === 'pronta', 'acesso')
  assert((await robot('select public.robot_hello($1) as h', [TOKEN])).h.key_ready === true, 'o primeiro perdeu a chave')
  assert((await robot('select public.robot_hello($1) as h', [TOKEN2])).h.key_ready === false, 'o novo já tem a chave?')
})
await expectOk('sem a chave, o computador novo não pega tarefa (o que tem a chave pega)', async () => {
  await as(COLAB, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${companyId}}`]))
  assert((await robot('select public.robot_claim_portal_job($1, $2::text[]) as j', [TOKEN2, ALL_KINDS])).j === null, 'pegou sem a chave')
  const j = await claim()
  assert(j && j.sealed_secret === SEALED, JSON.stringify(j))
  await robot("select public.robot_finish_portal_job($1, $2, 'cancelada', null, null, null, null, null) as r", [TOKEN, j.job_id])
})
await expectError('quem não tem a chave não entrega chave', () => robot('select public.robot_give_key($1, $2, $3)', [TOKEN2, robotId, SEALED_KEY]), /não tem a chave/)
await expectError('ninguém lê a cópia da chave pela API', () => as(ADMIN, () => db.query('select sealed_key from public.portal_key_handoffs')), /permission denied/)
await expectOk('o computador com a chave entrega uma cópia trancada; o novo confere e passa a trabalhar', async () => {
  assert((await robot('select public.robot_take_key($1) as k', [TOKEN2])).k === null, 'chave antes da entrega')
  assert((await robot('select public.robot_pending_key_handoffs($1) as p', [TOKEN2])).p.length === 0, 'quem não tem a chave vê pendências')
  const pending = (await robot('select public.robot_pending_key_handoffs($1) as p', [TOKEN])).p
  assert(pending.length === 1 && pending[0].robot_id === robot2 && pending[0].public_key.n === PUBLIC_JWK.n, JSON.stringify(pending))
  await robot('select public.robot_give_key($1, $2, $3)', [TOKEN, robot2, SEALED_KEY])
  assert((await robot('select public.robot_pending_key_handoffs($1) as p', [TOKEN])).p.length === 0, 'entrega repetida')
  const k = (await robot('select public.robot_take_key($1) as k', [TOKEN2])).k
  assert(k.sealed_key === SEALED_KEY && k.key_id === keyId && k.from === 'Robô do escritório', JSON.stringify(k))
  await expectErrorInline(() => robot('select public.robot_confirm_key($1, $2)', [TOKEN2, robotId]), /Nenhuma chave/)
  await robot('select public.robot_confirm_key($1, $2)', [TOKEN2, keyId])
  assert((await robot('select public.robot_hello($1) as h', [TOKEN2])).h.key_ready === true, 'não ficou pronto')
  assert((await count('select count(*) from public.portal_key_handoffs')) === 0, 'cópia ficou guardada')
  const log = await one("select new_values from public.audit_logs where action = 'chave_das_senhas_entregue' order by occurred_at desc limit 1")
  assert(log.new_values.computador === 'Robô do escritório (OUTRO-PC)' && log.new_values.entregue_por === 'Robô do escritório', JSON.stringify(log))
  await as(COLAB, () => db.query('select public.request_portal_fee_jobs($1::uuid[], null)', [`{${companyId}}`]))
  const j = (await robot('select public.robot_claim_portal_job($1, $2::text[]) as j', [TOKEN2, ALL_KINDS])).j
  assert(j && j.sealed_secret === SEALED, 'o novo não pegou a tarefa')
  await robot("select public.robot_finish_portal_job($1, $2, 'cancelada', null, null, null, null, null) as r", [TOKEN2, j.job_id])
})
await expectOk('desativar um computador não apaga as senhas; o mesmo computador ativado de novo desliga o acesso antigo dele', async () => {
  await expectErrorInline(() => as(COLAB, () => db.query('select public.deactivate_portal_robot($1)', [robotId])), /administrador/)
  await as(ADMIN, () => db.query('select public.deactivate_portal_robot($1)', [robotId]))
  assert((await count('select count(*) from public.company_portal_secrets')) >= 1, 'senhas apagadas')
  assert((await one('select status from public.company_portal_access where company_id = $1', [companyId])).status === 'pronta', 'acesso')
  await expectErrorInline(() => robot('select public.robot_hello($1) as h', [TOKEN]), /não autorizado/)
  const again = await activateAs(TOKEN3, 'Robô do escritório (OUTRO-PC)')
  assert(again.key_ready === false, JSON.stringify(again))
  assert(!(await one('select active from public.portal_robots where id = $1', [robot2])).active, 'acesso antigo do mesmo computador continua')
  await expectErrorInline(() => robot('select public.robot_hello($1) as h', [TOKEN2]), /não autorizado/)
  robot2 = again.robot_id
})
await expectError('colaborador não recomeça a chave das senhas', () => as(COLAB, () => db.query('select public.reset_portal_secret_key($1)', [robot2])), /administrador/)
await expectOk('saída de emergência: recomeçar a chave apaga as senhas (todas pedem a senha de novo) e o computador passa a ter a chave', async () => {
  await as(ADMIN, () => db.query('select public.reset_portal_secret_key($1)', [robot2]))
  const key = await as(ADMIN, () => one('select id from public.portal_secret_keys where active'))
  assert(key.id !== keyId, 'chave não mudou')
  assert((await count('select count(*) from public.company_portal_secrets')) === 0, 'senhas ficaram')
  const acc = await one('select status, last_message from public.company_portal_access where company_id = $1', [companyId])
  assert(acc.status === 'sem_senha' && /recomeçada/.test(acc.last_message), JSON.stringify(acc))
  assert((await robot('select public.robot_hello($1) as h', [TOKEN3])).h.key_ready === true, 'computador sem a chave nova')
  await expectErrorInline(() => as(ADMIN, () => db.query('select public.set_portal_secret($1, $2, $3)', [companyId, keyId, SEALED])), /chave das senhas mudou/)
  await as(ADMIN, () => db.query('select public.deactivate_portal_robot($1)', [robot2]))
})

console.log('\nAlertas, auditoria e busca')
await expectOk('alerta com mesma dedupe_key não duplica enquanto aberto', async () => {
  const a = JSON.stringify([{ company_id: companyId, company_license_id: license, category: 'licenca_vencida', priority: 'critica', title: 'x', message: 'y', dedupe_key: `vencida:${license}` }])
  await as(COLAB, () => db.query('select * from public.create_alerts($1::jsonb)', [a]))
  await as(COLAB, () => db.query('select * from public.create_alerts($1::jsonb)', [a]))
  assert((await count('select count(*) from public.alerts where dedupe_key = $1', [`vencida:${license}`])) === 1, 'duplicou')
})
await expectOk('auditoria registra usuário, empresa e origem', async () => {
  const row = await one("select user_name, company_id, origin from public.audit_logs where table_name = 'companies' and action = 'insert' and record_id = $1", [companyId])
  assert(row?.user_name === 'Colaborador Teste' && row.company_id === companyId && row.origin === 'app', JSON.stringify(row))
})
await expectOk('auditoria guarda só os campos alterados', async () => {
  await as(COLAB, () => db.exec(`update public.company_licenses set applicability = 'em_analise' where id = '${license}'`))
  const row = await one("select old_values, new_values from public.audit_logs where table_name = 'company_licenses' and action = 'update' order by id desc limit 1")
  assert(JSON.stringify(row.new_values) === '{"applicability":"em_analise"}', JSON.stringify(row))
})
await expectError('perfil Consulta não lê auditoria', async () => {
  const n = await as(READER, () => count('select count(*) from public.audit_logs'))
  if (n === 0) throw new Error('sem acesso')
}, /sem acesso/)
await expectOk('busca global encontra por nome, CNPJ e nº de documento', async () => {
  const byName = await as(READER, () => db.query("select * from public.global_search('padaria teste')"))
  const byCnpj = await as(READER, () => db.query("select * from public.global_search('11.222.333')"))
  const byDoc = await as(READER, () => db.query("select * from public.global_search('CBM-1')"))
  assert(byName.rows.length >= 1 && byCnpj.rows.length >= 1 && byDoc.rows.some((r) => r.kind === 'licenca'), 'sem resultados')
})
await expectError('empresa com histórico não pode ser excluída', () => as(ADMIN, () => db.exec(`delete from public.companies where id = '${companyId}'`)), /foreign key|violates/)

console.log('\nSimulação de Licenciamento')
const classA = (await one("select id from public.risk_classifications where code = 'baixo_risco_a'")).id
const classB = (await one("select id from public.risk_classifications where code = 'baixo_risco_b'")).id
const legislationJson = JSON.stringify({ kind: 'decreto', number: '000', year: 2024, title: 'Norma de teste (fictícia)', level: 'municipal', uf: 'PI', city: 'Cidade Teste' })
const insertLegislation = `insert into public.legislations (kind, number, year, title, level, uf, city)
  select (j->>'kind')::public.legislation_kind, j->>'number', (j->>'year')::int, j->>'title', (j->>'level')::public.jurisdiction_level, j->>'uf', j->>'city'
  from (select $1::jsonb as j) x returning id`

await expectOk('seed traz as classificações, as perguntas das faixas e a base legal de Teresina com os documentos (sem versões nem regras)', async () => {
  assert((await count('select count(*) from public.risk_classifications')) === 9, 'classificações')
  assert((await count("select count(*) from public.rule_questions where code in ('area_ha', 'area_m2', 'volume_m3')")) === 3, 'perguntas')
  assert((await count("select count(*) from public.legislations where city = 'Teresina'")) === 5, 'normas de Teresina')
  assert((await count('select count(*) from public.legislation_annexes')) === 3, 'anexos I, II e III')
  assert((await count("select count(*) from public.legislations where relation = 'altera' and parent_legislation_id is not null")) === 3, 'normas de alteração')
  assert((await count("select count(*) from public.legislation_documents where status = 'oficial_confirmado' and length(sha256) = 64 and file_url like '/legislacao/teresina/%'")) === 7, 'documentos')
  assert((await count('select count(*) from public.legislation_versions')) === 0, 'versões')
  assert((await count('select count(*) from public.cnae_rules')) === 0, 'regras')
})
await expectOk('seed é idempotente (rodar de novo não duplica normas nem anexos)', async () => {
  await db.exec(readFileSync(join(root, 'supabase', 'seed.sql'), 'utf8'))
  assert((await count('select count(*) from public.legislations')) === 5, 'normas')
  assert((await count('select count(*) from public.legislation_annexes')) === 3, 'anexos')
  assert((await count('select count(*) from public.legislation_documents')) === 7, 'documentos')
})
await expectError('colaborador não cadastra legislação (somente administrador)', () => as(COLAB, () => db.query(insertLegislation, [legislationJson])), /row-level security/)

let legislationId, v1, v2, questionId, ruleId
await expectOk('administrador cadastra norma, versão e pergunta', async () => {
  legislationId = (await as(ADMIN, () => db.query(insertLegislation, [legislationJson]))).rows[0].id
  v1 = (
    await as(ADMIN, () =>
      one('select * from public.save_legislation_version($1::jsonb)', [JSON.stringify({ legislation_id: legislationId, label: 'Redação original', valid_from: '2024-01-01', highest_risk_prevails: true })]),
    )
  ).id
  questionId = (await as(ADMIN, () => one("insert into public.rule_questions (code, text, type, unit) values ('area_teste_m2', 'Área utilizada', 'numero', 'm²') returning id"))).id
})
await expectError(
  'norma municipal sem município é recusada',
  () => as(ADMIN, () => db.exec("insert into public.legislations (kind, number, year, title, level, uf) values ('decreto', '1', 2024, 'x', 'municipal', 'PI')")),
  /check constraint/,
)
await expectOk('regra com condição é gravada e o CNAE entra no catálogo', async () => {
  const rule = {
    legislation_version_id: v1,
    cnae_code: '9999999',
    cnae_description: 'CNAE de teste',
    classification_id: classA,
    else_classification_id: classB,
    article: 'Art. 1º',
    annex: 'Anexo I',
    description: 'Regra de teste',
    conditions: [{ question_id: questionId, operator: 'lte', value: 200 }],
  }
  ruleId = (await as(ADMIN, () => one('select public.save_cnae_rule($1::jsonb) as id', [JSON.stringify(rule)]))).id
  assert((await count('select count(*) from public.rule_conditions where rule_id = $1', [ruleId])) === 1, 'condição')
  assert((await one("select description from public.cnaes where code = '9999999'")).description === 'CNAE de teste', 'catálogo')
  await as(ADMIN, () => db.query('select public.save_cnae_rule($1::jsonb)', [JSON.stringify({ ...rule, id: ruleId, conditions: [{ question_id: questionId, operator: 'lte', value: 250 }] })]))
  assert((await count('select count(*) from public.cnae_rules')) === 1, 'duplicou regra ao editar')
  assert((await one('select value from public.rule_conditions where rule_id = $1', [ruleId])).value === 250, 'condição não atualizada')
})
await expectOk('efeito da classificação na licença (por norma)', () =>
  as(ADMIN, () => db.query("insert into public.license_rules (legislation_version_id, classification_id, license_type_id, outcome) values ($1, $2, $3, 'dispensada')", [v1, classA, alvara])),
)
await expectError(
  'versões ativas da mesma norma não podem se sobrepor',
  () => as(ADMIN, () => db.query('select public.save_legislation_version($1::jsonb)', [JSON.stringify({ legislation_id: legislationId, label: 'Sobreposta', valid_from: '2025-06-01' })])),
  /legislation_versions_no_overlap|exclusion/,
)
await expectOk('nova versão encerra a anterior na véspera e copia as regras (nada é apagado)', async () => {
  v2 = (
    await as(ADMIN, () =>
      one('select * from public.save_legislation_version($1::jsonb, $2, $3)', [JSON.stringify({ legislation_id: legislationId, label: 'Redação de 2026', valid_from: '2026-01-01' }), v1, v1]),
    )
  ).id
  assert((await one('select valid_to::text from public.legislation_versions where id = $1', [v1])).valid_to === '2025-12-31', 'vigência anterior')
  assert((await count('select count(*) from public.cnae_rules where legislation_version_id = $1', [v2])) === 1, 'regras copiadas')
  assert((await count('select count(*) from public.rule_conditions c join public.cnae_rules r on r.id = c.rule_id where r.legislation_version_id = $1', [v2])) === 1, 'condições copiadas')
  assert((await count('select count(*) from public.license_rules where legislation_version_id = $1', [v2])) === 1, 'efeitos copiados')
  assert((await count('select count(*) from public.cnae_rules where legislation_version_id = $1 and active', [v1])) === 1, 'regra antiga preservada')
})
await expectOk('vigência por data: cada data encontra exatamente uma versão', async () => {
  const at = async (d) =>
    (
      await db.query('select label from public.legislation_versions where legislation_id = $1 and active and valid_from <= $2::date and (valid_to is null or valid_to >= $2::date)', [legislationId, d])
    ).rows.map((r) => r.label)
  assert((await at('2025-12-31')).join() === 'Redação original', '2025')
  assert((await at('2026-10-04')).join() === 'Redação de 2026', '2026')
  assert((await at('2023-12-31')).length === 0, 'antes da vigência')
})
await expectOk('importação em lote desativa (não exclui) as regras substituídas', async () => {
  const rules = [
    { cnae_code: '9999999', classification_id: classB, description: 'Importada', conditions: [] },
    { cnae_code: '8888888', cnae_description: 'Outro CNAE de teste', classification_id: classA, conditions: [{ question_id: questionId, operator: 'lte', value: 100 }] },
  ]
  const n = (await as(ADMIN, () => one('select public.import_cnae_rules($1, $2::jsonb, true) as n', [v2, JSON.stringify(rules)]))).n
  assert(n === 2, 'quantidade')
  assert((await count('select count(*) from public.cnae_rules where legislation_version_id = $1', [v2])) === 3, 'total')
  assert((await count('select count(*) from public.cnae_rules where legislation_version_id = $1 and active', [v2])) === 2, 'ativas')
})
await expectOk('colaborador não altera regras (RLS filtra)', async () => {
  await as(COLAB, () => db.exec(`update public.cnae_rules set active = false where id = '${ruleId}'`))
  assert((await one('select active from public.cnae_rules where id = $1', [ruleId])).active === true, 'alterou')
})

console.log('\nBase legal')
let annexII, areaRuleId
await expectOk('administrador cadastra anexo da norma; colaborador não', async () => {
  annexII = (await as(ADMIN, () => one("insert into public.legislation_annexes (legislation_id, code, title, kind) values ($1, 'II', 'Baixo Risco A', 'baixo_risco_a') returning id", [legislationId]))).id
  let denied = false
  try {
    await as(COLAB, () => db.query("insert into public.legislation_annexes (legislation_id, code, title) values ($1, 'IX', 'x')", [legislationId]))
  } catch (err) {
    denied = /row-level security/.test(err.message)
  }
  assert(denied, 'colaborador cadastrou anexo')
})
await expectError(
  'anexo de outra norma é recusado na regra',
  async () => {
    const other = (await one("select a.id from public.legislation_annexes a join public.legislations l on l.id = a.legislation_id where l.city = 'Teresina' limit 1")).id
    await as(ADMIN, () => db.query('select public.save_cnae_rule($1::jsonb)', [JSON.stringify({ legislation_version_id: v2, cnae_code: '9999999', classification_id: classA, annex_id: other, conditions: [] })]))
  },
  /Anexo não pertence/,
)
await expectOk('regra por área (licença), por CBO e condição transcrita da norma', async () => {
  const vigilancia = (await one("select id from public.license_types where code = 'vigilancia'")).id
  areaRuleId = (
    await as(ADMIN, () =>
      one('select public.save_cnae_rule($1::jsonb) as id', [
        JSON.stringify({
          legislation_version_id: v2,
          cnae_code: '9999999',
          classification_id: classA,
          annex_id: annexII,
          license_type_id: vigilancia,
          notes: 'Observação da norma',
          conditions: [{ question_id: null, operator: 'eq', value: true, description: 'Desde que não haja manipulação (texto de teste)' }],
        }),
      ]),
    )
  ).id
  const row = await one('select annex_id, license_type_id, notes from public.cnae_rules where id = $1', [areaRuleId])
  assert(row.annex_id === annexII && row.license_type_id === vigilancia && row.notes === 'Observação da norma', JSON.stringify(row))
  assert((await one('select question_id from public.rule_conditions where rule_id = $1', [areaRuleId])).question_id === null, 'condição textual')
  await as(ADMIN, () => db.query('select public.save_cnae_rule($1::jsonb)', [JSON.stringify({ legislation_version_id: v2, cnae_code: null, cbo_code: '241005', classification_id: classB, conditions: [] })]))
  assert((await count("select count(*) from public.cnae_rules where cbo_code = '241005'")) === 1, 'regra por CBO')
})
await expectError(
  'condição sem pergunta e sem texto da norma é recusada',
  () => as(ADMIN, () => db.query('select public.save_cnae_rule($1::jsonb)', [JSON.stringify({ legislation_version_id: v2, cnae_code: '9999999', classification_id: classA, conditions: [{ question_id: null, operator: 'eq', value: true, description: ' ' }] })])),
  /rule_conditions_question_or_text|check constraint/,
)
await expectError(
  'regra não pode ser por CNAE e CBO ao mesmo tempo',
  () => as(ADMIN, () => db.query('select public.save_cnae_rule($1::jsonb)', [JSON.stringify({ legislation_version_id: v2, cnae_code: '9999999', cbo_code: '241005', classification_id: classA, conditions: [] })])),
  /cnae_rules_cnae_or_cbo|check constraint/,
)
await expectOk('versão registra a norma modificadora (redação dada por decreto de alteração)', async () => {
  const amendment = (
    await as(ADMIN, () =>
      one("insert into public.legislations (kind, number, year, title, level, uf, city, parent_legislation_id, relation) values ('decreto', '001', 2026, 'Alteração de teste', 'municipal', 'PI', 'Cidade Teste', $1, 'altera') returning id", [legislationId]),
    )
  ).id
  await as(ADMIN, () => db.query('select public.save_legislation_version($1::jsonb)', [JSON.stringify({ id: v2, legislation_id: legislationId, label: 'Redação de 2026', valid_from: '2026-01-01', amended_by_legislation_id: amendment })]))
  assert((await one('select amended_by_legislation_id from public.legislation_versions where id = $1', [v2])).amended_by_legislation_id === amendment, 'modificadora')
})
await expectError(
  'relação entre normas exige a norma relacionada',
  () => as(ADMIN, () => db.exec("insert into public.legislations (kind, number, year, title, level, uf, city, relation) values ('decreto', '2', 2026, 'x', 'municipal', 'PI', 'Cidade Teste', 'altera')")),
  /legislations_relation_check|check constraint/,
)

const publication = (target, extra = {}) =>
  JSON.stringify({
    legislation_id: legislationId,
    target,
    copy_from_version_id: null,
    exclude_rule_ids: [],
    deactivate_rule_ids: [],
    insert_rules: [],
    batch: { file_name: 'anexo-ii.xlsx', source_kind: 'xlsx', mode: 'parcial', rows_total: 1, counts: { encontrados: 1, novos: 1, alterados: 0, removidos: 0, inalterados: 0, condicoesModificadas: 0 } },
    ...extra,
  })
let v3, batchId
await expectError(
  'colaborador não publica importação de legislação',
  () => as(COLAB, () => db.query('select public.publish_rule_import($1::jsonb)', [publication({ kind: 'versao_existente', version_id: v2 }, { insert_rules: [{ cnae_code: '7777777', classification_id: classA, conditions: [] }] })])),
  /Somente administradores/,
)
await expectError(
  'importação sem alterações não é publicada',
  () => as(ADMIN, () => db.query('select public.publish_rule_import($1::jsonb)', [publication({ kind: 'versao_existente', version_id: v2 })])),
  /não tem alterações/,
)
await expectOk('publicação cria NOVA versão: encerra a anterior, copia as inalteradas, troca as alteradas e registra o lote', async () => {
  const activeBefore = await count('select count(*) from public.cnae_rules where legislation_version_id = $1 and active', [v2])
  const result = (
    await as(ADMIN, () =>
      one('select public.publish_rule_import($1::jsonb) as r', [
        publication(
          { kind: 'nova_versao', close_base_version: true, version: { label: 'Redação de 2027 (importada)', valid_from: '2027-01-01', highest_risk_prevails: true } },
          {
            copy_from_version_id: v2,
            exclude_rule_ids: [areaRuleId],
            insert_rules: [{ cnae_code: '9999999', classification_id: classB, annex_id: annexII, description: 'Nova redação', conditions: [{ question_id: null, operator: 'eq', value: true, description: 'Condição importada' }] }],
          },
        ),
      ]),
    )
  ).r
  v3 = result.version_id
  batchId = result.batch_id
  assert(result.inserted === 1, JSON.stringify(result))
  assert((await one('select valid_to::text from public.legislation_versions where id = $1', [v2])).valid_to === '2026-12-31', 'versão anterior encerrada')
  assert((await count('select count(*) from public.cnae_rules where legislation_version_id = $1 and active', [v2])) === activeBefore, 'versão anterior intacta')
  assert((await count('select count(*) from public.cnae_rules where legislation_version_id = $1', [v3])) === activeBefore, 'copiadas - excluída + nova')
  assert((await count("select count(*) from public.cnae_rules where legislation_version_id = $1 and description = 'Nova redação'", [v3])) === 1, 'regra nova')
  assert((await count('select count(*) from public.license_rules where legislation_version_id = $1', [v3])) >= 1, 'efeitos copiados')
  const batch = await one('select file_name, mode, published_by_name from public.legislation_import_batches where id = $1', [batchId])
  assert(batch.file_name === 'anexo-ii.xlsx' && batch.published_by_name === 'Admin Teste', JSON.stringify(batch))
})
await expectOk('publicação em versão existente desativa (não exclui) as regras substituídas', async () => {
  const target = (await one("select id from public.cnae_rules where legislation_version_id = $1 and description = 'Nova redação'", [v3])).id
  await as(ADMIN, () => db.query('select public.publish_rule_import($1::jsonb)', [publication({ kind: 'versao_existente', version_id: v3 }, { deactivate_rule_ids: [target], insert_rules: [{ cnae_code: '9999999', classification_id: classA, description: 'Correção', conditions: [] }] })]))
  assert((await one('select active from public.cnae_rules where id = $1', [target])).active === false, 'substituída desativada')
  assert((await count("select count(*) from public.cnae_rules where legislation_version_id = $1 and description = 'Correção' and active", [v3])) === 1, 'nova regra')
})
await expectError(
  'regra de outra versão não pode ser desativada pela publicação',
  () => as(ADMIN, () => db.query('select public.publish_rule_import($1::jsonb)', [publication({ kind: 'versao_existente', version_id: v3 }, { deactivate_rule_ids: [ruleId] })])),
  /não pertence à versão de destino/,
)
await expectError('registro de importação é imutável', () => db.exec(`update public.legislation_import_batches set file_name = 'x' where id = '${batchId}'`), /Histórico imutável/)
await expectError('importação com erro não grava nada (transação única)', async () => {
  const versions = await count('select count(*) from public.legislation_versions')
  try {
    await as(ADMIN, () =>
      db.query('select public.publish_rule_import($1::jsonb)', [
        publication({ kind: 'nova_versao', close_base_version: false, version: { label: 'Falha', valid_from: '2030-01-01' } }, { insert_rules: [{ cnae_code: '9999999', classification_id: '00000000-0000-0000-0000-000000000000', conditions: [] }] }),
      ]),
    )
  } finally {
    assert((await count('select count(*) from public.legislation_versions')) === versions, 'versão criada apesar do erro')
  }
}, /foreign key|violates/)

console.log('\nBiblioteca de legislação')
let documentId
await expectOk('documento oficial vinculado à regra (documento e página) e copiado para a nova versão', async () => {
  documentId = (
    await as(ADMIN, () =>
      one(
        "insert into public.legislation_documents (legislation_id, title, kind, edition, file_name, sha256, status) values ($1, 'Norma de teste — DOM', 'edicao_dom', 'DOM nº 1', 'teste.pdf', repeat('a', 64), 'oficial_confirmado') returning id",
        [legislationId],
      ),
    )
  ).id
  const rid = (
    await as(ADMIN, () =>
      one('select public.save_cnae_rule($1::jsonb) as id', [JSON.stringify({ legislation_version_id: v3, cnae_code: '6666666', classification_id: classA, source_document_id: documentId, source_page: 4, conditions: [] })]),
    )
  ).id
  const row = await one('select source_document_id, source_page from public.cnae_rules where id = $1', [rid])
  assert(row.source_document_id === documentId && row.source_page === 4, JSON.stringify(row))
})
await expectError('colaborador não cadastra documento na biblioteca', () =>
  as(COLAB, () => db.query("insert into public.legislation_documents (legislation_id, title) values ($1, 'x')", [legislationId])), /row-level security/)
await expectError('hash do documento precisa ser SHA-256', () =>
  as(ADMIN, () => db.query("insert into public.legislation_documents (legislation_id, title, sha256) values ($1, 'x', 'abc')", [legislationId])), /check constraint/)
await expectError('documento usado por regra não pode ser excluído', () => db.exec(`delete from public.legislation_documents where id = '${documentId}'`), /foreign key|violates/)
await expectOk('publicação grava os efeitos nas licenças aprovados (com o fundamento) e a fonte das regras', async () => {
  const vigilancia = (await one("select id from public.license_types where code = 'vigilancia'")).id
  const result = (
    await as(ADMIN, () =>
      one('select public.publish_rule_import($1::jsonb) as r', [
        publication(
          { kind: 'nova_versao', close_base_version: true, version: { label: 'Redação de 2028 (importada)', valid_from: '2028-01-01', highest_risk_prevails: true } },
          {
            copy_from_version_id: v3,
            insert_rules: [{ cnae_code: '5555555', classification_id: classA, source_document_id: documentId, source_page: 7, conditions: [] }],
            license_effects: [{ classification_id: classA, license_type_id: vigilancia, outcome: 'dispensada', notes: 'Art. 2º (teste)' }],
          },
        ),
      ]),
    )
  ).r
  const v4 = result.version_id
  const effect = await one('select outcome, notes from public.license_rules where legislation_version_id = $1 and license_type_id = $2 and classification_id = $3', [v4, vigilancia, classA])
  assert(effect.outcome === 'dispensada' && effect.notes === 'Art. 2º (teste)', JSON.stringify(effect))
  assert((await count("select count(*) from public.cnae_rules where legislation_version_id = $1 and cnae_code = '6666666' and source_page = 4", [v4])) === 1, 'fonte copiada')
  assert((await count("select count(*) from public.cnae_rules where legislation_version_id = $1 and cnae_code = '5555555' and source_document_id = $2", [v4, documentId])) === 1, 'fonte da nova regra')
})

let runId
const simulation = () =>
  JSON.stringify({
    company_id: companyId,
    company_name: 'Padaria Teste LTDA',
    cnpj: '11222333000181',
    uf: 'PI',
    city: 'Teresina',
    reference_date: '2025-06-30',
    overall_status: 'classificada',
    classification_id: classA,
    classification_name: 'Baixo Risco A',
    classification_tone: 'green',
    confidence: 'completa',
    engine_version: '1.0.0',
    cnaes: [{ code: '9999999', description: 'CNAE de teste', primary: true }],
    result: { overall: { status: 'classificada' } },
    evaluations: [{ cnae_code: '9999999', description: 'CNAE de teste', is_primary: true, general: true, status: 'classificada', classification_id: classA, cnae_rule_id: ruleId, legislation_version_id: v1 }],
    answers: [{ question_id: questionId, question_code: 'area_teste_m2', question_text: 'Área utilizada', value: 120 }],
    licenses: [{ license_type_id: alvara, outcome: 'dispensada', summary: 'Dispensa prevista.' }],
  })
await expectError('perfil Consulta não grava simulação', () => as(READER, () => db.query('select public.save_simulation($1::jsonb)', [simulation()])), /row-level security/)
await expectOk('colaborador grava simulação com CNAEs, respostas e resultado por licença', async () => {
  const run = await as(COLAB, () => one('select * from public.save_simulation($1::jsonb)', [simulation()]))
  runId = run.id
  assert(Number(run.number) >= 1 && run.user_name === 'Colaborador Teste', JSON.stringify(run))
  assert((await count('select count(*) from public.simulation_cnaes where run_id = $1', [runId])) === 1, 'cnaes')
  assert((await count('select count(*) from public.simulation_answers where run_id = $1', [runId])) === 1, 'respostas')
  assert((await count('select count(*) from public.simulation_results where run_id = $1', [runId])) === 1, 'licenças')
})
await expectOk('simulação com enquadramento condicionado e resposta a condição transcrita da norma', async () => {
  const payload = JSON.parse(simulation())
  payload.overall_status = 'condicionada'
  payload.confidence = 'condicionada'
  payload.evaluations[0].status = 'condicionada'
  payload.answers.push({ question_id: null, question_code: 'texto:abc123', question_text: 'Desde que não haja manipulação (texto de teste)', value: true })
  const run = await as(COLAB, () => one('select * from public.save_simulation($1::jsonb)', [JSON.stringify(payload)]))
  assert(run.overall_status === 'condicionada', run.overall_status)
  assert((await count('select count(*) from public.simulation_answers where run_id = $1 and question_id is null', [run.id])) === 1, 'resposta textual')
})
await expectError('histórico de simulações é imutável', () => db.exec(`update public.simulation_runs set city = 'Outra' where id = '${runId}'`), /Histórico imutável/)
await expectError('regra usada em simulação não pode ser excluída (nem pelo dono do banco)', () => db.exec(`delete from public.cnae_rules where id = '${ruleId}'`), /foreign key|violates/)
await expectError('versão usada em simulação não pode ser excluída', () => db.exec(`delete from public.legislation_versions where id = '${v1}'`), /foreign key|violates/)
await expectOk('aplicar à empresa: atualiza e inclui licenças, registra o fundamento, não exclui nada', async () => {
  const before = await count('select count(*) from public.company_licenses where company_id = $1', [companyId])
  const vigilancia = (await one("select id from public.license_types where code = 'vigilancia'")).id
  const changes = JSON.stringify([
    { license_type_id: alvara, applicability: 'dispensada', note: 'Simulação nº 1: Dispensado.' },
    { license_type_id: vigilancia, applicability: 'em_analise', note: 'Simulação nº 1: Necessita análise.' },
  ])
  await as(COLAB, () => db.query('select public.apply_simulation($1, $2, $3::jsonb)', [runId, companyId, changes]))
  const a = await one('select applicability, notes from public.company_licenses where company_id = $1 and license_type_id = $2', [companyId, alvara])
  assert(a.applicability === 'dispensada' && a.notes.includes('Simulação nº 1'), JSON.stringify(a))
  assert((await count('select count(*) from public.company_licenses where company_id = $1', [companyId])) === before + 1, 'inclusão')
  assert((await count('select count(*) from public.simulation_applications where run_id = $1', [runId])) === 1, 'registro da aplicação')
  assert((await count("select count(*) from public.audit_logs where table_name = 'company_licenses' and new_values ->> 'applicability' = 'dispensada'")) === 1, 'auditoria')
})
await expectError(
  'perfil Consulta não aplica simulação à empresa',
  () => as(READER, () => db.query('select public.apply_simulation($1, $2, $3::jsonb)', [runId, companyId, JSON.stringify([{ license_type_id: bombeiros, applicability: 'dispensada', note: 'x' }])])),
  /row-level security/,
)

console.log('\nExcluir empresa com histórico')
await expectError('colaborador não vê o resumo do histórico', () => as(COLAB, () => db.query('select public.company_history_counts($1)', [companyId])), /administrador/)
await expectError('colaborador não exclui empresa com histórico', () => as(COLAB, () => db.query("select public.purge_company($1, 'EXCLUIR')", [companyId])), /administrador/)
await expectError('administrador precisa digitar EXCLUIR', () => as(ADMIN, () => db.query("select public.purge_company($1, 'sim')", [companyId])), /digite EXCLUIR/)
await expectError('fora da exclusão, a consulta continua imutável', () => db.exec(`delete from public.license_consultations where id = '${C1}'`), /Histórico imutável/)
await expectOk('administrador exclui a empresa e todo o histórico dela, com uma linha de resumo na auditoria', async () => {
  const resumo = (await as(ADMIN, () => one('select public.company_history_counts($1) as c', [companyId]))).c
  assert(resumo.consultas >= 2 && resumo.taxas >= 1 && resumo.simulacoes >= 1 && resumo.alertas >= 1, JSON.stringify(resumo))
  const auditBefore = await count('select count(*) from public.audit_logs')
  const out = (await as(ADMIN, () => one("select public.purge_company($1, ' excluir ') as r", [companyId]))).r
  assert(out.apagados.consultas === resumo.consultas, JSON.stringify(out))
  assert(Array.isArray(out.arquivos['license-documents']) && Array.isArray(out.arquivos['fee-documents']), JSON.stringify(out.arquivos))
  for (const table of ['companies', 'company_licenses', 'license_consultations', 'license_changes', 'license_documents', 'alerts', 'company_fees', 'simulation_runs', 'simulation_applications', 'company_portal_access', 'portal_fee_jobs', 'fee_reviews', 'portal_guides', 'portal_statements']) {
    const column = table === 'companies' ? 'id' : 'company_id'
    assert((await count(`select count(*) from public.${table} where ${column} = $1`, [companyId])) === 0, `sobrou em ${table}`)
  }
  assert((await count('select count(*) from public.simulation_results where run_id = $1', [runId])) === 0, 'sobrou resultado de simulação')
  assert((await count('select count(*) from public.audit_logs')) === auditBefore + 1, 'auditoria deveria ganhar só a linha de resumo')
  const log = await one("select * from public.audit_logs where action = 'empresa_excluida_com_historico'")
  assert(log.user_id === ADMIN && log.old_values.cnpj === '11222333000181' && log.old_values.apagados.consultas === resumo.consultas, JSON.stringify(log))
  assert((await one("select current_setting('app.company_purge', true) as v")).v !== 'on', 'trava ficou ligada')
})
await expectError('a auditoria continua sem poder ser apagada', () => db.exec("delete from public.audit_logs where action = 'empresa_excluida_com_historico'"), /Histórico imutável/)
await expectError('empresa já excluída: avisa que não existe', () => as(ADMIN, () => db.query("select public.purge_company($1, 'EXCLUIR')", [companyId])), /não encontrada/)

console.log(failures ? `\n${failures} falha(s).` : '\nTudo certo.')
process.exit(failures ? 1 : 0)
