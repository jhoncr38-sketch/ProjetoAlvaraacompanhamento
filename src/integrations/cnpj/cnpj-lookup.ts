import { AppError } from '@/data/errors'
import { normalizeCnpj } from '@/domain/cnpj'
import type { Address } from '@/domain/types'

export interface CnpjLookupResult {
  legalName: string
  tradeName: string
  mainCnae: string | null
  secondaryCnaes: string[]
  address: Address
  phone: string
  email: string
  /** Situação cadastral na Receita (ATIVA, BAIXADA, INAPTA…), quando a fonte informa. */
  situation?: string
  /** Descrição de cada CNAE (código com 7 dígitos → texto), quando a fonte informa. */
  cnaeDescriptions?: Record<string, string>
}

/** Preenchimento automático do cadastro a partir do CNPJ. */
export interface CnpjLookupProvider {
  readonly name: string
  readonly available: boolean
  lookup(cnpj: string): Promise<CnpjLookupResult>
}

export const pendingCnpjLookup: CnpjLookupProvider = {
  name: 'Consulta de CNPJ',
  available: false,
  async lookup() {
    throw new AppError('INTEGRATION_PENDING', 'INTEGRAÇÃO PENDENTE — consulta de CNPJ. Preencha os dados manualmente.')
  },
}

/** Apenas para o modo demonstração: devolve dados claramente fictícios. */
export const demoCnpjLookup: CnpjLookupProvider = {
  name: 'Simulação (demonstração)',
  available: true,
  async lookup(cnpj) {
    const digits = normalizeCnpj(cnpj)
    if (digits.length !== 14) throw new AppError('VALIDATION', 'Informe os 14 caracteres do CNPJ.')
    await new Promise((r) => setTimeout(r, 400))
    return {
      legalName: `Empresa Demonstração ${digits.slice(0, 4)} LTDA`,
      tradeName: `Demonstração ${digits.slice(0, 4)}`,
      mainCnae: '5611201',
      secondaryCnaes: ['5611203'],
      address: {
        street: 'Rua Exemplo',
        number: '100',
        complement: '',
        district: 'Centro',
        city: 'Teresina',
        state: 'PI',
        zipCode: '64000-000',
      },
      phone: '(86) 3000-0000',
      email: 'contato@demonstracao.exemplo.com.br',
    }
  },
}

// ---------------------------------------------------------------------------
// Dados públicos da Receita Federal (CNPJ)
// BrasilAPI e, se ela estiver fora do ar, Minha Receita: as duas devolvem o mesmo formato,
// são gratuitas, não exigem chave e aceitam chamadas direto do navegador.
// ---------------------------------------------------------------------------

export const RECEITA_SOURCES = [
  { name: 'BrasilAPI', url: (cnpj: string) => `https://brasilapi.com.br/api/cnpj/v1/${cnpj}` },
  { name: 'Minha Receita', url: (cnpj: string) => `https://minhareceita.org/${cnpj}` },
] as const

const TIMEOUT_MS = 8000

export interface ReceitaPayload {
  razao_social?: string | null
  nome_fantasia?: string | null
  descricao_situacao_cadastral?: string | null
  cnae_fiscal?: number | string | null
  cnae_fiscal_descricao?: string | null
  cnaes_secundarios?: { codigo?: number | string | null; descricao?: string | null }[] | null
  descricao_tipo_de_logradouro?: string | null
  logradouro?: string | null
  numero?: string | null
  complemento?: string | null
  bairro?: string | null
  municipio?: string | null
  uf?: string | null
  cep?: string | number | null
  ddd_telefone_1?: string | null
  email?: string | null
}

const clean = (v: unknown) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())

function cnaeCode(v: unknown): string | null {
  const digits = clean(v).replace(/\D/g, '')
  if (!digits || /^0+$/.test(digits)) return null
  const code = digits.padStart(7, '0')
  return code.length === 7 ? code : null
}

function formatPhone(v: unknown): string {
  const d = clean(v).replace(/\D/g, '')
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`
  return clean(v)
}

function formatCep(v: unknown): string {
  const d = clean(v).replace(/\D/g, '')
  return d.length === 8 ? `${d.slice(0, 5)}-${d.slice(5)}` : clean(v)
}

const LOWER_WORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'e'])

/** "SAO JOSE DO PIAUI" → "Sao Jose do Piaui" (a Receita grava municípios em maiúsculas). */
function titleCase(v: string): string {
  return v
    .toLowerCase()
    .split(' ')
    .map((w, i) => (i > 0 && LOWER_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
}

function street(tipo: string, logradouro: string): string {
  if (!tipo) return logradouro
  if (!logradouro) return tipo
  return new RegExp(`(^|\\s)${tipo}(\\s|$)`, 'i').test(logradouro) ? logradouro : `${tipo} ${logradouro}`
}

/** Converte a resposta da BrasilAPI / Minha Receita para o formato do cadastro. */
export function mapReceitaPayload(p: ReceitaPayload): CnpjLookupResult {
  const mainCnae = cnaeCode(p.cnae_fiscal)
  const cnaeDescriptions: Record<string, string> = {}
  if (mainCnae && clean(p.cnae_fiscal_descricao)) cnaeDescriptions[mainCnae] = clean(p.cnae_fiscal_descricao)
  const secondaryCnaes: string[] = []
  for (const item of p.cnaes_secundarios ?? []) {
    const code = cnaeCode(item?.codigo)
    if (!code || code === mainCnae || secondaryCnaes.includes(code)) continue
    secondaryCnaes.push(code)
    if (clean(item?.descricao)) cnaeDescriptions[code] = clean(item?.descricao)
  }
  const numero = clean(p.numero)
  return {
    legalName: clean(p.razao_social),
    tradeName: clean(p.nome_fantasia),
    mainCnae,
    secondaryCnaes,
    address: {
      street: street(clean(p.descricao_tipo_de_logradouro), clean(p.logradouro)),
      number: /^S\/?N$/i.test(numero) ? 'S/N' : numero,
      complement: clean(p.complemento),
      district: clean(p.bairro),
      city: titleCase(clean(p.municipio)),
      state: clean(p.uf).toUpperCase(),
      zipCode: formatCep(p.cep),
    },
    phone: formatPhone(p.ddd_telefone_1),
    email: clean(p.email).toLowerCase(),
    situation: clean(p.descricao_situacao_cadastral).toUpperCase() || undefined,
    cnaeDescriptions,
  }
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

export function createReceitaCnpjLookup(fetchImpl: FetchLike = (input, init) => fetch(input, init)): CnpjLookupProvider {
  return {
    name: 'Receita Federal (dados públicos)',
    available: true,
    async lookup(rawCnpj) {
      const cnpj = normalizeCnpj(rawCnpj)
      if (cnpj.length !== 14) throw new AppError('VALIDATION', 'Informe os 14 caracteres do CNPJ.')

      let lastError: unknown
      for (const source of RECEITA_SOURCES) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
        try {
          const res = await fetchImpl(source.url(cnpj), { signal: controller.signal, headers: { Accept: 'application/json' } })
          if (res.status === 404 || res.status === 400) {
            throw new AppError('NOT_FOUND', 'CNPJ não encontrado na base pública da Receita Federal. Confira o número ou preencha os dados manualmente.')
          }
          if (!res.ok) {
            lastError = new Error(`${source.name} respondeu ${res.status}`)
            continue
          }
          return mapReceitaPayload((await res.json()) as ReceitaPayload)
        } catch (error) {
          if (error instanceof AppError) throw error
          lastError = error
        } finally {
          clearTimeout(timer)
        }
      }
      throw new AppError(
        'NETWORK',
        'Não foi possível consultar o CNPJ agora (serviço fora do ar ou sem internet). Tente de novo em alguns minutos ou preencha os dados manualmente.',
        lastError,
      )
    },
  }
}

export const receitaCnpjLookup = createReceitaCnpjLookup()

/** Demonstração usa dados fictícios; com Supabase, os dados públicos da Receita. */
export function cnpjLookupFor(mode: 'demo' | 'supabase'): CnpjLookupProvider {
  return mode === 'demo' ? demoCnpjLookup : receitaCnpjLookup
}
