import { describe, it, expect } from 'vitest'
import { scrubDeep, scrubPii } from '../chatbotOps'

describe('scrubPii con montos', () => {
  it('no confunde montos grandes con teléfonos', () => {
    for (const monto of ['912345678.00', '1912345678.00', '45900000000']) {
      expect(scrubPii(monto)).toBe(monto)
    }
  })

  it('sigue ocultando teléfonos', () => {
    expect(scrubPii('Llámame al +56 9 1234 5678.')).toBe('Llámame al [TELEFONO].')
    expect(scrubPii('cel 912345678, gracias')).toBe('cel [TELEFONO], gracias')
  })

  it('un JSON serializado conserva sus números', () => {
    const texto = JSON.stringify({ total: 912345678, nota: 'ana@x.cl' })
    expect(JSON.parse(scrubDeep(texto) as string)).toEqual({ total: 912345678, nota: '[EMAIL]' })
  })
})
