import { describe, expect, it } from 'vitest'
import { describeAmount, judgedMonths, monthlyAmount, yearlyAmount } from './amount'

describe('monthlyAmount', () => {
  it('ramène chaque périodicité au mois', () => {
    expect(monthlyAmount({ kind: 'monthly', value: 1200 }, '2026-10')).toBeCloseTo(1200)
    expect(monthlyAmount({ kind: 'annual', value: 540 }, '2026-10')).toBeCloseTo(45)
    expect(monthlyAmount({ kind: 'quarterly', value: 150 }, '2026-10')).toBeCloseTo(50)
  })

  it('somme les items et compte zéro pour « plus budgété »', () => {
    expect(monthlyAmount({ kind: 'items', items: [{ label: 'Films', amount: 15 }, { label: 'Musique', amount: 11 }, { label: 'Jeux', amount: 8.5 }] }, '2026-10')).toBeCloseTo(34.5)
    expect(monthlyAmount({ kind: 'none' }, '2026-10')).toBe(0)
  })

  it('ramène chaque item au mois selon sa propre périodicité', () => {
    const items = [
      { label: 'Musique', amount: 11 },
      { label: 'Livraison', amount: 69.9, period: 'annual' as const },
      { label: 'Entretien', amount: 90, period: 'quarterly' as const },
    ]
    expect(monthlyAmount({ kind: 'items', items }, '2026-10')).toBeCloseTo(11 + 5.825 + 30)
  })
})

describe('budget semestriel', () => {
  it('se ramène au mois sur six mois, en tout ou pour un item, et se juge par semestre', () => {
    expect(monthlyAmount({ kind: 'semiannual', value: 600 }, '2026-10')).toBe(100)
    expect(monthlyAmount({ kind: 'items', items: [{ label: 'Entretien chaudière', amount: 90, period: 'semiannual' }] }, '2026-10')).toBe(15)
    expect(judgedMonths({ kind: 'semiannual', value: 600 })).toBe(6)
  })
})

describe('budget sur 2 ans', () => {
  it('se ramène au mois sur vingt-quatre mois, en tout ou pour un item', () => {
    expect(monthlyAmount({ kind: 'biennial', value: 480 }, '2026-10')).toBe(20)
    expect(monthlyAmount({ kind: 'items', items: [{ label: 'Contrôle technique', amount: 96, period: 'biennial' }, { label: 'Vignette', amount: 12, period: 'annual' }] }, '2026-10')).toBe(5)
  })

  it('se juge sur vingt-quatre mois', () => {
    expect(judgedMonths({ kind: 'biennial', value: 480 })).toBe(24)
    expect(judgedMonths({ kind: 'items', items: [{ label: 'CT', amount: 96, period: 'biennial' }] })).toBe(24)
    expect(judgedMonths({ kind: 'annual', value: 120 })).toBe(12)
  })

  it('se juge par sa période, la plus longue de ses items, ou sur sa durée au mois', () => {
    expect(judgedMonths({ kind: 'quarterly', value: 90 })).toBe(3)
    expect(judgedMonths({ kind: 'items', items: [{ label: 'Coupe', amount: 22, period: 'quarterly' }, { label: 'Couleur', amount: 140, period: 'semiannual' }] })).toBe(6)
    expect(judgedMonths({ kind: 'items', items: [{ label: 'Abonnement', amount: 10 }] })).toBeNull()
    expect(judgedMonths({ kind: 'monthly', value: 231.6 })).toBeNull()
  })
})

describe('prix par jour', () => {
  const cantine = { kind: 'days' as const, value: 4.5, days: [1, 2, 4, 5] as (1 | 2 | 4 | 5)[], skipPublicHolidays: true, schoolZone: 'B' as const }

  it('se multiplie par le nombre de ses jours dans le mois', () => {
    // Octobre 2026, zone B : dix jours de cantine avant la Toussaint.
    expect(monthlyAmount(cantine, '2026-10')).toBe(45)
    expect(monthlyAmount(cantine, '2027-08')).toBe(0)
  })

  it('se décrit en clair', () => {
    expect(describeAmount(cantine, (value) => `${value} €`)).toBe('4.5 € par jour, lundi, mardi, jeudi et vendredi, sauf jours fériés et vacances zone B')
    expect(describeAmount({ ...cantine, duringSchoolHolidays: true }, (value) => `${value} €`)).toBe('4.5 € par jour, lundi, mardi, jeudi et vendredi, pendant les vacances zone B, sauf jours fériés')
  })
})

describe('jours choisis dans un calendrier', () => {
  const loisirs = { kind: 'dates' as const, value: 20, dates: ['2026-10-19', '2026-10-20', '2026-10-27', '2026-11-02'] }

  it('coûte, un mois, le prix fois ses jours choisis', () => {
    expect(monthlyAmount(loisirs, '2026-10')).toBe(60)
    expect(monthlyAmount(loisirs, '2026-11')).toBe(20)
    expect(monthlyAmount(loisirs, '2026-12')).toBe(0)
  })

  it('se décrit en clair', () => {
    expect(describeAmount(loisirs, (value) => `${value} €`)).toBe('20 € par jour, 4 jours choisis')
  })
})

describe('budget de l’année d’une dépense périodique', () => {
  it('ramène tout rythme à l’année ; les montants sur 2 ans à part, en entier', () => {
    const items = [
      { label: 'Coupe', amount: 22, period: 'quarterly' as const },
      { label: 'Couleur', amount: 140, period: 'semiannual' as const },
      { label: 'Contrôle', amount: 96, period: 'biennial' as const },
    ]
    expect(yearlyAmount({ kind: 'items', items }, '2026-10')).toEqual({ annual: 368, biennial: 96 })
    expect(yearlyAmount({ kind: 'semiannual', value: 120 }, '2026-10')).toEqual({ annual: 240, biennial: 0 })
    expect(yearlyAmount({ kind: 'biennial', value: 960 }, '2026-10')).toEqual({ annual: 0, biennial: 960 })
  })
})
