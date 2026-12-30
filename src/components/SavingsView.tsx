import { Button, DisclosureButton } from '../ds'
import { useState, type ReactNode } from 'react'
import { formatEuro, formatPercent } from '../lib/format'
import { currentMonth, monthLabel } from '../lib/month'
import { projectSaved, projectStage, projectTotal, type ProjectStage } from '../lib/projects'
import { envelopes, gaugeOf, projectAvailable, savingsTotal, type Envelope } from '../lib/savings'
import { inScope, type Scope } from '../lib/scope'
import { sortedGroups } from '../lib/summary'
import type { Month, Project, State } from '../lib/types'
import { useOpenLine } from '../hooks/useOpenLine'
import CategoryForm from './CategoryForm'
import CategoryGlyph from './CategoryGlyph'
import CategorySheet from './CategorySheet'
import ProjectForm from './ProjectForm'
import ProjectGlyph from './ProjectGlyph'
import ProjectSheet from './ProjectSheet'

/** Un montant disponible : en rouge s'il manque. */
function Available({ amount }: { amount: number }) {
  return <span className={`numeric${amount < 0 ? ' spend-over' : ''}`}>{formatEuro(amount)}</span>
}

/** Une jauge : en gris ce qui est payé, puis en couleur ce qui est de côté ; toute rouge, dépassée. Le texte dessous dit les mêmes chiffres. */
function Gauge({ label, paid = 0, aside = 0, over = false }: { label: string; paid?: number; aside?: number; over?: boolean }) {
  return (
    <span className={`gauge${over ? ' gauge-over' : ''}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((paid + aside) * 100)}>
      {paid > 0 && <span className="gauge-paid" style={{ width: `${paid * 100}%` }} />}
      {aside > 0 && <span className="gauge-aside" style={{ width: `${aside * 100}%` }} />}
    </span>
  )
}

/** Sous le nom d'une enveloppe : sa jauge, le payé de l'année, et ce qu'il reste à dépenser. */
function EnvelopeHint({ envelope, month }: { envelope: Envelope; month: Month }) {
  const gauge = gaugeOf(envelope)
  if (!gauge || !envelope.year) return null
  const { spent, budget } = envelope.year
  const year = month.slice(0, 4)
  return (
    <span className="project-hint">
      <Gauge label={gauge.over ? 'Dépassée' : 'Payé et de côté'} {...gauge} />
      <span>{`${formatEuro(spent)} payés · ${gauge.over ? `dépassée de ${formatEuro(spent - budget)}` : `${formatEuro(budget - spent)} à dépenser`} en ${year}`}</span>
    </span>
  )
}

/** Sous le nom d'une envie : ses dates, sinon ses lignes. */
function wishHint(project: Project, month: Month): string {
  const start = project.start && project.start > month ? `Dès ${monthLabel(project.start).toLowerCase()}` : null
  const target = project.target ? `Pour ${monthLabel(project.target).toLowerCase()}` : null
  return [start, target].filter(Boolean).join(' · ') || project.items.map((item) => item.label || formatEuro(item.amount)).join(', ')
}

/** Sous le nom d'un projet au budget : sa complétion, en barre et en chiffres, et ses dates. */
function ProjectProgress({ state, project, month }: { state: State; project: Project; month: Month }) {
  const total = projectTotal(project)
  const saved = projectSaved(state, project, month)
  const ratio = total > 0 ? Math.min(1, Math.max(0, saved / total)) : 0
  const monthly = project.payment === 'monthly'
  const start = project.start && project.start > month ? `dès ${monthLabel(project.start).toLowerCase()}` : null
  const target = project.target ? `${monthly ? 'jusqu’en' : 'pour'} ${monthLabel(project.target).toLowerCase()}` : null
  return (
    <span className="project-hint">
      {monthly ? <Gauge label="Payé" paid={ratio} /> : <Gauge label="Épargné" aside={ratio} />}
      <span>{[`${formatEuro(saved)} ${monthly ? 'payés' : 'épargnés'} sur ${formatEuro(total)} (${formatPercent(ratio)})`, start, target].filter(Boolean).join(' · ')}</span>
    </span>
  )
}

/**
 * La feuille ÉPARGNE d'un budget : ce qui est de côté, et pour quoi. Les ENVELOPPES, des charges qui
 * reviennent : ce qu'elles ont, et ce qu'il reste à dépenser dans l'année. Les PROJETS au
 * budget, qui mènent un total à une date. Les ENVIES, les projets qui n'y sont pas. Les projets
 * TERMINÉS, repliés. Une ligne se déplie sur son formulaire : celui de la dépense, le même que dans
 * le Budget, ou celui du projet pour une envie.
 */
export default function SavingsView({ state, scope, update }: { state: State; scope: Scope; update: (change: (state: State) => State) => void }) {
  const [creating, setCreating] = useState<{ what: 'project' | 'envelope' | null; generation: number }>({ what: null, generation: 0 })
  const lines = useOpenLine()
  const month = currentMonth()
  // Seul, tout est à soi : pas de « de … » dans les titres.
  const owner = state.people.length > 1 ? state.people.find((person) => person.id === scope) : undefined
  const pots = envelopes(state, scope, month)
  const projects = state.projects.filter((project) => inScope(project, scope)).sort((x, y) => x.name.localeCompare(y.name, 'fr'))
  const at = (stage: ProjectStage) => projects.filter((project) => projectStage(state, project, month) === stage)
  const ongoing = at('ongoing')
  const wishes = at('wish')
  const done = at('done')
  const saveGroup = sortedGroups(state, scope).find((group) => group.save)
  const create = (what: 'project' | 'envelope') => setCreating((c) => ({ what, generation: c.generation + 1 }))
  const close = () => setCreating((c) => ({ ...c, what: null }))

  const line = (id: string, name: ReactNode, amount: ReactNode, hint: ReactNode, form: ReactNode) => (
    <DisclosureButton
      key={id}
      className="line-button"
      open={lines.isOpen(id)}
      onToggle={lines.toggle(id)}
      title={
        <span className="line-head">
          <span className="line-name">{name}</span>
          {amount}
        </span>
      }
      hint={hint}
    >
      {form}
    </DisclosureButton>
  )
  const expenseForm = (id: string, categoryId: string) => <CategoryForm key={lines.formKey(id)} categoryId={categoryId} month={month} state={state} update={update} onDone={lines.close} />
  const projectName = (project: Project) => (
    <>
      <ProjectGlyph icon={project.icon} className="line-icon" />
      {project.name}
    </>
  )
  const projectLine = (project: Project) =>
    line(
      project.id,
      projectName(project),
      project.payment === 'monthly' ? null : <Available amount={projectAvailable(state, project, month)} />,
      <ProjectProgress state={state} project={project} month={month} />,
      project.budget && expenseForm(project.id, project.budget.categoryId),
    )

  return (
    <>
      <section className="section">
        <div className="section-head">
          <div>
            <h2>{owner ? `Épargne de ${owner.name}` : 'Épargne'}</h2>
          </div>
          <p className="savings-total">
            De côté <Available amount={savingsTotal(state, scope, month)} />
          </p>
        </div>
        {pots.length + projects.length === 0 && (
          <div className="empty">
            <h2>Aucune épargne</h2>
          </div>
        )}
      </section>

      {pots.length > 0 && (
        <section className="section" aria-labelledby="savings-envelopes">
          <div className="section-head">
            <h3 id="savings-envelopes">Enveloppes</h3>
          </div>
          <div className="line-buttons">
            {pots.map((pot) =>
              line(
                pot.category.id,
                <>
                  {pot.category.icon && <CategoryGlyph icon={pot.category.icon} className="line-icon" />}
                  {pot.category.name}
                </>,
                <Available amount={pot.available} />,
                pot.year && <EnvelopeHint envelope={pot} month={month} />,
                expenseForm(pot.category.id, pot.category.id),
              ),
            )}
          </div>
        </section>
      )}

      {ongoing.length > 0 && (
        <section className="section" aria-labelledby="savings-projects">
          <div className="section-head">
            <h3 id="savings-projects">Projets</h3>
          </div>
          <div className="line-buttons">{ongoing.map(projectLine)}</div>
        </section>
      )}

      {wishes.length > 0 && (
        <section className="section" aria-labelledby="savings-wishes">
          <div className="section-head">
            <h3 id="savings-wishes">Envies</h3>
          </div>
          <div className="line-buttons">
            {wishes.map((project) =>
              line(
                project.id,
                projectName(project),
                <span className="numeric">{formatEuro(projectTotal(project))}</span>,
                wishHint(project, month),
                <ProjectForm key={lines.formKey(project.id)} projectId={project.id} state={state} scope={scope} update={update} onDone={lines.close} />,
              ),
            )}
          </div>
        </section>
      )}

      {done.length > 0 && (
        <section className="section">
          <DisclosureButton className="line-button" title="Terminés" hint={`${done.length} projet${done.length > 1 ? 's' : ''}`}>
            <div className="line-buttons">{done.map(projectLine)}</div>
          </DisclosureButton>
        </section>
      )}

      {/* L'ajout vient après les listes. Une enveloppe naît dans une catégorie à épargner : il en faut une. */}
      <section className="section section-actions">
        <Button tone="primary" icon="plus" onClick={() => create('project')}>
          Nouveau projet
        </Button>
        {saveGroup && (
          <Button tone="primary" icon="plus" onClick={() => create('envelope')}>
            Nouvelle enveloppe
          </Button>
        )}
      </section>
      <ProjectSheet open={creating.what === 'project'} generation={creating.generation} state={state} scope={scope} update={update} onClose={close} />
      {saveGroup && (
        <CategorySheet
          open={creating.what === 'envelope'}
          creating={{ kind: 'expense', groupId: saveGroup.id, envelope: true }}
          generation={creating.generation}
          month={month}
          state={state}
          update={update}
          onClose={close}
        />
      )}
    </>
  )
}
