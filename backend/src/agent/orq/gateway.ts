import { env } from '../../config/env'
import {
  fromOpenAiResponse,
  toOpenAiMessages,
  FunctionDeclaration,
  GeminiContent,
  GeminiPart,
  LlmToolTurn,
  OmniRouteResponse,
} from '../../services/llm'
import { scrubPii } from '../../services/chatbotOps'

// Pasarela de la orquestación: cada rol usa su modelo a través de OmniRoute.
// A diferencia de callLlmWithTools, aquí no hay degradación silenciosa: si la
// pasarela falla se lanza GatewayDownError y quien llama decide pasar a modo básico.

export type Role = 'planner' | 'executor' | 'reviewer' | 'qa'

/** Cloudflare corta una respuesta sin datos a los 100 s. */
export const CALL_TIMEOUT_MS = 90_000

export class GatewayDownError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GatewayDownError'
  }
}

export const modelFor = (role: Role): string =>
  ({
    planner: env.ORQ_MODEL_PLANNER,
    executor: env.ORQ_MODEL_EXECUTOR,
    reviewer: env.ORQ_MODEL_REVIEWER,
    qa: env.ORQ_MODEL_QA,
  })[role]

// A-21: solo se limpian los textos. Limpiar el JSON ya serializado podría
// confundir un monto con un teléfono.
function scrubDeep(value: unknown): unknown {
  if (typeof value === 'string') return scrubPii(value)
  if (Array.isArray(value)) return value.map(scrubDeep)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubDeep(v)])
    )
  }
  return value
}

const scrubPart = (p: GeminiPart): GeminiPart => ({
  ...(p.text ? { text: scrubPii(p.text) } : {}),
  ...(p.functionCall
    ? {
        functionCall: {
          ...p.functionCall,
          args: scrubDeep(p.functionCall.args ?? {}) as Record<string, unknown>,
        },
      }
    : {}),
  ...(p.functionResponse
    ? {
        functionResponse: {
          ...p.functionResponse,
          response: scrubDeep(p.functionResponse.response) as Record<string, unknown>,
        },
      }
    : {}),
})

export async function callRole(
  role: Role,
  input: {
    system: string
    contents: GeminiContent[]
    tools?: FunctionDeclaration[]
    json?: boolean
    timeoutMs?: number
  }
): Promise<LlmToolTurn & { model: string }> {
  if (!env.ORQ_GATEWAY_URL) throw new GatewayDownError('ORQ_GATEWAY_URL no configurada')
  const model = modelFor(role)
  const contents = input.contents.map(c => ({ role: c.role, parts: c.parts.map(scrubPart) }))
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), input.timeoutMs ?? CALL_TIMEOUT_MS)
  try {
    const res = await fetch(`${env.ORQ_GATEWAY_URL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(env.ORQ_GATEWAY_KEY ? { Authorization: `Bearer ${env.ORQ_GATEWAY_KEY}` } : {}),
      },
      body: JSON.stringify({
        model,
        messages: toOpenAiMessages(scrubPii(input.system), contents),
        ...(input.tools?.length
          ? { tools: input.tools.map(fd => ({ type: 'function', function: fd })) }
          : {}),
        ...(input.json ? { response_format: { type: 'json_object' } } : {}),
        // El planificador y el control de calidad razonan más (Task 0 verifica el formato).
        ...(role === 'planner' || role === 'qa' ? { reasoning_effort: 'high' } : {}),
      }),
      signal: controller.signal,
    })
    if (!res.ok) throw new GatewayDownError(`La pasarela respondió ${res.status}`)
    const turn = fromOpenAiResponse((await res.json()) as OmniRouteResponse)
    if (!turn) throw new GatewayDownError('La pasarela respondió sin contenido')
    return { ...turn, model }
  } catch (error) {
    if (error instanceof GatewayDownError) throw error
    throw new GatewayDownError(error instanceof Error ? error.message : String(error))
  } finally {
    clearTimeout(timer)
  }
}
