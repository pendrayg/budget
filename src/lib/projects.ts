import { addCategory, budgetAt, editCategory, upsertVersion, versionMonthly, versionsOf } from './budget'
import { addMonths, monthsBetween } from './month'
import { categoryScope, inScope, scopePrefix } from './scope'
import { amountIn, spendingMonths, spendingSummary } from './spending'
import type { Amount, BudgetGroup, BudgetVersion, CategoryIcon, Month, Project, ProjectItem, State } from './types'

/**
 * Un projet qu'on ÉPARGNE : avec une date cible, il devient une dépense d'une catégorie à épargner
 * de son périmètre (un projet du commun dans le commun, celui d'une personne dans son budget), dont la mensualité mène son total à la cible. C'est une dépense
 * comme une autre — historique, synthèses, rangement des opérations, bloc Épargne des dépenses —
 * que le projet désigne (`project.budget`). Le lien reste quand on arrête ou que la cible passe :
 * la complétion se lit toujours.
 *
 * La mensualité est le RESTE à épargner, divisé par les mois restants jusqu'à la cible (le mois en
 * cours compris, ou la date de début du projet, si elle est plus tard : avant elle, rien ne
 * s'épargne) ; elle se recalcule à chaque modification du projet, à partir du mois en cours,
 * et s'arrête après la cible. La complétion est l'épargne RÉALISÉE : chaque mois importé, la
 * mensualité du projet au prorata du versement vers l'épargne de ce mois-là (versé / à épargner,
 * plafonné à 100 %) ; un mois pas encore importé ne compte pas. Ce qui est déjà payé (les
 * opérations rangées sur le projet) compte aussi, s'il dépasse cette épargne.
 */

/** L'icône de TOUS les projets, devant celle qu'on leur choisit : une brique, quelque chose se construit. */
export const PROJECT_ICON: CategoryIcon = { name: 'md-toy_brick', code: 'f1288' }

/** Les dépenses du budget qui épargnent un projet : leur ligne porte aussi la brique des projets. */
export function projectCategoryIds(state: State): Set<string> {
  return new Set(state.projects.flatMap((project) => (project.budget ? [project.budget.categoryId] : [])))
}

export function projectTotal(project: Project): number {
  return project.items.reduce((sum, item) => sum + item.amount, 0)
}

const cents = (value: number) => Math.round(value * 100) / 100

/** La mensualité qui mène le reste à la cible : le mois `from` et la cible compris. */
export function projectMonthly(total: number, saved: number, from: Month, target: Month): number {
  return cents(Math.max(0, total - saved) / Math.max(1, monthsBetween(from, target)))
}

/**
 * Ce qui est fait pour un projet, des mois importés jusqu'à `upTo` compris : l'épargne réalisée
 * (sa mensualité au prorata du versement vers l'épargne), ou ce qui est déjà PAYÉ — les opérations
 * rangées sur lui —, le plus grand des deux. Un achat payé avec l'argent mis de côté ne compte pas
 * deux fois ; un projet qui se paie en plusieurs fois (une régularisation d'impôts) avance de
 * chaque prélèvement.
 */
export function projectSaved(state: State, project: Project, upTo: Month): number {
  const categoryId = project.budget?.categoryId
  if (!categoryId) return 0
  const paid = state.transactions.filter((t) => t.date.slice(0, 7) <= upTo).reduce((sum, t) => sum + amountIn(t, categoryId), 0)
  return cents(Math.max(savedFromTransfers(state, categoryId, upTo), paid))
}

/** L'épargne réalisée : chaque mois importé, la mensualité au prorata du versement vers l'épargne. */
function savedFromTransfers(state: State, categoryId: string, upTo: Month): number {
  const first = versionsOf(state, categoryId)[0]
  if (!first) return 0
  const scope = categoryScope(state, categoryId)
  const imported = new Set(spendingMonths(state, scope))
  let saved = 0
  for (let month = first.from; month <= upTo; month = addMonths(month, 1)) {
    if (!imported.has(month)) continue
    const version = budgetAt(state, categoryId, month)
    const monthly = version ? versionMonthly(version, month) : 0
    if (monthly <= 0) continue
    const { transferred, toSave } = spendingSummary(state, month, scope).savings
    if (toSave > 0) saved += monthly * Math.min(1, Math.max(0, transferred) / toSave)
  }
  return saved
}

/** Le mois où l'épargne d'un projet part, vue de `month` : ce mois-ci, ou sa date de début si elle est plus tard. */
export function savingStart(project: Project, month: Month): Month {
  return project.start && project.start > month ? project.start : month
}

/** On l'épargne : sa dépense a une mensualité ce mois-ci — ou, s'il commence plus tard, à sa date de début. */
export function isProjectSaving(state: State, project: Project, month: Month): boolean {
  const version = project.budget ? budgetAt(state, project.budget.categoryId, savingStart(project, month)) : undefined
  return version !== undefined && version.amount.kind !== 'none'
}

/** La catégorie où le projet s'épargne : celle de la dernière version de sa dépense. */
export function projectGroup(state: State, project: Project): BudgetGroup | undefined {
  const groupId = project.budget ? versionsOf(state, project.budget.categoryId).at(-1)?.groupId : undefined
  return state.groups.find((group) => group.id === groupId)
}

function version(categoryId: string, from: Month, group: BudgetGroup, amount: Amount, updatedAt: string): BudgetVersion {
  // La répartition et l'épargne de la catégorie, copiées pour les apps d'avant (cf. CategoryForm).
  return { categoryId, from, groupId: group.id, splitKeyId: group.splitKeyId, amount, save: group.save, updatedAt }
}

/** Retire les versions d'une dépense postérieures à `month` : le calendrier repart de ce mois. */
function dropAfter(state: State, categoryId: string, month: Month): State {
  return { ...state, budgets: state.budgets.filter((v) => !(v.categoryId === categoryId && v.from > month)) }
}

/**
 * Commence à épargner un projet dans une catégorie à épargner, à partir de `month` — ou de sa date
 * de début, si elle est plus tard : sa dépense naît (identifiant `categoryId`, préfixé du
 * propriétaire de la catégorie), avec sa mensualité jusqu'à la cible. Un projet déjà lié reprend sa
 * dépense (cf. `syncProjectBudget`).
 */
export function activateProject(state: State, projectId: string, groupId: string, month: Month, categoryId: string, now: string): State {
  const project = state.projects.find((p) => p.id === projectId)
  const group = state.groups.find((g) => g.id === groupId)
  if (!project?.target || !group || !inScope(group, project.owner ?? null)) return state
  const from = savingStart(project, month)
  if (from > project.target) return state
  if (project.budget) return syncProjectBudget(state, projectId, month, now)
  const id = `${scopePrefix(group.owner ?? null)}${categoryId}`
  const monthly = projectMonthly(projectTotal(project), 0, from, project.target)
  let next = addCategory(state, { id, name: project.name, ...(project.icon ? { icon: project.icon } : {}), updatedAt: now }, version(id, from, group, { kind: 'monthly', value: monthly }, now))
  next = upsertVersion(next, version(id, addMonths(project.target, 1), group, { kind: 'none' }, now))
  return { ...next, projects: next.projects.map((p) => (p.id === projectId ? { ...p, budget: { categoryId: id }, updatedAt: now } : p)) }
}

/**
 * Recale la dépense d'un projet sur le projet, à partir de `month` : son nom et son icône, et la mensualité qui
 * mène le reste (total moins l'épargne réalisée avant ce mois) à la cible, arrêtée après elle. Une
 * date de début plus tard suspend l'épargne jusqu'à elle, et la mensualité part de là. Une cible
 * passée, retirée, ou d'avant la date de début, arrête l'épargne.
 */
export function syncProjectBudget(state: State, projectId: string, month: Month, now: string): State {
  const project = state.projects.find((p) => p.id === projectId)
  const group = project ? projectGroup(state, project) : undefined
  if (!project?.budget || !group) return state
  const id = project.budget.categoryId
  const category = state.categories.find((c) => c.id === id)
  const renamed = category && (category.name !== project.name || category.icon?.name !== project.icon?.name)
  let next = renamed ? editCategory(state, id, { name: project.name, icon: project.icon }, now) : state
  next = dropAfter(next, id, month)
  const from = savingStart(project, month)
  if (!project.target || project.target < from) return upsertVersion(next, version(id, month, group, { kind: 'none' }, now))
  if (from > month) next = upsertVersion(next, version(id, month, group, { kind: 'none' }, now))
  const monthly = projectMonthly(projectTotal(project), projectSaved(state, project, addMonths(month, -1)), from, project.target)
  next = upsertVersion(next, version(id, from, group, { kind: 'monthly', value: monthly }, now))
  return upsertVersion(next, version(id, addMonths(project.target, 1), group, { kind: 'none' }, now))
}

/**
 * La catégorie qui convient au paiement d'un projet : une catégorie À ÉPARGNER pour un projet payé
 * à l'échéance (on met de côté, on paie en partant), une catégorie COURANTE pour un projet payé
 * chaque mois sur le compte (une régularisation d'impôts) — il n'a rien à faire sur l'épargne.
 */
export const fitsPayment = (group: BudgetGroup, project: Pick<Project, 'payment'>) => group.save === (project.payment !== 'monthly')

/**
 * Range la dépense d'un projet dans la catégorie qui convient à son paiement, à partir de `month` :
 * de même répartition si possible ; ses versions de ce mois et d'après y passent ; les mois
 * d'avant restent où ils étaient. Rien à
 * faire si elle y est déjà, ou s'il n'y a pas de telle catégorie dans son budget.
 */
export function regroupProject(state: State, projectId: string, month: Month, now: string): State {
  const project = state.projects.find((p) => p.id === projectId)
  const current = project ? projectGroup(state, project) : undefined
  if (!project?.budget || !current || fitsPayment(current, project)) return state
  // De préférence une catégorie de même répartition (de « Prorata épargné » à « Prorata mensuel »).
  const fitting = state.groups.filter((group) => inScope(group, current.owner ?? null) && fitsPayment(group, project))
  const target = fitting.find((group) => group.splitKeyId === current.splitKeyId) ?? fitting[0]
  if (!target) return state
  return moveExpenseGroup(state, project.budget.categoryId, target, month, now)
}

/** Passe une dépense dans une autre catégorie à partir de `month` : ses versions de ce mois et d'après y vont, les mois d'avant restent. */
function moveExpenseGroup(state: State, categoryId: string, target: BudgetGroup, month: Month, now: string): State {
  const here = budgetAt(state, categoryId, month)
  let next: State = {
    ...state,
    budgets: state.budgets.map((v) => (v.categoryId === categoryId && v.from >= month ? { ...v, groupId: target.id, splitKeyId: target.splitKeyId, save: target.save, updatedAt: now } : v)),
  }
  if (here && here.from < month) next = upsertVersion(next, { ...here, from: month, groupId: target.id, splitKeyId: target.splitKeyId, save: target.save, updatedAt: now })
  return next
}

/** Une dépense au TOTAL, entre deux dates (cf. `budgetExpenseTotal`). */
export interface DatedExpense {
  categoryId: string
  name: string
  icon?: CategoryIcon
  total: number
  /** Ses lignes (les forfaits, la location…), dont la somme fait le total : celles du projet. */
  items?: ProjectItem[]
  start?: Month
  end: Month
  payment?: 'monthly'
  groupId: string
}

/**
 * Une dépense du budget au TOTAL : un montant à répartir de sa date de début (sinon ce mois-ci) à
 * sa date de fin, payé chaque mois ou à l'échéance. C'est un projet sous le capot (cf. plus haut) :
 * celui de la dépense, créé s'il n'existe pas, dont la mensualité se recale à partir de `month`
 * sur ce qui reste à payer. La dépense naît si elle n'existe pas, dans la catégorie `groupId` ; si
 * elle change de catégorie, elle y passe à partir de `month`. Les lignes d'un projet venu des
 * envies restent tant que leur total ne change pas.
 */
export function budgetExpenseTotal(state: State, expense: DatedExpense, month: Month, now: string): State {
  const group = state.groups.find((g) => g.id === expense.groupId)
  if (!group) return state
  let next = state
  const exists = next.categories.some((c) => c.id === expense.categoryId)
  if (!exists) next = addCategory(next, { id: expense.categoryId, name: expense.name, ...(expense.icon ? { icon: expense.icon } : {}), updatedAt: now }, version(expense.categoryId, month, group, { kind: 'none' }, now))
  else {
    next = editCategory(next, expense.categoryId, { name: expense.name, icon: expense.icon }, now)
    const current = budgetAt(next, expense.categoryId, month) ?? versionsOf(next, expense.categoryId).at(-1)
    if (!current) next = upsertVersion(next, version(expense.categoryId, month, group, { kind: 'none' }, now))
    else if (current.groupId !== group.id || versionsOf(next, expense.categoryId).some((v) => v.from > month && v.groupId !== group.id)) next = moveExpenseGroup(next, expense.categoryId, group, month, now)
  }
  const previous = next.projects.find((p) => p.budget?.categoryId === expense.categoryId)
  // Ses lignes, données ; sinon celles d'avant, si le total n'a pas bougé ; sinon une ligne au total.
  const items =
    expense.items && expense.items.length > 0
      ? expense.items
      : previous && Math.abs(projectTotal(previous) - expense.total) < 0.005
        ? previous.items
        : [{ id: `${expense.categoryId}-total`, label: '', amount: expense.total }]
  const owner = group.owner
  const project: Project = {
    id: previous?.id ?? `${scopePrefix(owner ?? null)}${expense.categoryId}-projet`,
    name: expense.name,
    ...(expense.icon ? { icon: expense.icon } : {}),
    items,
    target: expense.end,
    ...(expense.start ? { start: expense.start } : {}),
    ...(expense.payment ? { payment: expense.payment } : {}),
    budget: { categoryId: expense.categoryId },
    ...(owner ? { owner } : {}),
    updatedAt: now,
  }
  next = { ...next, projects: [...next.projects.filter((p) => p.id !== project.id), project] }
  return syncProjectBudget(next, project.id, month, now)
}

/** Une dépense au total qui redevient une dépense comme une autre : son projet s'en va, son histoire reste. */
export function unlinkExpenseTotal(state: State, categoryId: string): State {
  return { ...state, projects: state.projects.filter((p) => p.budget?.categoryId !== categoryId) }
}

/** Arrête d'épargner un projet à partir de `month`. Sa dépense garde son histoire, le lien reste. */
export function stopProject(state: State, projectId: string, month: Month, now: string): State {
  const project = state.projects.find((p) => p.id === projectId)
  const group = project ? projectGroup(state, project) : undefined
  if (!project?.budget || !group) return state
  const id = project.budget.categoryId
  return upsertVersion(dropAfter(state, id, month), version(id, month, group, { kind: 'none' }, now))
}

/** Supprime un projet ; s'il s'épargnait, sa dépense s'arrête d'abord (son histoire reste au budget). */
export function deleteProject(state: State, projectId: string, month: Month, now: string): State {
  const project = state.projects.find((p) => p.id === projectId)
  const next = project && isProjectSaving(state, project, month) ? stopProject(state, projectId, month, now) : state
  return { ...next, projects: next.projects.filter((p) => p.id !== projectId) }
}
