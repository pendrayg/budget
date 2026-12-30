import { describe, expect, it } from 'vitest'
import { addCategory, setOpening, upsertVersion } from './budget'
import { seedState } from './fixtures'
import { mergeStates } from './merge'
import { budgetExpenseTotal, projectSaved, projectStage } from './projects'
import { available, envelopes, gaugeOf, projectAvailable, savingsTotal } from './savings'
import { importStatement, placeTransaction, spendingSummary, type Placement } from './spending'
import { exportPayload, parseImport, sanitizeState } from './state'
import type { Amount, BudgetVersion, State } from './types'

const T = '2026-10-01T08:00:00.000Z'
const SAVE = 'g-prorata-save'
const COURANT = 'g-prorata-monthly'

const version = (amount: Amount, from = '2026-10', groupId = SAVE): BudgetVersion => ({ categoryId: 'cadeaux', from, groupId, splitKeyId: 'prorata', amount, save: groupId === SAVE, updatedAt: T })

/** La graine, et une enveloppe « Cadeaux » de 420 € par an depuis octobre 2026. */
const withGifts = (): State => addCategory(seedState(), { id: 'cadeaux', name: 'Cadeaux', updatedAt: T }, version({ kind: 'annual', value: 420 }))

function pay(state: State, date: string, amount: number, placement: Placement): State {
  const label = `VIR ${date} ${amount}`
  const next = importStatement(state, [{ date, label, amount }], T).state
  return placeTransaction(next, next.transactions.find((t) => t.label === label)!.id, placement, T)
}

/** Vire vers l'épargne une part du « à épargner » d'un mois. */
const send = (state: State, month: string, ratio = 1) => pay(state, `${month}-10`, Math.ceil(spendingSummary(state, month).savings.toSave * ratio * 100) / 100, { saving: true })

const gifts = (state: State, month: string) => envelopes(state, null, month).find((envelope) => envelope.category.id === 'cadeaux')

describe('enveloppes', () => {
  it('dit ce qui est disponible, et ce qu’il reste à dépenser dans l’année', () => {
    let state = ['2026-10', '2026-11', '2026-12'].reduce((s, month) => send(s, month), withGifts())
    state = pay(state, '2026-12-20', 50, { categoryId: 'cadeaux' })
    expect(gifts(state, '2026-12')).toMatchObject({ available: 55, year: { spent: 50, budget: 420 } })
    // Au 1er janvier, le budget de l'année repart ; l'argent de côté reste.
    expect(gifts(state, '2027-01')).toMatchObject({ available: 55, year: { spent: 0, budget: 420 } })
  })

  it('part du solde saisi : ce qui a été versé ou payé avant n’y change rien', () => {
    let state = pay(send(withGifts(), '2026-10'), '2026-10-20', 300, { categoryId: 'cadeaux' })
    expect(available(state, 'cadeaux', '2026-10')).toBe(-265)
    state = send(setOpening(state, 'cadeaux', { amount: 200, date: '2026-10-31' }, T), '2026-11')
    expect(available(state, 'cadeaux', '2026-11')).toBe(235)
    expect(available(state, 'cadeaux', '2026-10')).toBe(200)
  })

  it('un solde saisi en cours de mois contient déjà le virement et les paiements passés', () => {
    let state = pay(send(withGifts(), '2026-10'), '2026-10-12', 20, { categoryId: 'cadeaux' })
    state = setOpening(state, 'cadeaux', { amount: 90, date: '2026-10-15' }, T)
    expect(available(state, 'cadeaux', '2026-10')).toBe(90)
    expect(available(pay(state, '2026-10-20', 25, { categoryId: 'cadeaux' }), 'cadeaux', '2026-10')).toBe(65)
    // Saisi avant le virement du 10, il ne le contient pas.
    expect(available(setOpening(state, 'cadeaux', { amount: 90, date: '2026-10-05' }, T), 'cadeaux', '2026-10')).toBe(105)
  })

  it('ne compte que la part vraiment virée, et rien un mois sans relevé', () => {
    expect(available(send(withGifts(), '2026-10', 0.5), 'cadeaux', '2026-11')).toBeCloseTo(17.5, 1)
    expect(available(send(withGifts(), '2026-10', 3), 'cadeaux', '2026-10')).toBe(35)
  })

  it('un retour d’argent de l’épargne ne se retire pas deux fois', () => {
    let state = pay(send(withGifts(), '2026-10'), '2026-10-20', 30, { categoryId: 'cadeaux' })
    state = pay(state, '2026-10-21', -30, { saving: true })
    expect(available(state, 'cadeaux', '2026-10')).toBe(5)
  })

  it('n’est pas une dépense courante, même annuelle ; les mois passés en courant ne comptent pas', () => {
    let state = addCategory(seedState(), { id: 'cadeaux', name: 'Cadeaux', updatedAt: T }, version({ kind: 'monthly', value: 35 }, '2026-10', COURANT))
    state = pay(send(state, '2026-10'), '2026-10-20', 20, { categoryId: 'cadeaux' })
    expect(gifts(state, '2026-10')).toBeUndefined()
    state = send(upsertVersion(state, version({ kind: 'annual', value: 420 }, '2026-11')), '2026-11')
    expect(gifts(state, '2026-11')?.available).toBe(35)
  })

  it('une dépense au mois ne dit que son disponible', () => {
    const state = upsertVersion(withGifts(), version({ kind: 'monthly', value: 35 }))
    expect(gifts(state, '2026-10')?.year).toBeUndefined()
  })
})

describe('jauge d’une enveloppe', () => {
  const gauge = (available: number, spent: number, budget: number) => gaugeOf({ available, year: { spent, budget } })

  it('montre le payé, puis ce qui est de côté', () => {
    expect(gauge(100, 50, 200)).toEqual({ paid: 0.25, aside: 0.5, over: false })
    // Un disponible négatif ne montre que le payé ; trop de côté s'arrête au bout.
    expect(gauge(-30, 50, 200)).toEqual({ paid: 0.25, aside: 0, over: false })
    expect(gauge(900, 50, 200)).toEqual({ paid: 0.25, aside: 0.75, over: false })
  })

  it('est pleine et rouge dépassée ; vide sans budget cette année', () => {
    expect(gauge(100, 220, 200)).toEqual({ paid: 1, aside: 0, over: true })
    expect(gauge(100, 0, 0)).toEqual({ paid: 0, aside: 0, over: false })
    expect(gauge(100, 10, 0)?.over).toBe(true)
    expect(gaugeOf({ available: 100 })).toBeUndefined()
  })
})

describe('projets et total', () => {
  const ski = { categoryId: 'ski', name: 'Ski', total: 400, end: '2027-01', groupId: SAVE }
  const project = (state: State, id: string) => state.projects.find((p) => p.budget?.categoryId === id)!

  it('un projet au budget n’est pas une enveloppe ; le total compte les deux', () => {
    const state = send(budgetExpenseTotal(withGifts(), ski, '2026-10', T), '2026-10')
    expect(envelopes(state, null, '2026-10').some((envelope) => envelope.category.id === 'ski')).toBe(false)
    expect(projectAvailable(state, project(state, 'ski'), '2026-10')).toBe(100)
    const pots = envelopes(state, null, '2026-10').reduce((sum, envelope) => sum + envelope.available, 0)
    expect(savingsTotal(state, null, '2026-10')).toBeCloseTo(pots + 100, 2)
  })

  it('un projet payé chaque mois sur le compte n’a rien sur l’épargne', () => {
    const before = withGifts()
    const state = budgetExpenseTotal(before, { categoryId: 'impots', name: 'Impôts', total: 900, end: '2026-12', payment: 'monthly', groupId: COURANT }, '2026-10', T)
    expect(projectAvailable(send(state, '2026-10'), project(state, 'impots'), '2026-10')).toBe(0)
  })

  it('ce qui est déjà de côté pour un projet compte dans son épargne, et baisse sa mensualité', () => {
    let state = setOpening(budgetExpenseTotal(seedState(), ski, '2026-10', T), 'ski', { amount: 200, date: '2026-09-30' }, T)
    expect(projectSaved(state, project(state, 'ski'), '2026-09')).toBe(200)
    state = budgetExpenseTotal(state, ski, '2026-10', T)
    expect(state.budgets.find((v) => v.categoryId === 'ski' && v.from === '2026-10')?.amount).toEqual({ kind: 'monthly', value: 50 })
  })

  it('un solde saisi après le virement du mois répartit le reste sur les mois suivants', () => {
    let state = send(budgetExpenseTotal(seedState(), ski, '2026-10', T), '2026-10')
    state = budgetExpenseTotal(setOpening(state, 'ski', { amount: 100, date: '2026-10-29' }, T), ski, '2026-10', T)
    // 300 € sur novembre, décembre et janvier : la mensualité ne bouge pas.
    expect(state.budgets.find((v) => v.categoryId === 'ski' && v.from === '2026-10')?.amount).toEqual({ kind: 'monthly', value: 100 })
  })

  it('va d’envie à en cours, puis à terminé', () => {
    const state = budgetExpenseTotal(seedState(), ski, '2026-10', T)
    const it = project(state, 'ski')
    expect(projectStage(state, { ...it, budget: undefined }, '2026-10')).toBe('wish')
    expect(projectStage(state, it, '2027-01')).toBe('ongoing')
    expect(projectStage(state, it, '2027-02')).toBe('done')
  })
})

it('le solde de départ se garde : export, import, fusion ; mal formé, il s’oublie', () => {
  const opening = { amount: 200, date: '2026-11-02' }
  const state = setOpening(withGifts(), 'cadeaux', opening, '2026-11-02T08:00:00.000Z')
  const of = (s: State | null | undefined) => s?.categories.find((c) => c.id === 'cadeaux')?.opening
  expect(of(parseImport(exportPayload(state)))).toEqual(opening)
  expect(of(mergeStates(withGifts(), state))).toEqual(opening)
  expect(of(sanitizeState({ ...state, categories: state.categories.map((c) => (c.id === 'cadeaux' ? { ...c, opening: { amount: 'x', date: '2026-11-02' } } : c)) }))).toBeUndefined()
  // Le premier format, « au 1er » d'un mois : le solde de la veille au soir.
  expect(of(sanitizeState({ ...state, categories: state.categories.map((c) => (c.id === 'cadeaux' ? { ...c, opening: { amount: 200, month: '2026-11' } } : c)) }))).toEqual({ amount: 200, date: '2026-10-31' })
  expect(setOpening(state, 'cadeaux', { ...opening }, T)).toBe(state)
})
