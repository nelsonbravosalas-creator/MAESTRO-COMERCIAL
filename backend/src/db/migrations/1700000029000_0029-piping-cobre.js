// Nueva librería de costeo "Piping de Cobre" (category_id='cu'), igual a
// "Materiales Mecánico": vive en `catalog_items` con su propio category_id.
//
// - Agrega 'cu' al enum cost_category_id.
// - Agrega catalog_items.reference_url: link al artículo en la tienda
//   (Sodimac u otra chilena) para buscarlo rápido desde el catálogo y la cotización.
// - Carga la lista inicial (src/db/data/piping-cobre.json): cañería tipo L y K
//   1/4" a 1", rollos 1/4" a 7/8", fittings de bronce y válvulas de bola 1/2" a 2".
//   Precios en CLP, Santiago, tomados como netos (dic-2026). Las medidas sin
//   precio publicado se estimaron interpolando entre medidas vecinas.
//   ON CONFLICT DO NOTHING: no pisa ítems que el usuario ya haya creado o editado.
//
// ALTER TYPE ... ADD VALUE no puede usarse en la misma transacción que lo crea
// (mismo motivo que 0009, 0020, 0028): sin transacción y en sentencias separadas.
const items = require('../data/piping-cobre.json')

exports.shorthands = undefined

exports.up = pgm => {
  pgm.noTransaction()
  pgm.sql(`ALTER TYPE cost_category_id ADD VALUE IF NOT EXISTS 'cu'`)
  pgm.sql('ALTER TABLE catalog_items ADD COLUMN IF NOT EXISTS reference_url TEXT')
  const lit = s => `'${String(s).replace(/'/g, "''")}'`
  const values = items
    .map(
      i =>
        `('cu', ${lit(i.description)}, ${lit(i.unit_name)}, ${Number(i.unit_price)}, ${Number(i.sort_order)}, ${lit(i.reference_url)})`
    )
    .join(',\n')
  pgm.sql(`
    INSERT INTO catalog_items (category_id, description, unit_name, unit_price, sort_order, reference_url)
    VALUES ${values}
    ON CONFLICT (category_id, lower(description)) DO NOTHING
  `)
}

// PostgreSQL no permite quitar valores de un enum: el down solo quita los
// ítems sembrados (sin uso en cotizaciones se borran; con uso quedan inactivos)
// y la columna.
exports.down = pgm => {
  pgm.sql(`UPDATE catalog_items SET is_active = false WHERE category_id = 'cu'`)
  pgm.sql('ALTER TABLE catalog_items DROP COLUMN IF EXISTS reference_url')
}
