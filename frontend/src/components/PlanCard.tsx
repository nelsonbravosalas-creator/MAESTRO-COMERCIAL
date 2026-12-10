import { useRef, useState, type FormEvent } from 'react'
import type { RunView } from '../api/api'

const OTRO = '__otro__'

export function PlanCard({
  run,
  busy,
  onSubmit,
  onCancel,
}: {
  run: RunView
  busy: boolean
  onSubmit: (answers: Record<string, string>) => void | Promise<unknown>
  onCancel: () => void
}) {
  const [choice, setChoice] = useState<Record<string, string>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const sent = useRef(false)
  const plan = run.plan?.tipo === 'plan' ? run.plan : null
  if (!plan) return null

  const answer = (id: string) =>
    choice[id] === OTRO ? (other[id] ?? '').trim() : (choice[id] ?? '')
  const complete = plan.preguntas.every(p => answer(p.id))

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (sent.current || !complete) return
    sent.current = true
    try {
      await onSubmit(Object.fromEntries(plan.preguntas.map(p => [p.id, answer(p.id)])))
    } finally {
      sent.current = false
    }
  }

  return (
    <form className="chat-plan" onSubmit={e => void handleSubmit(e)}>
      <strong>{plan.resumen}</strong>
      <ol>
        {plan.pasos.map((p, i) => (
          <li key={i}>{p}</li>
        ))}
      </ol>
      {plan.preguntas.map(p => (
        <fieldset key={p.id}>
          <legend>{p.texto}</legend>
          {[...p.opciones, OTRO].map(o => (
            <label key={o}>
              <input
                type="radio"
                name={`${run.id}-${p.id}`}
                checked={choice[p.id] === o}
                onChange={() => setChoice(c => ({ ...c, [p.id]: o }))}
              />{' '}
              {o === OTRO ? 'Otro' : o}
            </label>
          ))}
          {choice[p.id] === OTRO && (
            <input
              type="text"
              maxLength={500}
              aria-label={`Otra respuesta: ${p.texto}`}
              value={other[p.id] ?? ''}
              onChange={e => setOther(v => ({ ...v, [p.id]: e.target.value }))}
            />
          )}
        </fieldset>
      ))}
      <div className="chat-plan-buttons">
        <button type="submit" className="btn-primary-sm" disabled={busy || !complete}>
          Ejecutar plan
        </button>
        <button type="button" className="btn-sm" disabled={busy} onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  )
}
