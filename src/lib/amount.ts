import { describeDays, scheduledDays } from './calendar'
import { addMonths } from './month'
import type { Amount, Month, Period } from './types'

/**
 * Le classeur ramenait chaque dépense au mois à la main : `540/12`, `150/3`, `15+11`.
 * L'application garde la saisie d'origine et fait la division elle-même, pour
 * que le montant reste lisible tel qu'on le connaît (une prime annuelle, un panier de courses).
 */

/** Par combien diviser le montant saisi pour obtenir le mois. */
export const PERIOD_DIVISOR: Record<Period, number> = {
  monthly: 1,
  quarterly: 3,
  semiannual: 6,
  annual: 12,
  biennial: 24,
}

export const PERIOD_LABELS: Record<Period, string> = {
  monthly: 'par mois',
  quarterly: 'par trimestre',
  semiannual: 'par semestre',
  annual: 'par an',
  biennial: 'tous les 2 ans',
}

/** Les périodicités, dans l'ordre où le bouton d'un item les fait défiler. */
export const PERIODS: readonly Period[] = ['monthly', 'quarterly', 'semiannual', 'annual', 'biennial']

/** Le nom court d'une périodicité, celui du sélecteur et du bouton d'un item. */
export const PERIOD_SHORT: Record<Period, string> = {
  monthly: 'Mois',
  quarterly: 'Trim.',
  semiannual: 'Sem.',
  annual: 'An',
  biennial: '2 ans',
}

/**
 * Comment juger ce qu'on a payé pour une dépense à épargner : sa période (3, 6, 12, 24 mois ; la
 * plus longue de ses items) pour une dépense PÉRIODIQUE, jugée sur l'année civile (cf. `yearlyAmount`
 * et `spendingSummary`) ; `null` pour un montant au mois (ou par jour), jugé sur sa durée comme
 * l'épargne d'un projet.
 */
export function judgedMonths(amount: Amount): number | null {
  if (amount.kind === 'items') {
    const longest = Math.max(...amount.items.map((item) => PERIOD_DIVISOR[item.period ?? 'monthly']))
    return longest > 1 ? longest : null
  }
  if (amount.kind === 'monthly' || amount.kind === 'days' || amount.kind === 'dates' || amount.kind === 'none') return null
  return PERIOD_DIVISOR[amount.kind]
}

/**
 * Le budget d'une dépense périodique pour une ANNÉE entière, quel que soit son rythme (120 € par
 * semestre : 240 €) : `annual`, qui revient chaque année, et `biennial`, ses montants sur 2 ans, en
 * entier — ce qui a servi l'année d'avant s'en retire (cf. `judgedOverYear`).
 */
export function yearlyAmount(amount: Amount, month: Month): { annual: number; biennial: number } {
  if (amount.kind === 'biennial') return { annual: 0, biennial: amount.value }
  if (amount.kind !== 'items') return { annual: 12 * monthlyAmount(amount, month), biennial: 0 }
  const biennial = amount.items.filter((item) => item.period === 'biennial')
  const annual = amount.items.filter((item) => item.period !== 'biennial')
  return { annual: 12 * monthlyAmount({ kind: 'items', items: annual }, month), biennial: biennial.reduce((sum, item) => sum + item.amount, 0) }
}

/**
 * Le budget d'un mois. Chaque item a sa périodicité (mensuelle par défaut) : un abonnement annuel
 * et un mensuel se somment au mois. Un prix par jour se multiplie par le nombre de ses jours dans
 * CE mois (cf. calendar.ts) : il faut le mois.
 */
export function monthlyAmount(amount: Amount, month: Month): number {
  if (amount.kind === 'none') return 0
  if (amount.kind === 'days') return Math.round(amount.value * scheduledDays(month, amount) * 100) / 100
  if (amount.kind === 'dates') return Math.round(amount.value * datesIn(amount.dates, month) * 100) / 100
  if (amount.kind === 'items') return amount.items.reduce((sum, item) => sum + item.amount / PERIOD_DIVISOR[item.period ?? 'monthly'], 0)
  return amount.value / PERIOD_DIVISOR[amount.kind]
}

/** Le nombre de jours choisis d'un mois. */
export function datesIn(dates: readonly string[], month: Month): number {
  return dates.filter((date) => date.startsWith(month)).length
}

/** Un montant qui peut se facturer le mois suivant : au mois, par jour, ou des items tous mensuels. */
export function billable(amount: Amount): boolean {
  return amount.kind === 'monthly' || amount.kind === 'days' || amount.kind === 'dates' || (amount.kind === 'items' && amount.items.every((item) => (item.period ?? 'monthly') === 'monthly'))
}

/** Le mois qui se paie en `month` : le mois d'avant, pour une dépense facturée le mois suivant. */
export function billedMonth(amount: { billedNextMonth?: boolean }, month: Month): Month {
  return amount.billedNextMonth ? addMonths(month, -1) : month
}

/** « 540,00 € par an » ou « 3 items », ce qui a été saisi, pour la liste. */
export function describeAmount(amount: Amount, formatEuro: (value: number) => string): string {
  if (amount.kind === 'none') return 'plus budgété'
  if (amount.kind === 'items') return `${amount.items.length} ${amount.items.length > 1 ? 'items' : 'item'}`
  if (amount.kind === 'monthly') return ''
  if (amount.kind === 'dates') return `${formatEuro(amount.value)} par jour, ${amount.dates.length} jour${amount.dates.length > 1 ? 's' : ''} choisi${amount.dates.length > 1 ? 's' : ''}`
  if (amount.kind === 'days') {
    const during = amount.schoolZone && amount.duringSchoolHolidays ? `, pendant les vacances zone ${amount.schoolZone}` : ''
    const except = [amount.skipPublicHolidays && 'jours fériés', !during && amount.schoolZone && `vacances zone ${amount.schoolZone}`].filter(Boolean)
    return `${formatEuro(amount.value)} par jour, ${describeDays(amount.days)}${during}${except.length > 0 ? `, sauf ${except.join(' et ')}` : ''}`
  }
  return `${formatEuro(amount.value)} ${PERIOD_LABELS[amount.kind]}`
}
