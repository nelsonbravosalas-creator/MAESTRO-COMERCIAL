import { describe, it, expect, vi, afterEach } from 'vitest'

vi.mock('../../../config/env', () => ({
  env: {
    ORQ_GATEWAY_URL: 'https://gw.example.com/v1',
    ORQ_GATEWAY_KEY: 'clave-de-prueba',
    ORQ_MODEL_PLANNER: 'anthropic/planner',
    ORQ_MODEL_EXECUTOR: 'anthropic/executor',
    ORQ_MODEL_REVIEWER: 'gemini/reviewer',
    ORQ_MODEL_QA: 'anthropic/qa',
  },
}))

import { callRole, GatewayDownError } from '../gateway'

const ok = (message: unknown) =>
  vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      choices: [{ message }],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    }),
  })

describe('callRole', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('usa el modelo del rol y la clave de la pasarela', async () => {
    const fetchMock = ok({ content: 'hola' })
    vi.stubGlobal('fetch', fetchMock)

    const turn = await callRole('planner', {
      system: 's',
      contents: [{ role: 'user', parts: [{ text: 'hola' }] }],
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://gw.example.com/v1/chat/completions')
    expect(init.headers.Authorization).toBe('Bearer clave-de-prueba')
    expect(JSON.parse(init.body).model).toBe('anthropic/planner')
    expect(turn.model).toBe('anthropic/planner')
    expect(turn.text).toBe('hola')
    expect(turn.usage).toEqual({ tokensIn: 10, tokensOut: 5 })
  })

  it('aplica scrubPii a textos, argumentos y resultados sin tocar los números', async () => {
    const fetchMock = ok({ content: 'ok' })
    vi.stubGlobal('fetch', fetchMock)

    await callRole('executor', {
      system: 'RUT 76.123.456-7',
      contents: [
        { role: 'user', parts: [{ text: 'escribe a juan@empresa.cl' }] },
        { role: 'model', parts: [{ functionCall: { name: 'x', args: { rut: '76.123.456-7' } } }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: { name: 'x', response: { rut: '76.123.456-7', total: 912345678 } },
            },
          ],
        },
      ],
    })

    const body = fetchMock.mock.calls[0][1].body as string
    expect(body).not.toContain('76.123.456-7')
    expect(body).not.toContain('juan@empresa.cl')
    expect(body).toContain('912345678')
  })

  it('devuelve las llamadas a herramientas', async () => {
    vi.stubGlobal(
      'fetch',
      ok({
        content: null,
        tool_calls: [{ id: 't1', function: { name: 'buscar', arguments: '{"q":"filtro"}' } }],
      })
    )

    const turn = await callRole('executor', { system: 's', contents: [] })

    expect(turn.functionCalls).toEqual([{ name: 'buscar', args: { q: 'filtro' }, id: 't1' }])
  })

  it.each([
    ['red caída', () => Promise.reject(new Error('ECONNREFUSED'))],
    ['error 502', () => Promise.resolve({ ok: false, status: 502, text: async () => '' })],
    ['error 429', () => Promise.resolve({ ok: false, status: 429, text: async () => '' })],
    ['timeout', () => Promise.reject(Object.assign(new Error('abort'), { name: 'AbortError' }))],
    ['respuesta vacía', () => Promise.resolve({ ok: true, json: async () => ({ choices: [] }) })],
  ])('lanza GatewayDownError ante %s sin ir a Gemini directo', async (_n, impl) => {
    const fetchMock = vi.fn().mockImplementation(impl)
    vi.stubGlobal('fetch', fetchMock)

    await expect(callRole('qa', { system: 's', contents: [] })).rejects.toBeInstanceOf(
      GatewayDownError
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
