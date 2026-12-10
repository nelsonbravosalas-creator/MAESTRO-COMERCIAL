const fs = require('fs')
const p = 'src/stores/maestro-store.ts'
let s = fs.readFileSync(p, 'utf8')
const a = 'if (serverQ.version !== localQ.version) conflicto = true\r?\n(\\s*)return localQ'
const re = new RegExp(a)
if (!re.test(s)) throw new Error('x')
s = s.replace(re, (_m, ind) => `if (serverQ.version !== localQ.version) conflicto = true\n${ind}return { ...toPersistedQuotation(localQ), mtc_active_system: 0 }`)
fs.writeFileSync(p, s)
