import { describe, expect, it, vi } from 'vitest'
import { AppError } from '@/data/errors'
import { cnpjLookupFor, createReceitaCnpjLookup, demoCnpjLookup, mapReceitaPayload, receitaCnpjLookup, type ReceitaPayload } from './cnpj-lookup'

// Formato real da BrasilAPI / Minha Receita (resposta pública do CNPJ do Banco do Brasil, resumida).
const BB: ReceitaPayload = {
  razao_social: 'BANCO DO BRASIL SA',
  nome_fantasia: 'DIRECAO GERAL',
  descricao_situacao_cadastral: 'ATIVA',
  cnae_fiscal: 6422100,
  cnae_fiscal_descricao: 'Bancos múltiplos, com carteira comercial',
  cnaes_secundarios: [
    { codigo: 6499999, descricao: 'Outras atividades de serviços financeiros' },
    { codigo: 6499999, descricao: 'duplicado' },
    { codigo: 0, descricao: '' },
  ],
  descricao_tipo_de_logradouro: 'QUADRA',
  logradouro: 'SAUN QUADRA 5 BLOCO B',
  numero: 'SN',
  complemento: 'ANDAR T I',
  bairro: 'ASA NORTE',
  municipio: 'BRASILIA',
  uf: 'DF',
  cep: '70040912',
  ddd_telefone_1: '6134939002',
  email: null,
}

const json = (status: number, body: unknown = {}) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))

describe('mapReceitaPayload', () => {
  it('converte a resposta da Receita para o formato do cadastro', () => {
    const r = mapReceitaPayload(BB)
    expect(r.legalName).toBe('BANCO DO BRASIL SA')
    expect(r.tradeName).toBe('DIRECAO GERAL')
    expect(r.mainCnae).toBe('6422100')
    expect(r.secondaryCnaes).toEqual(['6499999'])
    expect(r.cnaeDescriptions).toEqual({ '6422100': 'Bancos múltiplos, com carteira comercial', '6499999': 'Outras atividades de serviços financeiros' })
    expect(r.address).toEqual({
      street: 'SAUN QUADRA 5 BLOCO B',
      number: 'S/N',
      complement: 'ANDAR T I',
      district: 'ASA NORTE',
      city: 'Brasilia',
      state: 'DF',
      zipCode: '70040-912',
    })
    expect(r.phone).toBe('(61) 3493-9002')
    expect(r.email).toBe('')
    expect(r.situation).toBe('ATIVA')
  })

  it('junta o tipo de logradouro e escreve o município com iniciais maiúsculas', () => {
    const r = mapReceitaPayload({
      descricao_tipo_de_logradouro: 'RUA',
      logradouro: 'DESEMBARGADOR FREITAS',
      municipio: 'SAO JOSE DO PIAUI',
      ddd_telefone_1: '86999998888',
      email: 'CONTATO@EXEMPLO.COM.BR',
      cnae_fiscal: '1091102',
    })
    expect(r.address.street).toBe('RUA DESEMBARGADOR FREITAS')
    expect(r.address.city).toBe('Sao Jose do Piaui')
    expect(r.phone).toBe('(86) 99999-8888')
    expect(r.email).toBe('contato@exemplo.com.br')
    expect(r.mainCnae).toBe('1091102')
  })

  it('resposta vazia não quebra', () => {
    const r = mapReceitaPayload({})
    expect(r.legalName).toBe('')
    expect(r.mainCnae).toBeNull()
    expect(r.secondaryCnaes).toEqual([])
    expect(r.situation).toBeUndefined()
  })
})

describe('consulta de CNPJ na Receita', () => {
  it('usa a BrasilAPI com o CNPJ sem pontuação', async () => {
    const fetchImpl = vi.fn(() => json(200, BB))
    const r = await createReceitaCnpjLookup(fetchImpl).lookup('00.000.000/0001-91')
    expect(r.legalName).toBe('BANCO DO BRASIL SA')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(fetchImpl.mock.calls[0]).toEqual(['https://brasilapi.com.br/api/cnpj/v1/00000000000191', expect.anything()])
  })

  it('CNPJ inexistente: avisa sem tentar a outra fonte', async () => {
    const fetchImpl = vi.fn(() => json(404, { message: 'not found' }))
    await expect(createReceitaCnpjLookup(fetchImpl).lookup('00000000000191')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('BrasilAPI fora do ar: usa a Minha Receita', async () => {
    const fetchImpl = vi.fn((url: string) => (url.includes('brasilapi') ? json(503) : json(200, BB)))
    const r = await createReceitaCnpjLookup(fetchImpl).lookup('00000000000191')
    expect(r.mainCnae).toBe('6422100')
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual(['https://brasilapi.com.br/api/cnpj/v1/00000000000191', 'https://minhareceita.org/00000000000191'])
  })

  it('sem internet nas duas fontes: erro de rede com mensagem clara', async () => {
    const fetchImpl = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')))
    const error = await createReceitaCnpjLookup(fetchImpl).lookup('00000000000191').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AppError)
    expect(error).toMatchObject({ code: 'NETWORK' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('CNPJ incompleto não chega a consultar', async () => {
    const fetchImpl = vi.fn(() => json(200, BB))
    await expect(createReceitaCnpjLookup(fetchImpl).lookup('123')).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('demonstração continua com dados fictícios; Supabase usa a Receita', () => {
    expect(cnpjLookupFor('demo')).toBe(demoCnpjLookup)
    expect(cnpjLookupFor('supabase')).toBe(receitaCnpjLookup)
  })
})
