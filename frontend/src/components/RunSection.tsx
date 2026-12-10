import { useRunStore, answerRun, cancelRun, continueRun, discardRun } from '../stores/runStore'
import { PlanCard } from './PlanCard'
import { RunProgress } from './RunProgress'

export function RunSection() {
  const run = useRunStore(s => s.run)
  const busy = useRunStore(s => s.busy)
  if (!run) return null
  if (run.status === 'waiting_answers') {
    return (
      <PlanCard
        run={run}
        busy={busy}
        onSubmit={answers => answerRun(run.id, answers)}
        onCancel={() => void cancelRun(run.id)}
      />
    )
  }
  return (
    <RunProgress
      run={run}
      busy={busy}
      onContinue={() => void continueRun(run.id)}
      onCancel={() => (run.status === 'budget_exhausted' ? discardRun() : void cancelRun(run.id))}
    />
  )
}
