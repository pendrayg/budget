import { describe, expect, it } from 'vitest'
import { budgetAt } from './budget'
import { seedState } from './fixtures'
import { activateProject, budgetExpenseTotal, deleteProject, isProjectSaving, projectCategoryIds, projectSaved, regroupProject, savingStart, stopProject, syncProjectBudget, unlinkExpenseTotal } from './projects'
import { addGroup } from './budget'
import { importStatement, placeableAt, placeTransaction, spendingSummary } from './spending'
import { sanitizeState } from './state'
import { monthSummary } from './summary'
import type { State } from './types'

const T = '2026-10-01T08:00:00.000Z'
const SAVE = 'g-prorata-save'

/** La graine et un vélo de 391 €, visé pour mars 2027. */
function withProject(target = '2027-03'): State {
  const state = seedState()
  return { ...state, projects: [...state.projects, { id: 'nas', name: 'Vélo', items: [{ id: 'a', label: 'Vélo', amount: 330 }, { id: 'b', label: 'Casque', amount: 61 }], target, updatedAt: T }] }
}

const project = (state: State) => state.projects.find((p) => p.id === 'nas')!

/** Range un virement vers l'épargne d'octobre, à `ratio` du « à épargner » du mois. */
function transfer(state: State, month: string, ratio: number): State {
  const toSave = spendingSummary(state, month).savings.toSave
  const imported = importStatement(state, [{ date: `${month}-10`, label: 'VIR Mensualisation epargne', amount: Math.round(toSave * ratio * 100) / 100 }], T).state
  const id = imported.transactions.find((t) => t.date === `${month}-10`)!.id
  return placeTransaction(imported, id, { saving: true }, T)
}

describe('projets épargnés', () => {
  it('devient une dépense à épargner dont la mensualité mène le total à la cible, puis s’arrête', () => {
    const state = activateProject(withProject(), 'nas', SAVE, '2026-10', 'c-nas', T)
    const id = project(state).budget!.categoryId
    expect(id).toBe('c-nas')
    // 391 € sur six mois, d'octobre à mars.
    expect(budgetAt(state, id, '2026-10')?.amount).toEqual({ kind: 'monthly', value: 65.17 })
    expect(budgetAt(state, id, '2027-04')?.amount).toEqual({ kind: 'none' })
    expect(monthSummary(state, '2026-10').total).toBeCloseTo(monthSummary(seedState(), '2026-10').total + 65.17, 2)
    expect(isProjectSaving(state, project(state), '2027-03')).toBe(true)
    expect(isProjectSaving(state, project(state), '2027-04')).toBe(false)
  })

  it('s’épargne aussi dans un budget perso, sous le préfixe de sa personne', () => {
    let state = addGroup(withProject(), { id: 'p2:g', name: 'Épargne', save: true, owner: 'p2', updatedAt: T }, null)
    state = { ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, owner: 'p2' } : p)) }
    state = activateProject(state, 'nas', 'p2:g', '2026-10', 'c-nas', T)
    expect(project(state).budget?.categoryId).toBe('p2:c-nas')
    expect(monthSummary(state, '2026-10', 'p2').total).toBeCloseTo(65.17, 2)
    expect(monthSummary(state, '2026-10').total).toBeCloseTo(monthSummary(seedState(), '2026-10').total, 2)
  })

  it('suit l’épargne réellement versée, mois importé par mois importé', () => {
    const active = activateProject(withProject(), 'nas', SAVE, '2026-10', 'c-nas', T)
    expect(projectSaved(transfer(active, '2026-10', 1), project(active), '2026-10')).toBeCloseTo(65.17, 2)
    expect(projectSaved(transfer(active, '2026-10', 0.5), project(active), '2026-10')).toBeCloseTo(32.59, 1)
    // Verser plus que prévu ne compte pas double ; un mois non importé ne compte pas.
    expect(projectSaved(transfer(active, '2026-10', 2), project(active), '2026-11')).toBeCloseTo(65.17, 2)
  })

  it('avance aussi de ce qui est déjà payé, sans compter deux fois l’achat payé avec l’épargne', () => {
    let state = transfer(activateProject(withProject(), 'nas', SAVE, '2026-10', 'c-nas', T), '2026-10', 1)
    // Un prélèvement de 289 € rangé sur le projet : il compte, plus que les 65,17 € épargnés.
    state = importStatement(state, [{ date: '2026-10-25', label: 'PRLV SEPA DGFIP SOLDE IMPOT', amount: 289 }], T).state
    state = placeTransaction(state, state.transactions.at(-1)!.id, { categoryId: 'c-nas' }, T)
    expect(projectSaved(state, project(state), '2026-10')).toBe(289)
    // Avant ce mois, rien n'est payé.
    expect(projectSaved(state, project(state), '2026-09')).toBe(0)
  })

  it('recalcule la mensualité sur le reste quand le projet change', () => {
    let state = transfer(activateProject(withProject(), 'nas', SAVE, '2026-10', 'c-nas', T), '2026-10', 1)
    state = { ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, items: [{ id: 'a', label: 'NAS', amount: 600 }] } : p)) }
    state = syncProjectBudget(state, 'nas', '2026-11', T)
    // (600 − 65,17) sur cinq mois, de novembre à mars ; octobre garde la sienne.
    expect(budgetAt(state, 'c-nas', '2026-11')?.amount).toEqual({ kind: 'monthly', value: 106.97 })
    expect(budgetAt(state, 'c-nas', '2026-10')?.amount).toEqual({ kind: 'monthly', value: 65.17 })
    // Une cible repoussée déplace l'arrêt.
    state = syncProjectBudget({ ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, target: '2027-06' } : p)) }, 'nas', '2026-11', T)
    expect(budgetAt(state, 'c-nas', '2027-04')?.amount.kind).toBe('monthly')
    expect(budgetAt(state, 'c-nas', '2027-07')?.amount).toEqual({ kind: 'none' })
  })

  it('s’arrête et se supprime sans effacer l’histoire du budget', () => {
    const active = activateProject(withProject(), 'nas', SAVE, '2026-10', 'c-nas', T)
    const stopped = stopProject(active, 'nas', '2026-12', T)
    expect(budgetAt(stopped, 'c-nas', '2026-11')?.amount.kind).toBe('monthly')
    expect(budgetAt(stopped, 'c-nas', '2026-12')?.amount).toEqual({ kind: 'none' })
    expect(project(stopped).budget?.categoryId).toBe('c-nas')
    const deleted = deleteProject(active, 'nas', '2026-12', T)
    expect(deleted.projects.some((p) => p.id === 'nas')).toBe(false)
    expect(budgetAt(deleted, 'c-nas', '2026-12')?.amount).toEqual({ kind: 'none' })
  })

  it('supprimé, sa dépense ne range plus rien à partir de ce mois, même par une règle apprise', () => {
    let state = activateProject(withProject('2027-03'), 'nas', SAVE, '2026-10', 'c-nas', T)
    state = importStatement(state, [{ date: '2026-11-05', label: 'CARTE 04/11/26 BOUTIQUE NAS CB*1234', amount: 120 }], T).state
    state = placeTransaction(state, state.transactions.at(-1)!.id, { categoryId: 'c-nas' }, T)
    state = deleteProject(state, 'nas', '2026-12', T)
    expect(placeableAt(state, 'c-nas', '2026-11-05')).toBe(true)
    expect(placeableAt(state, 'c-nas', '2026-12-03')).toBe(false)
    state = importStatement(state, [{ date: '2026-12-03', label: 'CARTE 02/12/26 BOUTIQUE NAS CB*1234', amount: 80 }], T).state
    expect(state.transactions.at(-1)!.categoryId).toBeUndefined()
  })

  it('payé à l’échéance : pas de « non dépensé » avant la cible, le total à la cible', () => {
    let state = activateProject(withProject('2027-03'), 'nas', SAVE, '2026-10', 'c-nas', T)
    state = importStatement(state, [{ date: '2026-11-20', label: 'CARTE BOUTIQUE NAS', amount: 100 }], T).state
    state = placeTransaction(state, state.transactions.at(-1)!.id, { categoryId: 'c-nas' }, T)
    const at = (month: string) => spendingSummary(state, month).savings.sections.flatMap((s) => s.lines).find((l) => l.category.id === 'c-nas')!
    // Avant la cible : 100 € payés, rien d'attendu de plus — pile.
    expect(at('2026-11').year).toMatchObject({ spent: 100, budget: 100 })
    expect(at('2026-11').over).toBe(false)
    // À la cible : 100 € sur 391 €.
    expect(at('2027-03').year).toMatchObject({ spent: 100, budget: 391 })
  })

  it('payé chaque mois, passe dans une catégorie courante à partir du mois ; les mois d’avant restent épargnés', () => {
    let state = activateProject(withProject('2027-03'), 'nas', SAVE, '2026-10', 'c-nas', T)
    state = { ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, payment: 'monthly' as const } : p)) }
    state = regroupProject(state, 'nas', '2026-12', T)
    const groupOf = (month: string) => state.groups.find((g) => g.id === budgetAt(state, 'c-nas', month)?.groupId)!
    expect(groupOf('2026-11').save).toBe(true)
    expect(groupOf('2026-12').save).toBe(false)
    expect(budgetAt(state, 'c-nas', '2026-12')?.amount).toEqual(budgetAt(state, 'c-nas', '2026-11')?.amount)
    expect(spendingSummary(state, '2026-12').sections.some((s) => s.lines.some((l) => l.category.id === 'c-nas'))).toBe(true)
    // Déjà à sa place : rien ne bouge.
    expect(regroupProject(state, 'nas', '2026-12', T)).toBe(state)
  })

  it('payé chaque mois : une dépense courante, hors du « à épargner »', () => {
    let state = activateProject(withProject('2027-03'), 'nas', SAVE, '2026-10', 'c-nas', T)
    const before = spendingSummary(state, '2026-11').savings.toSave
    state = { ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, payment: 'monthly' as const } : p)) }
    state = importStatement(state, [{ date: '2026-11-20', label: 'PRLV REGUL', amount: 65 }], T).state
    state = placeTransaction(state, state.transactions.at(-1)!.id, { categoryId: 'c-nas' }, T)
    const summary = spendingSummary(state, '2026-11')
    const line = summary.savings.sections.flatMap((s) => s.lines).find((l) => l.category.id === 'c-nas')!
    expect(line.year).toBeUndefined()
    expect(line.over).toBe(false)
    expect(summary.savings.toSave).toBeCloseTo(before - line.budget, 6)
    expect(sanitizeState(state).projects.find((p) => p.id === 'nas')?.payment).toBe('monthly')
  })

  it('ne compte pas en dépassement l’achat payé après la cible', () => {
    let state = activateProject(withProject('2026-12'), 'nas', SAVE, '2026-10', 'c-nas', T)
    state = importStatement(state, [{ date: '2027-01-15', label: 'CARTE 14/01/27 BOUTIQUE NAS CB*1234', amount: 391 }], T).state
    state = placeTransaction(state, state.transactions.at(-1)!.id, { categoryId: 'c-nas' }, T)
    const line = spendingSummary(state, '2027-01').savings.sections.flatMap((s) => s.lines).find((l) => l.category.id === 'c-nas')!
    expect(line.spent).toBe(391)
    expect(line.over).toBe(false)
  })

  it('garde la cible et le lien à l’assainissement, et oublie un lien vers une dépense disparue', () => {
    const state = activateProject(withProject(), 'nas', SAVE, '2026-10', 'c-nas', T)
    expect(project(sanitizeState(state))).toMatchObject({ target: '2027-03', budget: { categoryId: 'c-nas' } })
    const broken = { ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, budget: { categoryId: 'disparue' } } : p)) }
    expect(project(sanitizeState(broken)).budget).toBeUndefined()
  })
})

describe('projets communs et personnels', () => {
  const withSaving = () => addGroup(withProject(), { id: 'p2:g', name: 'Épargne', save: true, owner: 'p2', updatedAt: T }, null)

  it('ne s’épargne que dans une catégorie de son périmètre', () => {
    // Un projet du commun ne va pas dans le budget de Bruno…
    expect(activateProject(withSaving(), 'nas', 'p2:g', '2026-10', 'c-nas', T)).toEqual(withSaving())
    // … ni un projet de Bruno dans le commun.
    const bruno = { ...withSaving(), projects: withSaving().projects.map((p) => (p.id === 'nas' ? { ...p, owner: 'p2' } : p)) }
    expect(project(activateProject(bruno, 'nas', SAVE, '2026-10', 'c-nas', T)).budget).toBeUndefined()
    expect(project(activateProject(bruno, 'nas', 'p2:g', '2026-10', 'c-nas', T)).budget?.categoryId).toBe('p2:c-nas')
  })

  it('lit son propriétaire dans son champ, ou dans le préfixe de son identifiant', () => {
    const state = withProject()
    const read = (projects: State['projects']) => sanitizeState({ ...state, projects }).projects
    expect(read([{ ...project(state), owner: 'p2' }])[0].owner).toBe('p2')
    expect(read([{ ...project(state), id: 'p2:nas' }])[0].owner).toBe('p2')
    expect(read([{ ...project(state), owner: 'disparu' }])[0].owner).toBeUndefined()
  })

  it('donne à sa personne un projet d’avant, déjà épargné dans son budget perso', () => {
    const bruno = { ...withSaving(), projects: withSaving().projects.map((p) => (p.id === 'nas' ? { ...p, owner: 'p2' } : p)) }
    const saved = activateProject(bruno, 'nas', 'p2:g', '2026-10', 'c-nas', T)
    const before = { ...saved, projects: saved.projects.map((p) => (p.id === 'nas' ? { ...p, owner: undefined } : p)) }
    expect(project(sanitizeState(before)).owner).toBe('p2')
    expect(project(sanitizeState(withProject())).owner).toBeUndefined()
  })
})

describe('icône d’un projet', () => {
  const bike = { name: 'md-bike', code: 'f00a3' }
  const withIcon = () => ({ ...withProject(), projects: withProject().projects.map((p) => (p.id === 'nas' ? { ...p, icon: bike } : p)) })

  it('se garde à l’assainissement, et s’écarte si elle est douteuse', () => {
    expect(project(sanitizeState(withIcon())).icon).toEqual(bike)
    const odd = { ...withProject(), projects: withProject().projects.map((p) => (p.id === 'nas' ? { ...p, icon: { name: 'x', code: 'zz' } } : p)) }
    expect(project(sanitizeState(odd as State)).icon).toBeUndefined()
  })

  it('passe à sa dépense au budget, et la suit quand elle change', () => {
    let state = activateProject(withIcon(), 'nas', SAVE, '2026-10', 'c-nas', T)
    const expense = () => state.categories.find((c) => c.id === 'c-nas')!
    expect(expense().icon).toEqual(bike)
    expect(projectCategoryIds(state)).toEqual(new Set(['c-nas']))
    const car = { name: 'md-car', code: 'f010b' }
    state = { ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, icon: car } : p)) }
    state = syncProjectBudget(state, 'nas', '2026-10', T)
    expect(expense().icon).toEqual(car)
    state = { ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, icon: undefined } : p)) }
    state = syncProjectBudget(state, 'nas', '2026-10', T)
    expect(expense().icon).toBeUndefined()
  })
})

describe('date de début d’un projet', () => {
  const starting = (state: State, start: string) => ({ ...state, projects: state.projects.map((p) => (p.id === 'nas' ? { ...p, start } : p)) })

  it('fait partir l’épargne de sa date de début, la mensualité répartie de là à la cible', () => {
    const state = activateProject(starting(withProject(), '2027-01'), 'nas', SAVE, '2026-10', 'c-nas', T)
    const id = project(state).budget!.categoryId
    expect(budgetAt(state, id, '2026-12')).toBeUndefined()
    // 391 € sur trois mois, de janvier à mars.
    expect(budgetAt(state, id, '2027-01')?.amount).toEqual({ kind: 'monthly', value: 130.33 })
    expect(budgetAt(state, id, '2027-04')?.amount).toEqual({ kind: 'none' })
    // Prévue, l'épargne compte comme lancée : le projet n'est pas « arrêté ».
    expect(isProjectSaving(state, project(state), '2026-10')).toBe(true)
  })

  it('ignore une date de début passée : l’épargne part du mois en cours', () => {
    expect(savingStart({ ...project(withProject()), start: '2026-01' }, '2026-10')).toBe('2026-10')
  })

  it('suspend l’épargne en cours jusqu’à une date de début qu’on repousse', () => {
    let state = activateProject(withProject(), 'nas', SAVE, '2026-10', 'c-nas', T)
    state = syncProjectBudget(starting(state, '2027-01'), 'nas', '2026-11', T)
    const id = project(state).budget!.categoryId
    expect(budgetAt(state, id, '2026-10')?.amount).toEqual({ kind: 'monthly', value: 65.17 })
    expect(budgetAt(state, id, '2026-11')?.amount).toEqual({ kind: 'none' })
    expect(budgetAt(state, id, '2027-01')?.amount.kind).toBe('monthly')
  })

  it('ne s’épargne pas quand la date de début est après la cible', () => {
    const before = starting(withProject('2027-03'), '2027-06')
    expect(activateProject(before, 'nas', SAVE, '2026-10', 'c-nas', T)).toBe(before)
  })

  it('se garde à l’assainissement', () => {
    expect(sanitizeState(starting(withProject(), '2027-01')).projects.find((p) => p.id === 'nas')?.start).toBe('2027-01')
  })
})

describe('une dépense au total, entre deux dates', () => {
  it('naît avec son projet et se répartit jusqu’à sa fin ; se recale quand le total change', () => {
    let state = budgetExpenseTotal(seedState(), { categoryId: 'impots', name: 'Regul impots', total: 1158, start: '2026-09', end: '2026-12', payment: 'monthly', groupId: SAVE }, '2026-09', T)
    const project = state.projects.find((p) => p.budget?.categoryId === 'impots')!
    expect(project).toMatchObject({ name: 'Regul impots', target: '2026-12', start: '2026-09', payment: 'monthly' })
    expect(budgetAt(state, 'impots', '2026-10')?.amount).toEqual({ kind: 'monthly', value: 289.5 })
    expect(budgetAt(state, 'impots', '2027-01')?.amount).toEqual({ kind: 'none' })
    // Le total change en novembre : la mensualité se recale sur ce qui reste.
    state = budgetExpenseTotal(state, { categoryId: 'impots', name: 'Regul impots', total: 1200, start: '2026-09', end: '2026-12', payment: 'monthly', groupId: SAVE }, '2026-11', T)
    expect(state.projects.filter((p) => p.budget?.categoryId === 'impots')).toHaveLength(1)
    expect(budgetAt(state, 'impots', '2026-11')?.amount.kind).toBe('monthly')
    // Redevenue une dépense comme une autre : plus de projet.
    expect(unlinkExpenseTotal(state, 'impots').projects.some((p) => p.budget?.categoryId === 'impots')).toBe(false)
  })

  it('garde ses lignes, même quand le total change', () => {
    const items = [
      { id: 'forfaits', label: 'Forfaits', amount: 300 },
      { id: 'location', label: 'Location', amount: 100 },
    ]
    let state = budgetExpenseTotal(seedState(), { categoryId: 'ski', name: 'Ski', total: 400, items, end: '2027-01', groupId: SAVE }, '2026-10', T)
    expect(state.projects.find((p) => p.budget?.categoryId === 'ski')?.items).toEqual(items)
    const more = [...items, { id: 'peage', label: 'Péage', amount: 79 }]
    state = budgetExpenseTotal(state, { categoryId: 'ski', name: 'Ski', total: 479, items: more, end: '2027-01', groupId: SAVE }, '2026-11', T)
    expect(state.projects.find((p) => p.budget?.categoryId === 'ski')?.items).toEqual(more)
  })

  it('change de catégorie à partir du mois, les mois d’avant restent', () => {
    let state = budgetExpenseTotal(seedState(), { categoryId: 'ski', name: 'Ski', total: 400, end: '2027-01', groupId: SAVE }, '2026-10', T)
    const current = state.groups.find((g) => !g.save && !g.owner)!
    state = budgetExpenseTotal(state, { categoryId: 'ski', name: 'Ski', total: 400, end: '2027-01', groupId: current.id }, '2026-12', T)
    expect(budgetAt(state, 'ski', '2026-11')?.groupId).toBe(SAVE)
    expect(budgetAt(state, 'ski', '2026-12')?.groupId).toBe(current.id)
  })
})
