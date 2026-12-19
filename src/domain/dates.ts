import type { ISODate, ISODateTime } from './types'

const DAY_MS = 86_400_000

function parseISODate(date: ISODate): number {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number)
  return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1)
}

/** Data local de hoje em `YYYY-MM-DD`. */
export function todayISO(now: Date = new Date()): ISODate {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Data de hoje num fuso específico (servidores rodam em UTC). */
export function todayISOInTimeZone(timeZone: string, now: Date = new Date()): ISODate {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** Dias corridos de `from` até `to` (negativo se `to` já passou). */
export function daysBetween(from: ISODate, to: ISODate): number {
  return Math.round((parseISODate(to) - parseISODate(from)) / DAY_MS)
}

export function addDays(date: ISODate, days: number): ISODate {
  return new Date(parseISODate(date) + days * DAY_MS).toISOString().slice(0, 10)
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/** Soma meses de calendário; o dia que não existe no mês vira o último dia (31/01 + 1 mês = 28/02). */
export function addMonths(date: ISODate, months: number): ISODate {
  const [y = 1970, m = 1, d = 1] = date.slice(0, 10).split('-').map(Number)
  const total = m - 1 + months
  const year = y + Math.floor(total / 12)
  const month = ((total % 12) + 12) % 12
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return `${year}-${pad2(month + 1)}-${pad2(Math.min(d, lastDay))}`
}

/** Diferença de calendário entre duas datas, em anos, meses e dias (a ordem não importa). */
export function calendarDiff(a: ISODate, b: ISODate): { years: number; months: number; days: number } {
  const [from, to] = a.slice(0, 10) <= b.slice(0, 10) ? [a.slice(0, 10), b.slice(0, 10)] : [b.slice(0, 10), a.slice(0, 10)]
  const [fy = 0, fm = 0] = from.split('-').map(Number)
  const [ty = 0, tm = 0] = to.split('-').map(Number)
  let months = (ty - fy) * 12 + (tm - fm)
  if (addMonths(from, months) > to) months -= 1
  const days = daysBetween(addMonths(from, months), to)
  return { years: Math.floor(months / 12), months: months % 12, days }
}

const unit = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Tempo entre duas datas por extenso: "3 meses e 5 dias", "1 ano e 2 meses", "12 dias". */
export function formatCalendarSpan(a: ISODate, b: ISODate): string {
  const { years, months, days } = calendarDiff(a, b)
  const parts: string[] = []
  if (years) parts.push(unit(years, 'ano', 'anos'))
  if (months) parts.push(unit(months, 'mês', 'meses'))
  if (days || parts.length === 0) parts.push(unit(days, 'dia', 'dias'))
  const last = parts.pop() ?? ''
  return parts.length ? `${parts.join(', ')} e ${last}` : last
}

/** Tempo entre o vencimento e hoje, a partir dos dias restantes (negativo quando já venceu). */
export function formatExpirationSpan(expiresAt: ISODate, daysRemaining: number): string {
  return formatCalendarSpan(expiresAt, addDays(expiresAt, -daysRemaining))
}

export function isValidISODate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const t = parseISODate(value)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value
}

/** Combina uma data ISO com hora local `HH:mm`, devolvendo ISO com fuso. */
export function combineLocalDateTime(date: ISODate, time: string): ISODateTime {
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time.split(':').map(Number)
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0).toISOString()
}
