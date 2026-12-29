import { Button, DeleteButton, DisclosureButton, FlatSelector, IconButton, Input, Select, type FlatSelectorOption } from '../ds'
import { useId, useState } from 'react'
import { billable, billedMonth, datesIn, monthlyAmount, PERIOD_LABELS, PERIOD_SHORT } from '../lib/amount'
import { isSchoolHoliday, publicHolidays, scheduledDays, scheduleWarning, SCHOOL_ZONES, WEEKDAY_NAMES, WEEKDAY_SHORT, WEEKDAYS } from '../lib/calendar'
import { addCategory, budgetAt, deleteCategory, editCategory, moveCategory, removeVersion, setOpening, upsertVersion, versionMonthly, versionsOf } from '../lib/budget'
import { createId, formatEuro, nowIso } from '../lib/format'
import { addMonths, monthLabel, monthLabelOf } from '../lib/month'
import { budgetExpenseTotal, projectCategoryIds, projectMonthly, projectSaved, projectTotal, unlinkExpenseTotal } from '../lib/projects'
import { scopePrefix, type Scope } from '../lib/scope'
import { sortedGroups } from '../lib/summary'
import type { Amount, CategoryIcon, Month, Period, SchoolZone, State, Weekday } from '../lib/types'
import CategoryGlyph from './CategoryGlyph'
import IconPicker from './IconPicker'
import MonthInput from './MonthInput'
import NumberField from './NumberField'
import PeriodButton from './PeriodButton'

type AmountKind = Period | 'items' | 'days' | 'dates' | 'total'

type Payment = 'due' | 'monthly'

/** Un total payé à l'échéance (des vacances : on met de côté, on paie en partant) ou chaque mois (une régularisation d'impôts). */
const PAYMENTS: FlatSelectorOption<Payment>[] = [
  { id: 'due', label: 'À l’échéance' },
  { id: 'monthly', label: 'Mensuel' },
]

const COMMON = 'common'
const toScope = (id: string): Scope => (id === COMMON ? null : id)

/** Les budgets où une dépense peut aller : le commun, puis chacun. */
function scopeOptions(state: State): FlatSelectorOption<string>[] {
  return [{ id: COMMON, label: 'Foyer' }, ...state.people.map((person) => ({ id: person.id, label: person.name || 'Sans nom' }))]
}

const BILLING: FlatSelectorOption<'same' | 'next'>[] = [
  { id: 'same', label: 'Le mois même' },
  { id: 'next', label: 'Le mois suivant' },
]

const SCHOOL_MODES: FlatSelectorOption<'outside' | 'during'>[] = [
  { id: 'outside', label: 'Hors' },
  { id: 'during', label: 'Pendant' },
]

const ZONE_OPTIONS: FlatSelectorOption<SchoolZone>[] = SCHOOL_ZONES.map((zone) => ({ id: zone, label: `Zone ${zone}` }))

/** La zone du foyer : celle de ses autres dépenses « par jour » (la plus fréquente), sinon A. */
function homeZone(state: State): SchoolZone {
  const counts = new Map<SchoolZone, number>()
  for (const version of state.budgets) if (version.amount.kind === 'days' && version.amount.schoolZone) counts.set(version.amount.schoolZone, (counts.get(version.amount.schoolZone) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'A'
}

const KIND_OPTIONS: FlatSelectorOption<AmountKind>[] = [
  { id: 'monthly', label: PERIOD_SHORT.monthly, ariaLabel: 'Montant mensuel' },
  { id: 'quarterly', label: PERIOD_SHORT.quarterly, ariaLabel: 'Montant trimestriel' },
  { id: 'semiannual', label: PERIOD_SHORT.semiannual, ariaLabel: 'Montant semestriel' },
  { id: 'annual', label: PERIOD_SHORT.annual, ariaLabel: 'Montant annuel' },
  { id: 'biennial', label: PERIOD_SHORT.biennial, ariaLabel: 'Montant sur deux ans' },
  { id: 'items', label: 'Items', ariaLabel: 'Somme d’items' },
  { id: 'days', label: 'Jours', ariaLabel: 'Prix par jour, certains jours de la semaine' },
  { id: 'dates', label: 'Calendrier', ariaLabel: 'Prix par jour, des jours choisis dans un calendrier' },
  { id: 'total', label: 'Total', ariaLabel: 'Un total, réparti entre deux dates' },
]

interface DraftItem {
  id: string
  label: string
  amount: number | null
  period: Period
}

const blankItem = (): DraftItem => ({ id: createId(), label: '', amount: null, period: 'monthly' })

interface Draft {
  name: string
  icon: CategoryIcon | undefined
  kind: AmountKind
  value: number | null
  items: DraftItem[]
  /** Pour un prix par jour : les jours de la semaine, et ce qu'on en retire. */
  days: Weekday[]
  skipPublicHolidays: boolean
  /** La zone dont les vacances scolaires comptent, ou `null` : elles ne changent rien. */
  schoolZone: SchoolZone | null
  /** Vrai : seuls les jours pendant ces vacances comptent ; faux : ils sont retirés. */
  duringSchoolHolidays: boolean
  /** Pour un calendrier : les jours choisis, `AAAA-MM-JJ`. */
  dates: string[]
  /** Vrai : les jours d'un mois se paient le mois suivant (le centre de loisirs). */
  billedNextMonth: boolean
  /** Pour un total : ses dates, et comment il se paie. */
  start: Month | ''
  end: Month | ''
  payment: Payment
  groupId: string
  /** Ce qu'elle a déjà sur l'épargne, et au 1er de quel mois. */
  opening: number | null
  openingMonth: Month
  note: string
  from: Month
}

function draftFrom(state: State, categoryId: string | null, month: Month, groupId: string | undefined): Draft {
  const category = categoryId ? state.categories.find((c) => c.id === categoryId) : undefined
  const version = categoryId ? budgetAt(state, categoryId, month) ?? versionsOf(state, categoryId).at(-1) : undefined
  const amount: Amount = version?.amount ?? { kind: 'monthly', value: 0 }
  // Une dépense au total : celle d'un projet, dont elle reprend le total, les dates et le paiement.
  const project = categoryId ? state.projects.find((p) => p.budget?.categoryId === categoryId) : undefined
  return {
    name: category?.name ?? '',
    icon: category?.icon,
    kind: project ? 'total' : amount.kind === 'none' ? 'monthly' : amount.kind,
    value: project ? projectTotal(project) : amount.kind === 'items' || amount.kind === 'none' ? null : amount.value,
    start: project?.start ?? '',
    end: project?.target ?? '',
    payment: project?.payment ?? 'due',
    // Au total, les lignes de son projet (dont la somme fait le total) ; en items, les siens.
    items: project
      ? project.items.map((item) => ({ id: item.id, label: item.label, amount: item.amount, period: 'monthly' as const }))
      : amount.kind === 'items'
        ? amount.items.map((item) => ({ id: createId(), label: item.label, amount: item.amount, period: item.period ?? 'monthly' }))
        : [blankItem()],
    // Par défaut, les jours d'école : du lundi au vendredi, hors jours fériés.
    days: amount.kind === 'days' ? amount.days : [1, 2, 3, 4, 5],
    skipPublicHolidays: amount.kind === 'days' ? (amount.skipPublicHolidays ?? false) : true,
    schoolZone: amount.kind === 'days' ? (amount.schoolZone ?? null) : null,
    duringSchoolHolidays: amount.kind === 'days' && amount.duringSchoolHolidays === true,
    dates: amount.kind === 'dates' ? amount.dates : [],
    billedNextMonth: version?.billedNextMonth === true,
    groupId: version?.groupId ?? groupId ?? state.groups[0]?.id ?? '',
    opening: category?.opening?.amount ?? null,
    openingMonth: category?.opening?.month ?? month,
    note: version?.note ?? '',
    from: month,
  }
}

function toAmount(draft: Draft): Amount {
  if (draft.kind === 'items') {
    return { kind: 'items', items: draft.items.filter((item) => item.amount !== null).map((item) => ({ label: item.label.trim(), amount: item.amount ?? 0, ...(item.period !== 'monthly' ? { period: item.period } : {}) })) }
  }
  if (draft.kind === 'days') {
    return {
      kind: 'days',
      value: draft.value ?? 0,
      days: [...draft.days].sort((a, b) => a - b),
      ...(draft.skipPublicHolidays ? { skipPublicHolidays: true } : {}),
      ...(draft.schoolZone ? { schoolZone: draft.schoolZone } : {}),
      ...(draft.schoolZone && draft.duringSchoolHolidays ? { duringSchoolHolidays: true } : {}),
    }
  }
  if (draft.kind === 'dates') return { kind: 'dates', value: draft.value ?? 0, dates: [...draft.dates].sort() }
  return { kind: draft.kind === 'total' ? 'monthly' : draft.kind, value: draft.value ?? 0 }
}

/**
 * Le formulaire d'une DÉPENSE (le stockage dit « catégorie », cf. types.ts) : ce qu'elle coûte, à
 * quel rythme, dans quelle catégorie — qui dit comment on la partage et si on l'épargne —, puis
 * sa note et l'historique de ses changements. Chaque changement pose une version à partir du MOIS EN COURS : le
 * budget d'avant ne bouge pas, et l'historique garde chaque changement. Plusieurs modifications dans
 * le même mois n'en font qu'une, la dernière.
 *
 * Le même formulaire sert dans la ligne de la catégorie (bouton section dépliante) et dans la
 * feuille de création. Son brouillon part de la catégorie à son montage : l'app le remonte à chaque
 * ouverture. Une catégorie qui existe s'enregistre au fil de la saisie ; `onDone` suit une création
 * ou une suppression. Une nouvelle dépense naît dans la catégorie `groupId`.
 */
export default function CategoryForm({
  categoryId,
  month,
  state,
  update,
  onDone,
  groupId,
  initialKind,
}: {
  groupId?: string
  /** La périodicité proposée à une nouvelle dépense : à l'année pour une enveloppe. */
  initialKind?: Period
  categoryId: string | null
  month: Month
  state: State
  update: (change: (state: State) => State) => void
  onDone: () => void
}) {
  const uid = useId()
  const [draft, setDraft] = useState<Draft>(() => {
    const initial = draftFrom(state, categoryId, month, groupId)
    return initialKind ? { ...initial, kind: initialKind, value: null } : initial
  })
  const [choosingIcon, setChoosingIcon] = useState(false)

  const isNew = categoryId === null
  const isValid = (d: Draft) => d.name.trim() !== '' && state.groups.some((g) => g.id === d.groupId) && (d.kind === 'items' ? d.items.some((item) => item.amount !== null) : d.value !== null && (d.kind !== 'days' || (d.days.length > 0 && (!d.duringSchoolHolidays || d.schoolZone !== null))) && (d.kind !== 'total' || (d.end !== '' && (d.start === '' || d.start <= d.end))))
  const valid = isValid(draft)
  const versions = categoryId ? versionsOf(state, categoryId) : []
  // Le budget de la dépense : le commun, ou celui d'une personne. À plusieurs, elle peut passer de
  // l'un à l'autre, à partir du mois en cours comme tout changement : les mois d'avant restent dans
  // l'ancien. Pas celle d'un projet, qui s'épargne dans le budget du projet.
  const budgetOf = (id: string): Scope => state.groups.find((g) => g.id === id)?.owner ?? null
  const scope = budgetOf(draft.groupId)
  const isProject = categoryId !== null && projectCategoryIds(state).has(categoryId)
  const budgetOptions = state.people.length > 1 && !isProject && !isNew ? scopeOptions(state) : []
  /** Passe la dépense dans un autre budget : dans sa catégorie du même type (à épargner ou non),
   *  sinon sa première, sinon une catégorie qui naît pour elle. */
  const moveTo = (target: Scope) => {
    if (!categoryId || target === scope) return
    const save = state.groups.find((g) => g.id === draft.groupId)?.save ?? false
    const groups = sortedGroups(state, target)
    const groupId = (groups.find((g) => g.save === save) ?? groups[0])?.id ?? `${scopePrefix(target)}${createId()}`
    setDraft({ ...draft, groupId })
    update((current) => moveCategory(current, categoryId, groupId, target, draft.from, nowIso()))
  }
  const groupOptions = sortedGroups(state, scope).map((group) => ({ value: group.id, label: group.name }))
  const groupName = (id: string) => {
    const group = state.groups.find((g) => g.id === id)
    if (!group) return '?'
    const owner = state.people.length > 1 && group.owner ? state.people.find((p) => p.id === group.owner)?.name : undefined
    return owner ? `${group.name} (${owner})` : group.name
  }

  const isSaved = (d: Draft) => state.groups.find((g) => g.id === d.groupId)?.save === true

  /** Écrit le brouillon : la catégorie (nom, icône) et sa version du mois en cours. */
  const write = (d: Draft) => {
    const now = nowIso()
    const amount = toAmount(d)
    const id = categoryId ?? createId()
    // Déjà de côté : seulement une dépense à épargner a quelque chose sur l'épargne.
    const withOpening = (current: State) =>
      isSaved(d) ? setOpening(current, id, d.opening === null ? undefined : { amount: d.opening, month: d.openingMonth }, now) : current
    // Au total : la dépense d'un projet, dont la mensualité se recale (cf. `budgetExpenseTotal`).
    if (d.kind === 'total' && d.end !== '') {
      const items = d.items.filter((item) => item.amount !== null).map((item) => ({ id: item.id, label: item.label.trim(), amount: item.amount ?? 0 }))
      const expense = { categoryId: id, name: d.name.trim(), ...(d.icon ? { icon: d.icon } : {}), total: d.value ?? 0, items, ...(d.start ? { start: d.start } : {}), end: d.end, ...(d.payment === 'monthly' ? { payment: 'monthly' as const } : {}), groupId: d.groupId }
      update((current) => {
        const total = (from: State) => budgetExpenseTotal(from, expense, d.from, now)
        // Ce qui est déjà de côté baisse la mensualité : posé avant de la recaler. Une dépense qui
        // naît n'existe qu'après, elle se recale une seconde fois.
        const next = total(withOpening(current))
        const opened = withOpening(next)
        return opened === next ? next : total(opened)
      })
      return
    }
    update((current) => {
      // La répartition et l'épargne sont celles de la catégorie : copiées pour les apps d'avant.
      const group = current.groups.find((g) => g.id === d.groupId)
      const version = { categoryId: id, from: d.from, groupId: d.groupId, splitKeyId: group?.splitKeyId ?? 'prorata', amount, save: group?.save ?? false, updatedAt: now, ...(d.billedNextMonth && billable(amount) ? { billedNextMonth: true } : {}), ...(d.note.trim() ? { note: d.note.trim() } : {}) }
      if (isNew) return withOpening(addCategory(current, { id, name: d.name.trim(), ...(d.icon ? { icon: d.icon } : {}), updatedAt: now }, version))
      // Plus au total : elle redevient une dépense comme une autre, sans son projet.
      return withOpening(upsertVersion(editCategory(unlinkExpenseTotal(current, id), id, { name: d.name.trim(), icon: d.icon }, now), version))
    })
  }

  // Une catégorie qui existe s'enregistre à chaque changement, dès que le brouillon est valable :
  // pas de bouton Enregistrer. Une nouvelle attend « Créer », pour ne pas naître à la première lettre.
  const change = (next: Draft) => {
    setDraft(next)
    if (!isNew && isValid(next)) write(next)
  }

  const create = () => {
    write(draft)
    onDone()
  }

  const remove = () => {
    if (!categoryId) return
    update((current) => deleteCategory(current, categoryId))
    onDone()
  }

  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault()
        if (isNew && valid) create()
      }}
    >
      <div className="field">
        <label htmlFor={`${uid}-name`}>Nom</label>
        <Input id={`${uid}-name`} value={draft.name} autoFocus={isNew} onChange={(event) => change({ ...draft, name: event.target.value })} />
      </div>

      {/* L'icône, devant le nom dans la ligne : n'importe laquelle des icônes Nerd Font. */}
      <div className="field">
        <span className="field-label">Icône</span>
        <div className="icon-field">
          <Button icon={draft.icon ? undefined : 'plus'} onClick={() => setChoosingIcon(true)}>
            {draft.icon && <CategoryGlyph icon={draft.icon} className="icon-preview" />}
            {draft.icon ? 'Changer' : 'Choisir une icône'}
          </Button>
          {draft.icon && <DeleteButton label="Retirer l’icône" onDelete={() => change({ ...draft, icon: undefined })} />}
        </div>
        {/* Monté le temps du choix seulement : chaque ligne de catégorie a son formulaire, et
            n'a pas à garder un sélecteur caché. */}
        {choosingIcon && <IconPicker value={draft.icon} onPick={(icon) => change({ ...draft, icon })} onClose={() => setChoosingIcon(false)} />}
      </div>

      <div className="field">
        <span className="field-label">Montant</span>
        <FlatSelector label="Périodicité" options={KIND_OPTIONS} multiline value={draft.kind} onChange={(kind) => change({ ...draft, kind })} />
        {draft.kind === 'items' ? (
          <ul className="items">
            {draft.items.map((item, index) => (
              <li className="item-row item-row-period" key={item.id}>
                <Input
                  aria-label={`Libellé de l’item ${index + 1}`}
                  placeholder="Libellé"
                  value={item.label}
                  onChange={(event) => change({ ...draft, items: draft.items.map((i) => (i.id === item.id ? { ...i, label: event.target.value } : i)) })}
                />
                <NumberField
                  id={`${uid}-item-${item.id}`}
                  value={item.amount}
                  placeholder="0,00"
                  onChange={(amount) => change({ ...draft, items: draft.items.map((i) => (i.id === item.id ? { ...i, amount } : i)) })}
                />
                <PeriodButton
                  label={`Périodicité de l’item ${index + 1}`}
                  value={item.period}
                  onChange={(period) => change({ ...draft, items: draft.items.map((i) => (i.id === item.id ? { ...i, period } : i)) })}
                />
                <DeleteButton
                  label={`Retirer l’item ${index + 1}`}
                  disabled={draft.items.length === 1}
                  onDelete={() => change({ ...draft, items: draft.items.filter((i) => i.id !== item.id) })}
                />
              </li>
            ))}
            <li>
              <Button size="sm" icon="plus" onClick={() => change({ ...draft, items: [...draft.items, blankItem()] })}>
                Un item
              </Button>
            </li>
          </ul>
        ) : draft.kind === 'total' ? (
          <TotalField uid={uid} draft={draft} month={month} state={state} categoryId={categoryId} onChange={change} />
        ) : draft.kind === 'dates' ? (
          <DatesField uid={uid} draft={draft} month={month} homeZone={homeZone(state)} onChange={change} />
        ) : draft.kind === 'days' ? (
          <DaysField uid={uid} draft={draft} month={month} homeZone={homeZone(state)} onChange={change} />
        ) : (
          <NumberField id={`${uid}-value`} value={draft.value} placeholder="0,00" suffix={PERIOD_LABELS[draft.kind]} onChange={(value) => change({ ...draft, value })} />
        )}
        {/* Au mois ou plus souvent : payée le mois même, ou le suivant (le centre de loisirs). */}
        {draft.kind !== 'total' && billable(toAmount(draft)) && (
          <>
            <span className="field-label" aria-hidden="true">
              Facturé
            </span>
            <FlatSelector
              label="Facturé"
              options={BILLING}
              value={draft.billedNextMonth ? 'next' : 'same'}
              onChange={(billing) => change({ ...draft, billedNextMonth: billing === 'next' })}
            />
          </>
        )}
      </div>

      {/* Le budget, à plusieurs : passer au commun ou à une autre personne la range dans une
          catégorie de ce budget-là, à partir du mois en cours. Replié par défaut, l'en-tête dit le
          budget courant : on n'en change pas d'un appui égaré. */}
      {budgetOptions.length > 1 && (
        <DisclosureButton className="budget-move line-button" icon="bank" title="Budget" hint={budgetOptions.find((option) => option.id === (scope ?? COMMON))?.label}>
          <FlatSelector
            label="Budget"
            options={budgetOptions}
            multiline={budgetOptions.length > 3}
            value={scope ?? COMMON}
            onChange={(id) => moveTo(toScope(id))}
          />
        </DisclosureButton>
      )}

      {/* La catégorie dit comment on partage et si on épargne. En changer pose une version :
          les mois d'avant restent dans l'ancienne. */}
      <div className="field">
        <label htmlFor={`${uid}-group`}>Catégorie</label>
        <Select id={`${uid}-group`} options={groupOptions} value={draft.groupId} onChange={(event) => change({ ...draft, groupId: event.target.value })} />
      </div>

      {/* À épargner : ce qu'il y a déjà sur le compte épargne pour elle, au 1er d'un mois. */}
      {isSaved(draft) && (
        <div className="opening-fields">
          <NumberField id={`${uid}-opening`} label="Déjà de côté" value={draft.opening} placeholder="0,00" onChange={(opening) => change({ ...draft, opening })} />
          <div className="field">
            <label htmlFor={`${uid}-opening-month`}>Au 1er</label>
            <MonthInput id={`${uid}-opening-month`} value={draft.openingMonth} onChange={(openingMonth) => openingMonth && change({ ...draft, openingMonth })} />
          </div>
        </div>
      )}

      <div className="field">
        <label htmlFor={`${uid}-note`}>Note</label>
        <Input id={`${uid}-note`} value={draft.note} placeholder="Constaté, échéance, rappel…" onChange={(event) => change({ ...draft, note: event.target.value })} />
      </div>
      {versions.length > 0 && (
        <div className="field">
          <span className="field-label">Historique des changements</span>
          <ul className="history">
            {versions
              .slice()
              .reverse()
              .map((version) => (
                <li className="history-row" key={version.from}>
                  <span>{monthLabel(version.from)}</span>
                  <span className="numeric">
                    {version.amount.kind === 'none'
                      ? 'plus budgété'
                      : version.amount.kind === 'days' || version.amount.kind === 'dates'
                        ? `${formatEuro(version.amount.value)}/j`
                        : formatEuro(versionMonthly(version, version.from))}
                    <small className="muted"> · {groupName(version.groupId)}</small>
                  </span>
                  <DeleteButton
                    label={`Retirer la version de ${monthLabel(version.from)}`}
                    onDelete={() => {
                      if (!categoryId) return
                      update((current) => removeVersion(current, categoryId, version.from))
                      if (versions.length === 1) onDone()
                    }}
                  />
                </li>
              ))}
          </ul>
        </div>
      )}

      <div className="form-actions">
        {isNew ? (
          <Button tone="primary" type="submit" disabled={!valid}>
            Créer
          </Button>
        ) : (
          <DeleteButton withLabel label="Supprimer la dépense" confirmLabel="Confirmer : supprimer la dépense et son historique" onDelete={remove} />
        )}
      </div>
    </form>
  )
}

/**
 * Un prix par jour, des jours CHOISIS dans un calendrier : le centre de loisirs, les seuls jours où
 * les enfants y vont. Un mois à la fois (‹ ›), en semaines du lundi au dimanche ; chaque jour est
 * un bouton à bascule. Les vacances scolaires de la zone du foyer sont soulignées, les jours fériés
 * estompés, pour s'y retrouver. Dessous, ce que coûte le mois en cours — facturé le mois suivant,
 * les jours du mois d'avant, qui est aussi celui que le calendrier montre d'abord.
 */
function DatesField({ uid, draft, month, homeZone, onChange }: { uid: string; draft: Draft; month: Month; homeZone: SchoolZone; onChange: (draft: Draft) => void }) {
  const counted = billedMonth(draft, month)
  const [shown, setShown] = useState<Month>(counted)
  const chosen = new Set(draft.dates)
  const [year, monthIndex] = shown.split('-').map(Number)
  const length = new Date(Date.UTC(year, monthIndex, 0)).getUTCDate()
  const offset = (new Date(Date.UTC(year, monthIndex - 1, 1)).getUTCDay() + 6) % 7
  const holidays = publicHolidays(year)
  const dates = Array.from({ length }, (_, index) => `${shown}-${String(index + 1).padStart(2, '0')}`)
  const toggle = (date: string) => onChange({ ...draft, dates: chosen.has(date) ? draft.dates.filter((d) => d !== date) : [...draft.dates, date].sort() })
  const count = datesIn(draft.dates, counted)
  const inShown = datesIn(draft.dates, shown)
  return (
    <>
      <NumberField id={`${uid}-value`} value={draft.value} placeholder="0,00" suffix="par jour" onChange={(value) => onChange({ ...draft, value })} />
      <div className="calendar" role="group" aria-label={`Jours choisis, ${monthLabel(shown).toLowerCase()}`}>
        <div className="calendar-head">
          <IconButton icon="arrow_left" label="Mois précédent" onClick={() => setShown(addMonths(shown, -1))} />
          <span className="calendar-month">
            {monthLabel(shown)}
            {inShown > 0 && <small className="muted"> · {inShown} j</small>}
          </span>
          <IconButton icon="arrow_left" className="calendar-next" label="Mois suivant" onClick={() => setShown(addMonths(shown, 1))} />
        </div>
        <div className="calendar-grid">
          {WEEKDAYS.map((day) => (
            <span key={day} className="calendar-weekday muted" aria-hidden="true">
              {WEEKDAY_SHORT[day]}
            </span>
          ))}
          {dates.map((date, index) => {
            const on = chosen.has(date)
            const school = isSchoolHoliday(date, homeZone)
            const off = holidays.has(date)
            return (
              <Button
                key={date}
                size="sm"
                className={`calendar-day${school ? ' calendar-school' : ''}${off ? ' calendar-off' : ''}`}
                style={index === 0 ? { gridColumnStart: offset + 1 } : undefined}
                active={on}
                aria-pressed={on}
                aria-label={`${Number(date.slice(8))} ${monthLabel(shown).toLowerCase()}${school ? ', vacances' : ''}${off ? ', férié' : ''}`}
                onClick={() => toggle(date)}
              >
                {Number(date.slice(8))}
              </Button>
            )
          })}
        </div>
      </div>
      <p className="field-hint muted">
        Soulignés : les vacances zone {homeZone}. En {monthLabel(month).toLowerCase()} : {count} jour{count > 1 ? 's' : ''}
        {counted !== month ? ` ${monthLabelOf(counted).toLowerCase()}` : ''}, soit {formatEuro(Math.round((draft.value ?? 0) * count * 100) / 100)}.
      </p>
    </>
  )
}

/**
 * Un prix par JOUR (cf. lib/calendar.ts) : le prix d'un jour, les jours de la semaine où la dépense
 * revient — des boutons à bascule, un par jour —, puis les vacances scolaires : hors vacances, ce
 * qu'on retire en boutons à bascule aussi (Fériés, Zone A, Zone B, Zone C) ; pendant les vacances
 * seulement, la zone en sélecteur plat (celle du foyer par défaut), puis les jours fériés qu'on
 * retire ou non.
 * Dessous, ce que ça donne pour le mois : le nombre de jours et le montant, qui varient d'un mois
 * à l'autre.
 */
function DaysField({ uid, draft, month, homeZone, onChange }: { uid: string; draft: Draft; month: Month; homeZone: SchoolZone; onChange: (draft: Draft) => void }) {
  const schedule = {
    days: draft.days,
    skipPublicHolidays: draft.skipPublicHolidays,
    ...(draft.schoolZone ? { schoolZone: draft.schoolZone, duringSchoolHolidays: draft.duringSchoolHolidays } : {}),
  }
  const during = draft.duringSchoolHolidays
  // Facturés le mois suivant : ce mois-ci paie les jours du mois d'avant.
  const counted = billedMonth(draft, month)
  const count = scheduledDays(counted, schedule)
  const total = monthlyAmount({ kind: 'days', value: draft.value ?? 0, ...schedule }, counted)
  const warning = scheduleWarning(counted, schedule)
  const toggle = (day: Weekday) => onChange({ ...draft, days: draft.days.includes(day) ? draft.days.filter((d) => d !== day) : [...draft.days, day] })
  return (
    <>
      <NumberField id={`${uid}-value`} value={draft.value} placeholder="0,00" suffix="par jour" onChange={(value) => onChange({ ...draft, value })} />
      <div className="weekday-row" role="group" aria-label="Jours de la semaine">
        {WEEKDAYS.map((day) => {
          const on = draft.days.includes(day)
          return (
            <Button key={day} size="sm" className="weekday" active={on} aria-pressed={on} aria-label={WEEKDAY_NAMES[day]} onClick={() => toggle(day)}>
              {WEEKDAY_SHORT[day]}
            </Button>
          )
        })}
      </div>
      {/* Hors vacances, ou pendant seulement : le centre de loisirs n'ouvre que pendant les vacances. */}
      <FlatSelector
        label="Vacances scolaires"
        options={SCHOOL_MODES}
        value={during ? 'during' : 'outside'}
       onChange={(mode) =>
          onChange({ ...draft, duringSchoolHolidays: mode === 'during', ...(mode === 'during' && !draft.schoolZone ? { schoolZone: homeZone } : {}) })
        }
      />
      {/* La zone, en sélecteur plat : pendant les vacances, il en faut une. */}
      {during && <FlatSelector label="Zone de vacances" options={ZONE_OPTIONS} value={draft.schoolZone ?? homeZone} onChange={(zone) => onChange({ ...draft, schoolZone: zone })} />}
      {/* Ce qu'on retire, en boutons à bascule comme les jours : les jours fériés, et hors vacances
          les vacances d'une zone — une seule à la fois, un second appui sur la sienne la retire. */}
      <span className="field-label" id={`${uid}-except`}>
        Sauf
      </span>
      <div className="except-row" role="group" aria-labelledby={`${uid}-except`}>
        <Button
          size="sm"
          active={draft.skipPublicHolidays}
          aria-pressed={draft.skipPublicHolidays}
          aria-label="Sauf jours fériés"
          onClick={() => onChange({ ...draft, skipPublicHolidays: !draft.skipPublicHolidays })}
        >
          Fériés
        </Button>
        {!during &&
          SCHOOL_ZONES.map((zone) => {
            const on = draft.schoolZone === zone
            return (
              <Button key={zone} size="sm" active={on} aria-pressed={on} aria-label={`Sauf vacances zone ${zone}`} onClick={() => onChange({ ...draft, schoolZone: on ? null : zone })}>
                Zone {zone}
              </Button>
            )
          })}
      </div>
      <p className="field-hint muted">
        {draft.days.length === 0
          ? 'Choisissez au moins un jour.'
          : `En ${monthLabel(month).toLowerCase()} : ${count} jour${count > 1 ? 's' : ''}${counted !== month ? ` ${monthLabelOf(counted).toLowerCase()}` : ''}, soit ${formatEuro(total)}.`}
        {warning && ` ${warning}`}
      </p>
    </>
  )
}

/**
 * Un TOTAL, réparti entre deux dates : le montant, la date de début (vide, dès ce mois-ci), la date
 * de fin, et le paiement — à l'échéance (on met de côté, on paie en partant) ou chaque mois sur le
 * compte. Dessous, la mensualité que ça donne, sur ce qui reste à payer.
 */
function TotalField({ uid, draft, month, state, categoryId, onChange }: { uid: string; draft: Draft; month: Month; state: State; categoryId: string | null; onChange: (draft: Draft) => void }) {
  const project = categoryId ? state.projects.find((p) => p.budget?.categoryId === categoryId) : undefined
  const paid = project ? projectSaved(state, project, month) : 0
  const from = draft.start !== '' && draft.start > month ? draft.start : month
  // Comme le budget (cf. `syncProjectBudget`) : la mensualité répartit ce qui restait à payer au début du mois.
  const before = project ? projectSaved(state, project, addMonths(month, -1)) : 0
  const monthly = draft.end !== '' && draft.end >= from ? projectMonthly(draft.value ?? 0, before, from, draft.end) : null
  // Les lignes (les forfaits, la location…) : leur somme fait le total.
  const setItems = (items: DraftItem[]) => {
    const amounts = items.filter((item) => item.amount !== null)
    onChange({ ...draft, items, value: amounts.length > 0 ? Math.round(amounts.reduce((sum, item) => sum + (item.amount ?? 0), 0) * 100) / 100 : null })
  }
  return (
    <>
      <ul className="items">
        {draft.items.map((item, index) => (
          <li className="item-row" key={item.id}>
            <Input
              aria-label={`Libellé de la ligne ${index + 1}`}
              placeholder="Libellé"
              value={item.label}
              onChange={(event) => setItems(draft.items.map((i) => (i.id === item.id ? { ...i, label: event.target.value } : i)))}
            />
            <NumberField id={`${uid}-line-${item.id}`} value={item.amount} placeholder="0,00" onChange={(amount) => setItems(draft.items.map((i) => (i.id === item.id ? { ...i, amount } : i)))} />
            <DeleteButton label={`Retirer la ligne ${index + 1}`} disabled={draft.items.length === 1} onDelete={() => setItems(draft.items.filter((i) => i.id !== item.id))} />
          </li>
        ))}
        <li>
          <Button size="sm" icon="plus" onClick={() => setItems([...draft.items, blankItem()])}>
            Une ligne
          </Button>
        </li>
      </ul>
      <p className="field-hint muted">{draft.value === null ? 'Saisissez au moins un montant.' : `${formatEuro(draft.value)} au total.`}</p>
      <div className="field">
        <label htmlFor={`${uid}-start`}>Début</label>
        <MonthInput id={`${uid}-start`} value={draft.start} placeholder="Dès maintenant" onChange={(start) => onChange({ ...draft, start })} />
      </div>
      <div className="field">
        <label htmlFor={`${uid}-end`}>Fin</label>
        <MonthInput id={`${uid}-end`} value={draft.end} onChange={(end) => onChange({ ...draft, end })} />
      </div>
      <div className="field">
        <span className="field-label">Paiement</span>
        <FlatSelector
          label="Paiement"
          options={PAYMENTS}
          value={draft.payment}
          onChange={(payment) => {
            // Payé chaque mois, il va dans une catégorie courante ; à l'échéance, dans une à épargner —
            // de même répartition si possible.
            const current = state.groups.find((g) => g.id === draft.groupId)
            const fitting = state.groups.filter((g) => (g.owner ?? null) === (current?.owner ?? null) && g.save === (payment === 'due'))
            const group = current && current.save === (payment === 'due') ? current : (fitting.find((g) => g.splitKeyId === current?.splitKeyId) ?? fitting[0] ?? current)
            onChange({ ...draft, payment, groupId: group?.id ?? draft.groupId })
          }}
        />
      </div>
      <p className="field-hint muted">
        {draft.end === ''
          ? 'Choisissez la date de fin.'
          : monthly === null
            ? 'La date de fin est avant le début.'
            : `${formatEuro(monthly)} par mois jusqu’en ${monthLabel(draft.end).toLowerCase()}${paid > 0 ? `, ${formatEuro(paid)} déjà payés` : ''}.`}
      </p>
    </>
  )
}
