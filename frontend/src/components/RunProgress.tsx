import type { RunView } from '../api/api'

export function RunProgress({
  run,
  busy,
  onContinue,
  onCancel,
}: {
  run: RunView
  busy: boolean
  onContinue: () => void
  onCancel: () => void
}) {
  const agotado = run.status === 'budget_exhausted'
  return (
    <div className="chat-plan" role="status">
      <strong>{agotado ? 'La tarea llegó a su tope' : 'Trabajando en segundo plano…'}</strong>
      {run.pasos.length > 0 && (
        <ul>
          {run.pasos.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
      <p className="chat-msg-meta">Costo estimado: US${run.cost_usd.toFixed(2)}</p>
      <div className="chat-plan-buttons">
        {agotado && (
          <button type="button" className="btn-primary-sm" disabled={busy} onClick={onContinue}>
            Continuar
          </button>
        )}
        <button type="button" className="btn-sm" disabled={busy} onClick={onCancel}>
          {agotado ? 'Descartar' : 'Cancelar'}
        </button>
      </div>
    </div>
  )
}
