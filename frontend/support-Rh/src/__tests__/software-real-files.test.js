/* Tests logiciels : le lecteur du navigateur (SheetJS) sur les vrais exports
   de DATA_POINTEUSE. Verifie que ce que l'ecran envoie au serveur respecte le
   contrat de l'import (en-tete, colonnes jour, mois, pointages multi-lignes).
   Ignores si les fichiers ne sont pas presents. */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { monthOfRows, readPunchFile, sniffPunchRows } from '../utils/punchFile'
import { schoolFromFileName } from '../utils/school'

const DATA = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../DATA_POINTEUSE')
// Export depose dans le dossier de chaque ecole (le nom change a chaque export).
function latestExport(folder) {
  const dir = resolve(DATA, folder)
  if (!existsSync(dir)) return resolve(dir, 'absent.xls')
  const files = readdirSync(dir).filter((name) => /\.xlsx?$/i.test(name)).map((name) => resolve(dir, name))
  files.sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs)
  return files[files.length - 1] || resolve(dir, 'absent.xls')
}
const FILES = { NCIL: latestExport('Pointeuse NCIL'), NCILII: latestExport('Pointeuse NCILII') }
const GRADES = resolve(DATA, 'Grade COLLABORATEUR/perm_vaccat.xlsx')
const hasData = [...Object.values(FILES), GRADES].every((path) => existsSync(path))
const SCHOOLS = [{ code: 'NCBS' }, { code: 'NCIIBS' }, { code: 'NCILII' }, { code: 'NCIL' }]

// Meme interface qu'un File du navigateur (jsdom n'implemente pas arrayBuffer) ;
// l'ArrayBuffer est cree dans le contexte du test, comme celui du navigateur.
function asFile(path) {
  const bytes = readFileSync(path)
  return {
    name: path.split('/').pop(),
    arrayBuffer: async () => {
      const buffer = new ArrayBuffer(bytes.length)
      new Uint8Array(buffer).set(bytes)
      return buffer
    },
  }
}

// En-tetes acceptes par le serveur (views.STAFF_CODE_HEADERS / STAFF_NAME_HEADERS).
const plain = (text) => text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

describe.skipIf(!hasData)('vrais exports de la pointeuse', () => {
  it.each(['NCIL', 'NCILII'])('%s : lu comme le serveur l’attend', async (school) => {
    const file = asFile(FILES[school])
    const rows = await readPunchFile(file)
    const info = sniffPunchRows(rows)
    const staff = rows.length - 1
    // École reconnue dans le nom quand il la porte (« (ncil2) ») ; sinon rien.
    expect(['', school]).toContain(schoolFromFileName(file.name, SCHOOLS))
    expect([plain(rows[0][0]), plain(rows[0][1])]).toEqual(['code du personnel', 'nom'])
    expect(info.staffCount).toBe(staff)
    expect(info.dayColumns).toHaveLength(31)
    expect(info.dayColumns[0]).toBe('10-01')
    expect(monthOfRows(rows, new Date(2026, 10, 1))).toBe('2026-10')
    // Chaque ligne : code, nom, puis des cellules texte « HH:MM » separees par des retours a la ligne.
    for (const row of rows.slice(1)) {
      expect(row[0]).toMatch(/^N[\w-]+$/)
      expect(row[1].length).toBeGreaterThan(2)
      for (const cell of row.slice(2).filter(Boolean)) expect(cell).toMatch(/^\d{2}:\d{2}(\n\d{2}:\d{2})*$/)
    }
  })

  it('fichier des grades : 20 enseignants, statut Perm ou Vac en 4e colonne', async () => {
    const rows = (await readPunchFile(asFile(GRADES))).filter((row) => row.some(Boolean))
    expect(rows).toHaveLength(20)
    expect(new Set(rows.map((row) => row[3]))).toEqual(new Set(['Perm', 'Vac']))
    expect(rows.filter((row) => row[3] === 'Vac').map((row) => row[0])).toEqual(['Ajang Ngide Michael', 'Tsogo Enama Catherine'])
  })
})
