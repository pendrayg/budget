import { judgedMonths } from './amount'
import { budgetAt, versionMonthly, versionsOf } from './budget'
import { addMonths } from './month'
import { categoryScope, type Scope } from './scope'
import { amountIn, judgedOverYear, spendingMonths, spendingSummary } from './spending'
import type { Category, Month, State } from './types'

/**
 * L'argent MIS DE CÔTÉ, dépense par dépense : ce que chacune a sur le compte épargne. Deux sortes
 * de dépenses y vivent, avec le même moteur : les ENVELOPPES (une charge qui revient — le coiffeur,
 * les cadeaux, la taxe foncière), sans fin, et les PROJETS (cf. projects.ts), qui mènent un total à
 * une date.
 *
 * Le disponible est le solde de départ (`Category.opening`, saisi), plus les versements, moins le
 * payé. Un versement est la mensualité d'un mois importé, au prorata de ce qui a été viré vers
 * l'épargne ce mois-là face au « à épargner » (plafonné à 100 %). Seuls les virements VERS
 * l'épargne comptent : un retour d'argent (un « Versement épargne » négatif) paie une dépense qui
 * est déjà retirée de son enveloppe, ou corrige un virement trop gros que le plafond ignore déjà.
 */

const cents = (value: number) => Math.round(value * 100) / 100 || 0

/** L'état est immuable : ce qu'on calcule d'un mois vaut tant que l'état est le même. */
const shareCache = new WeakMap<State, Map<string, number>>()

/**
 * La part du « à épargner » d'un mois réellement virée vers l'épargne, de 0 à 1 ; 0 si le mois n'est
 * pas importé. `after` et `until` la bornent à un jour : les virements d'après lui, ou jusqu'à lui.
 */
export function fundedShare(state: State, month: Month, scope: Scope, { after = '', until = '9999' }: { after?: string; until?: string } = {}): number {
  let shares = shareCache.get(state)
  if (!shares) shareCache.set(state, (shares = new Map()))
  const key = `${month}|${scope ?? ''}|${after}|${until}`
  const known = shares.get(key)
  if (known !== undefined) return known
  let share = 0
  if (spendingMonths(state, scope).includes(month)) {
    const { transfers, toSave } = spendingSummary(state, month, scope).savings
    const sent = transfers.filter((t) => t.date > after && t.date <= until).reduce((sum, t) => sum + Math.max(0, t.amount), 0)
    share = toSave > 0 ? Math.min(1, sent / toSave) : 0
  }
  shares.set(key, share)
  return share
}

/** Vrai si la dépense est, ce mois-là, dans une catégorie à épargner : payée de l'épargne, pas du courant. */
function savedAt(state: State, categoryId: string, month: Month): boolean {
  const version = budgetAt(state, categoryId, month)
  if (!version) return false
  return state.groups.find((group) => group.id === version.groupId)?.save ?? version.save
}

/** Les versements d'une dépense, de `from` à `upTo` compris ; les virements jusqu'au jour `after` n'y sont pas. */
function contributed(state: State, categoryId: string, from: Month, upTo: Month, after?: string): number {
  const scope = categoryScope(state, categoryId)
  let total = 0
  for (let month = from; month <= upTo; month = addMonths(month, 1)) {
    const version = budgetAt(state, categoryId, month)
    const monthly = version && savedAt(state, categoryId, month) ? versionMonthly(version, month) : 0
    if (monthly > 0) total += monthly * fundedShare(state, month, scope, { after })
  }
  return total
}

/** Le solde de départ d'une dépense, s'il vaut pour la fin de `upTo` : saisi ce mois-là, avant, ou le mois d'après. */
function openingAt(state: State, categoryId: string, upTo: Month) {
  const opening = state.categories.find((category) => category.id === categoryId)?.opening
  return opening && opening.date.slice(0, 7) <= addMonths(upTo, 1) ? opening : undefined
}

/**
 * Tout ce qui a été mis de côté pour une dépense, payé ou non, jusqu'à `upTo` compris. Un solde de
 * départ est ce qui RESTE à sa date : ce qui était payé avant s'y ajoute.
 */
export function savedFor(state: State, categoryId: string, upTo: Month): number {
  const opening = openingAt(state, categoryId, upTo)
  if (opening) {
    const before = state.transactions.filter((t) => t.date <= opening.date).reduce((sum, t) => sum + amountIn(t, categoryId), 0)
    return opening.amount + before + contributed(state, categoryId, opening.date.slice(0, 7), upTo, opening.date)
  }
  const first = versionsOf(state, categoryId)[0]
  return first ? contributed(state, categoryId, first.from, upTo) : 0
}

/** Ce qu'une dépense a sur l'épargne à la fin de `upTo` : départ, plus versements, moins payé. Négatif, on a payé plus que mis de côté. */
export function available(state: State, categoryId: string, upTo: Month): number {
  const opening = openingAt(state, categoryId, upTo)
  const from = opening?.date.slice(0, 7) ?? versionsOf(state, categoryId)[0]?.from
  if (!from) return 0
  const paid = state.transactions
    .filter((t) => (opening ? t.date > opening.date : t.date.slice(0, 7) >= from) && t.date.slice(0, 7) <= upTo && savedAt(state, categoryId, t.date.slice(0, 7)))
    .reduce((sum, t) => sum + amountIn(t, categoryId), 0)
  return cents((opening?.amount ?? 0) + contributed(state, categoryId, from, upTo, opening?.date) - paid)
}

/** La part du virement de `month` déjà comprise dans le solde de départ d'une dépense, saisi ce mois-là. */
export function openingShare(state: State, categoryId: string, month: Month): number {
  const opening = openingAt(state, categoryId, month)
  return opening?.date.startsWith(month) ? fundedShare(state, month, categoryScope(state, categoryId), { until: opening.date }) : 0
}

export interface Envelope {
  category: Category
  available: number
  /** Une dépense périodique : ce qui est payé depuis janvier, face à son budget de l'année. */
  year?: { spent: number; budget: number }
}

/**
 * La jauge d'une enveloppe, en parts (0 à 1) de son budget de l'année : le payé, puis ce qui est de
 * côté pour payer la suite ; le vide est encore à épargner. Budget dépassé, elle est pleine (`over`).
 */
export function gaugeOf({ available, year }: Pick<Envelope, 'available' | 'year'>): { paid: number; aside: number; over: boolean } | undefined {
  if (!year) return undefined
  const { spent, budget } = year
  if (spent > budget + 0.005) return { paid: 1, aside: 0, over: true }
  if (budget <= 0) return { paid: 0, aside: 0, over: false }
  const paid = Math.max(0, spent / budget)
  return { paid, aside: Math.min(1 - paid, Math.max(0, available / budget)), over: false }
}

/** Les enveloppes d'un budget : ses dépenses à épargner de ce mois-ci, hors projets, par nom. */
export function envelopes(state: State, scope: Scope, month: Month): Envelope[] {
  const projects = new Set(state.projects.map((project) => project.budget?.categoryId))
  return state.categories
    .flatMap((category): Envelope[] => {
      const version = budgetAt(state, category.id, month)
      if (!version || version.amount.kind === 'none' || projects.has(category.id) || !savedAt(state, category.id, month) || categoryScope(state, category.id) !== scope) return []
      const envelope = { category, available: available(state, category.id, month) }
      if (judgedMonths(version.amount) === null) return [envelope]
      const { spent, budget } = judgedOverYear(state, category.id, version, month)
      return [{ ...envelope, year: { spent: cents(spent), budget: cents(budget) } }]
    })
    .sort((a, b) => a.category.name.localeCompare(b.category.name, 'fr'))
}

/**
 * Ce qu'un projet a sur l'épargne. Rien pour un projet payé chaque mois sur le compte. Sa date
 * passée, un projet payé au-delà de son épargne l'a été d'ailleurs : il ne doit rien aux autres.
 */
export function projectAvailable(state: State, project: State['projects'][number], month: Month): number {
  if (!project.budget || project.payment === 'monthly') return 0
  const left = available(state, project.budget.categoryId, month)
  return project.target && project.target < month ? Math.max(0, left) : left
}

/** Tout ce qui est de côté dans un budget, enveloppes et projets : à comparer au compte épargne. */
export function savingsTotal(state: State, scope: Scope, month: Month): number {
  const projects = state.projects.filter((project) => (project.owner ?? null) === scope)
  return cents(envelopes(state, scope, month).reduce((sum, e) => sum + e.available, 0) + projects.reduce((sum, p) => sum + projectAvailable(state, p, month), 0))
}
