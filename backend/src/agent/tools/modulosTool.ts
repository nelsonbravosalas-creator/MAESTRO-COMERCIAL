import { applyProjectUpdate } from '../../api/projects'
import { projectUpdateSchema } from '../../schemas/projects'
import { scrubPii } from '../../services/chatbotOps'
import { httpError } from '../../utils/httpError'
import type { AgentTool, AgentToolResult } from '../types'

const valores = (args: Record<string, unknown>) => ({
  status: (args.status as string | undefined) || undefined,
  progress_pct: args.progress_pct != null ? Number(args.progress_pct) : undefined,
})

export const actualizarProyectoTool: AgentTool = {
  name: 'actualizar_proyecto',
  description:
    'Cambia el estado o el avance de una obra. El project_id sale de consultar_proyectos.',
  parameters: {
    type: 'object',
    properties: {
      project_id: { type: 'string' },
      status: {
        type: 'string',
        enum: ['planning', 'in_progress', 'completed', 'paused', 'cancelled'],
      },
      progress_pct: { type: 'number', description: 'De 0 a 100.' },
    },
    required: ['project_id'],
  },
  kind: 'write',
  describe: args =>
    [
      `Actualizar la obra ${args.nombre}`,
      args.status ? `estado ${args.status}` : '',
      args.progress_pct != null ? `avance ${args.progress_pct}%` : '',
    ]
      .filter(Boolean)
      .join(', '),
  prepare: async (args, ctx) => {
    const patch = valores(args)
    const nada = patch.status === undefined && patch.progress_pct === undefined
    const parsed = projectUpdateSchema.pick({ status: true, progress_pct: true }).safeParse(patch)
    if (!args.project_id || nada || !parsed.success) {
      throw httpError('Indique la obra y un estado o un avance entre 0 y 100.', 422)
    }
    const { rows } = await ctx.pool.query(
      'SELECT id, name FROM projects WHERE id = $1 AND deleted_at IS NULL',
      [args.project_id]
    )
    if (!rows[0]) throw httpError('La obra no existe.', 404)
    return { project_id: args.project_id, nombre: scrubPii(String(rows[0].name)), ...patch }
  },
  execute: async (args, ctx): Promise<AgentToolResult> => {
    const row = await applyProjectUpdate(ctx.pool, String(args.project_id), valores(args))
    if (!row) throw httpError('La obra no existe.', 404)
    return { output: { actualizada: true }, summary: 'Actualizó la obra' }
  },
}
