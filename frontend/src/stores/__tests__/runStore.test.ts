import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { RunView } from '../../api/api'

const { getRunMock } = vi.hoisted(() => ({ getRunMock: vi.fn() }))
vi.mock('../../api/api', () => ({ api: { getRun: getRunMock } }))

import { useRunStore, watchRun, setRunFinishedHandler, RUN_KEY } from '../runStore'

const run = (status: RunView['status']): RunView => ({
  id: 'r1',
  status,
  pasos: [],
  cost_usd: 0,
  updated_at: '2026-12-09T00:00:00Z',
})

describe('runStore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    getRunMock.mockReset()
    localStorage.clear()
    useRunStore.setState({ run: null })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('consulta cada 2 s hasta que la tarea termina y avisa una vez', async () => {
    const finished = vi.fn()
    setRunFinishedHandler(finished)
    getRunMock
      .mockResolvedValueOnce({ run: run('running') })
      .mockResolvedValue({ run: run('done') })

    watchRun('r1')
    expect(localStorage.getItem(RUN_KEY)).toBe('r1')
    await vi.advanceTimersByTimeAsync(10_000)

    expect(getRunMock).toHaveBeenCalledTimes(2)
    expect(finished).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(RUN_KEY)).toBeNull()
  })
})
