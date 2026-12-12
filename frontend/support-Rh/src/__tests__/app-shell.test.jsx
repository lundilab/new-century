import { recentMonths } from '../utils/months'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../App.jsx'
import { currentMonth } from '../utils/school'

// Mois global par défaut : le mois en cours (Africa/Dakar).
const MONTH = currentMonth()

/* Test d'integration de l'application : serveur simule, vrai composant App. */
const DRH = {
  id: 2, username: 'awa', name: 'Awa Diop', role: 'DRH', canCreateFounder: false,
  permissions: {
    views: ['overview', 'collaborators', 'attendance', 'timetable', 'irregularities', 'punctuality', 'salary', 'bonuses', 'reports'],
    actions: ['view_staff', 'manage_staff', 'view_attendance', 'import_attendance', 'export_reports', 'manage_salary', 'manage_bonuses', 'manage_timetable'],
  },
}
const SCHOOLS = [
  { code: 'NCBS', name: 'NCBS', language: '', level: '', staffCount: 0 },
  { code: 'NCIIBS', name: 'NCIIBS', language: '', level: '', staffCount: 0 },
  { code: 'NCILII', name: 'NCILII', language: '', level: '', staffCount: 0 },
  { code: 'NCIL', name: 'NCIL — Secondaire anglophone', language: '', level: '', staffCount: 0 },
]

const FOUNDER = {
  id: 1, username: 'root', name: 'Fondateur', role: 'Fondateur', canCreateFounder: true, schools: null,
  permissions: { views: [...DRH.permissions.views, 'access', 'accounts'], actions: [...DRH.permissions.actions, 'manage_accounts'] },
}

const ACCOUNT = { id: 5, username: 'prof', name: 'Prof Ngah', role: 'Proviseur', active: true, canDelete: true, protected: false, schools: [], mustChangePassword: false }

let fetchMock
let resetStatus
let loggedIn
let currentUser
let denyDepartments
beforeEach(() => {
  try { window.localStorage.clear() } catch { /* ignore */ }
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  loggedIn = false
  currentUser = DRH
  denyDepartments = false
  importsList = []
  weekMonths = []
  resetStatus = { status: 'pending', username: 'awa', createdAt: '2026-10-23T08:00:00Z', code: '' }
  fetchMock = vi.fn(async (url, init) => {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
    if (url === '/api/auth/csrf/') return json({ csrfToken: 'tok' })
    if (url === '/api/auth/me/') return loggedIn ? json({ user: currentUser }) : json({ error: 'Authentification requise.' }, 401)
    if (url === '/api/auth/login/') {
      const { password, school } = JSON.parse(init.body)
      if (password === 'Meme-Mot-2026!' && !school) return json({ error: 'Plusieurs comptes « proviseur » existent : choisissez votre école.', needSchool: true, schools: ['NCIL', 'NCILII'] }, 409)
      if (password !== 'Bon-Mot-2026!' && password !== 'Meme-Mot-2026!') return json({ error: 'Identifiant ou mot de passe incorrect.' }, 401)
      loggedIn = true
      return json({ user: currentUser })
    }
    if (url === '/api/auth/logout/') { loggedIn = false; return json({ ok: true }) }
    if (url === '/api/auth/password-reset/requests/') return json({ requests: [{ id: 1, username: 'prof', accountFound: true, name: 'Prof Ngah', role: 'Proviseur', active: true, message: '', status: 'pending', createdAt: new Date().toISOString() }], pending: 1 })
    if (url === '/api/auth/password-reset/' && init?.method === 'POST') return json({ token: 'jeton', status: 'pending' }, 201)
    if (url.startsWith('/api/auth/password-reset/status/')) return json(resetStatus)
    if (url === '/api/auth/password/') { currentUser = { ...currentUser, mustChangePassword: false }; return json({ user: currentUser }) }
    if (url.startsWith('/api/auth/users/?id=') && init?.method === 'PATCH') return json({ user: { ...ACCOUNT, mustChangePassword: true } })
    if (url.startsWith('/api/auth/users/')) {
      if (init?.method === 'POST') return json({ user: { id: 9, ...JSON.parse(init.body), name: 'Nouveau', active: true, canDelete: true } }, 201)
      return json({ users: [ACCOUNT], roles: { DRH: DRH.permissions, Proviseur: DRH.permissions } })
    }
    if (url.startsWith('/api/rh/departments/')) {
      if (denyDepartments) return json({ error: 'Accès refusé.' }, 403)
      return json({ departments: SCHOOLS.filter((item) => !currentUser.schools || currentUser.schools.includes(item.code)) })
    }
    if (url.startsWith('/api/rh/weekly-imports/')) return json({ imports: importsList, total: importsList.length })
    if (url.startsWith('/api/rh/attendance/weeks/') || url.startsWith('/api/rh/irregularities/weeks/')) return json({ school: { code: 'X' }, months: weekMonths, import: null, weeks: [] })
    if (url.startsWith('/api/rh/teachers/')) return json({ school: { code: 'X' }, import: null, months: [], teachers: [], timetableAvailable: false, graceMinutes: 10 })
    if (url.startsWith('/api/rh/punctuality-policy/')) return json({ standardStart: '08:00', graceMinutes: 10 })
    if (url.startsWith('/api/rh/punctuality/')) return json({ ranking: [], months: [] })
    if (url.startsWith('/api/rh/salary/')) return json({ rows: [], total: 0, configured: 0, salaryTotal: '0', bonusTotal: '0', bonusesIncluded: false })
    if (url.startsWith('/api/rh/bonuses/')) return json({ bonuses: [] })
    if (url.startsWith('/api/rh/staff/')) return json({ staff: [] })
    if (url.startsWith('/api/rh/reports/observations/')) return json({ months: [], month: null, import: null, rows: [], counts: { rows: 0, people: 0, byType: {} } })
    if (url.startsWith('/api/rh/timetable/')) return json({ days: [], directory: '', columns: [], slots: [] })
    return json({}, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(cleanup)

async function login(password = 'Bon-Mot-2026!') {
  const { container } = render(<App />)
  const username = await waitFor(() => {
    const input = container.querySelector('input[name="username"]')
    if (!input) throw new Error('formulaire absent')
    return input
  })
  fireEvent.change(username, { target: { value: 'awa' } })
  fireEvent.change(container.querySelector('input[name="password"]'), { target: { value: password } })
  fireEvent.submit(username.closest('form'))
  return container
}

const nav = (label) => fireEvent.click(screen.getAllByRole('button', { name: label }).find((button) => button.classList.contains('nav-link')))
let importsList = []
let weekMonths = []
const calls = () => fetchMock.mock.calls.map(([url]) => url)

describe('Application (intégration)', () => {
  it('affiche la marque TABULAR sur l’écran de connexion', async () => {
    render(<App />)
    expect(await screen.findByRole('textbox', { name: 'Nom d’utilisateur' })).toBeTruthy()
    expect(screen.getByText('TABULAR')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Connexion' })).toBeTruthy()
  })

  it('démarre même si le stockage local est bloqué (navigation privée stricte)', async () => {
    const blocked = () => { throw new DOMException('Accès refusé', 'SecurityError') }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked)
    await login()
    expect(await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })).toBeTruthy()
  })

  it('refuse un mauvais mot de passe puis connecte la DRH', async () => {
    await login('faux')
    expect(await screen.findByText('Identifiant ou mot de passe incorrect.')).toBeTruthy()
    cleanup()
    await login()
    expect(await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })).toBeTruthy()
  })

  it('identifiant partagé, même mot de passe dans deux écoles : l’école est demandée', async () => {
    const container = await login('Meme-Mot-2026!')
    expect(await screen.findByText('Plusieurs comptes « proviseur » existent : choisissez votre école.')).toBeTruthy()
    const school = screen.getByLabelText('Votre école')
    expect([...school.options].map((option) => option.value)).toEqual(['', 'NCIL', 'NCILII'])
    fireEvent.change(school, { target: { value: 'NCILII' } })
    fireEvent.submit(container.querySelector('form'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })).toBeTruthy()
    const body = JSON.parse(fetchMock.mock.calls.filter(([url]) => url === '/api/auth/login/').at(-1)[1].body)
    expect(body.school).toBe('NCILII')
  })

  it('affiche les erreurs API au lieu de les ignorer pendant le chargement', async () => {
    denyDepartments = true
    await login()
    expect((await screen.findByRole('alert')).textContent).toContain('Accès refusé.')
  })

  it('menu filtré selon le rôle : pas d’Accès & rôles ni de Comptes pour la DRH', async () => {
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    const menu = screen.getByRole('navigation', { name: 'Navigation principale' })
    const labels = within(menu).getAllByRole('button').map((button) => button.textContent.trim())
    expect(labels).toContain('Pointeuses')
    expect(labels).not.toContain('Accès & rôles')
    expect(labels).not.toContain('Comptes')
  })

  it('recharge les compteurs d’irrégularités en revenant dans la vue d’ensemble', async () => {
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    await waitFor(() => expect(calls().filter((url) => url === '/api/rh/weekly-imports/?includePending=1')).toHaveLength(1))

    nav('Irrégularités')
    await screen.findByRole('heading', { level: 1, name: 'Irrégularités' })
    nav('Vue d’ensemble')
    await waitFor(() => expect(calls().filter((url) => url === '/api/rh/weekly-imports/?includePending=1')).toHaveLength(2))
  })

  it('sans école choisie, un module demande d’abord l’école ; le choix vaut pour tous les modules', async () => {
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    nav('Pointeuses')
    expect(await screen.findByText('Choisissez d’abord une école')).toBeTruthy()
    expect(calls().some((url) => url.startsWith('/api/rh/attendance/weeks/'))).toBe(false)
    fireEvent.click(screen.getByRole('radio', { name: 'NCILII' }))
    await waitFor(() => expect(calls()).toContain(`/api/rh/attendance/weeks/?school=NCILII&month=${MONTH}`))
    expect(window.localStorage.getItem('ncil-school')).toBe('NCILII')
    // Meme ecole dans un autre module, sans la redemander.
    nav('Irrégularités')
    await waitFor(() => expect(calls()).toContain(`/api/rh/irregularities/weeks/?school=NCILII&month=${MONTH}`))
    // Le selecteur de l'en-tete change l'ecole partout.
    fireEvent.change(screen.getByRole('combobox', { name: 'École' }), { target: { value: 'NCBS' } })
    await waitFor(() => expect(calls()).toContain(`/api/rh/irregularities/weeks/?school=NCBS&month=${MONTH}`))
    nav('Ponctualité')
    await waitFor(() => expect(calls().some((url) => url.startsWith('/api/rh/punctuality/?department=NCBS'))).toBe(true))
    nav('Salaire')
    await waitFor(() => expect(calls().some((url) => url.startsWith('/api/rh/salary/?department=NCBS'))).toBe(true))
    nav('Primes')
    await waitFor(() => expect(calls().some((url) => url.includes('department=NCBS') && url.startsWith('/api/rh/bonuses/'))).toBe(true))
    nav('Rapports')
    await waitFor(() => expect(calls().some((url) => url.startsWith('/api/rh/reports/observations/?school=NCBS'))).toBe(true))
  })

  it('mois global : choisi dans l’en-tête pour tous les modules ; un changement dans un module reste local', async () => {
    window.localStorage.setItem('ncil-school', 'NCIL')
    importsList = [{ id: 1, department: 'NCIL', month: '2026-10', personnelType: 'collaborator', version: 1, evaluatedUntil: '2026-10-31', rate: 90, irregularStaff: [] }]
    weekMonths = ['2026-10', '2026-09']
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    // Sélecteur de l'en-tête, à gauche du rôle : mois en cours + mois ayant un relevé.
    const headerMonth = await screen.findByRole('combobox', { name: 'Mois global' })
    expect(headerMonth.value).toBe(MONTH) // mois en cours par défaut
    // 12 derniers mois (toujours choisissables) + mois ayant un relevé.
    const offered = [...headerMonth.options].map((option) => option.value)
    expect(offered).toEqual([...new Set([...recentMonths(MONTH, 12), '2026-10'])].sort().reverse())
    expect(offered).toContain('2026-10')
    expect(headerMonth.closest('.top-actions').firstElementChild).toBe(headerMonth.closest('label'))
    expect(screen.queryByLabelText('Mois à analyser')).toBeNull()
    fireEvent.change(headerMonth, { target: { value: '2026-10' } })

    nav('Pointeuses')
    await waitFor(() => expect(calls()).toContain('/api/rh/attendance/weeks/?school=NCIL&month=2026-10'))
    // Changement local dans Pointeuses : septembre.
    fireEvent.change(await screen.findByRole('combobox', { name: 'Mois' }), { target: { value: '2026-09' } })
    await waitFor(() => expect(calls()).toContain('/api/rh/attendance/weeks/?school=NCIL&month=2026-09'))

    // Les autres modules gardent le mois global (octobre).
    nav('Irrégularités')
    await waitFor(() => expect(calls()).toContain('/api/rh/irregularities/weeks/?school=NCIL&month=2026-10'))
    expect(calls()).not.toContain('/api/rh/irregularities/weeks/?school=NCIL&month=2026-09')
    nav('Collaborateurs')
    await waitFor(() => expect(calls()).toContain('/api/rh/teachers/?school=NCIL&personnelType=collaborator&month=2026-10'))
    nav('Rapports')
    await waitFor(() => expect(calls().some((url) => url.startsWith('/api/rh/reports/observations/?school=NCIL') && url.includes('month=2026-10'))).toBe(true))
    nav('Salaire')
    await waitFor(() => expect(calls().some((url) => url.startsWith('/api/rh/salary/?department=NCIL&month=2026-10'))).toBe(true))
    expect(screen.getByLabelText('Mois de paie').value).toBe('2026-10')
    fireEvent.change(screen.getByRole('combobox', { name: 'Mois global' }), { target: { value: MONTH } })
    await waitFor(() => expect(calls().some((url) => url.startsWith(`/api/rh/salary/?department=NCIL&month=${MONTH}`))).toBe(true))
    expect(screen.getByLabelText('Mois de paie').value).toBe(MONTH)
    fireEvent.change(screen.getByRole('combobox', { name: 'Mois global' }), { target: { value: '2026-10' } })
    await waitFor(() => expect(calls().some((url) => url.startsWith('/api/rh/salary/?department=NCIL&month=2026-10'))).toBe(true))

    // De retour dans Pointeuses : le mois global, le choix local n'est plus appliqué.
    const before = calls().length
    nav('Pointeuses')
    await waitFor(() => expect(calls().slice(before)).toContain('/api/rh/attendance/weeks/?school=NCIL&month=2026-10'))
    // Et l'en-tête a gardé octobre, Vue d'ensemble comprise.
    nav('Vue d’ensemble')
    expect(screen.getByRole('combobox', { name: 'Mois global' }).value).toBe('2026-10')
    expect(await screen.findByText(/^Relevés · Collaborateur · 2026-10/)).toBeTruthy()
  })

  it('catégorie globale dans l’en-tête ; la catégorie du module Collaborateurs reste locale', async () => {
    window.localStorage.setItem('ncil-school', 'NCIL')
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    nav('Collaborateurs')
    await waitFor(() => expect(calls()).toContain(`/api/rh/teachers/?school=NCIL&personnelType=collaborator&month=${MONTH}`))

    const headerCategory = screen.getByRole('combobox', { name: 'Catégorie globale' })
    expect(headerCategory.value).toBe('collaborator')
    fireEvent.change(headerCategory, { target: { value: 'administration' } })
    await waitFor(() => expect(calls()).toContain(`/api/rh/teachers/?school=NCIL&personnelType=administration&month=${MONTH}`))

    fireEvent.click(screen.getByRole('radio', { name: 'Personnel chauffeur' }))
    await waitFor(() => expect(calls()).toContain(`/api/rh/teachers/?school=NCIL&personnelType=driver&month=${MONTH}`))
    expect(headerCategory.value).toBe('administration')

    fireEvent.change(headerCategory, { target: { value: 'cleaning' } })
    await waitFor(() => expect(calls()).toContain(`/api/rh/teachers/?school=NCIL&personnelType=cleaning&month=${MONTH}`))
    expect(screen.getByRole('radio', { name: /Service d’entretien/ }).getAttribute('aria-checked')).toBe('true')
    expect(headerCategory.value).toBe('cleaning')
  })

  it('la catégorie globale et locale actualise le classement Ponctualité', async () => {
    window.localStorage.setItem('ncil-school', 'NCIL')
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    nav('Ponctualité')

    const hasPunctualityCategory = (category) => calls().some((url) => {
      if (!url.startsWith('/api/rh/punctuality/')) return false
      const params = new URL(url, 'http://test').searchParams
      return params.get('department') === 'NCIL' && params.get('personnelType') === category
    })
    await waitFor(() => expect(hasPunctualityCategory('collaborator')).toBe(true))

    const globalCategory = screen.getByRole('combobox', { name: 'Catégorie globale' })
    fireEvent.change(globalCategory, { target: { value: 'administration' } })
    await waitFor(() => expect(hasPunctualityCategory('administration')).toBe(true))
    expect(screen.getByRole('combobox', { name: 'Catégorie' }).value).toBe('administration')

    fireEvent.change(screen.getByRole('combobox', { name: 'Catégorie' }), { target: { value: 'driver' } })
    await waitFor(() => expect(hasPunctualityCategory('driver')).toBe(true))
    expect(globalCategory.value).toBe('driver')
  })

  it('la catégorie globale actualise les modules de pointage, emploi du temps et suivi', async () => {
    window.localStorage.setItem('ncil-school', 'NCIL')
    currentUser = { ...DRH, permissions: { ...DRH.permissions, views: [...DRH.permissions.views, 'followup'] } }
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })

    const hasCategory = (path, category) => calls().some((url) => {
      if (!url.startsWith(path)) return false
      return new URL(url, 'http://test').searchParams.get('personnelType') === category
    })
    const setGlobalCategory = (category) => fireEvent.change(
      screen.getByRole('combobox', { name: 'Catégorie globale' }),
      { target: { value: category } },
    )

    nav('Pointeuses')
    setGlobalCategory('administration')
    await waitFor(() => expect(hasCategory('/api/rh/attendance/weeks/', 'administration')).toBe(true))

    nav('Emploi du temps')
    setGlobalCategory('driver')
    await waitFor(() => expect(hasCategory('/api/rh/timetable/', 'driver')).toBe(true))

    nav('Rapports')
    setGlobalCategory('cleaning')
    await waitFor(() => expect(hasCategory('/api/rh/reports/observations/', 'cleaning')).toBe(true))

    nav('Suivi')
    setGlobalCategory('administration')
    await waitFor(() => expect(hasCategory('/api/rh/followup/', 'administration')).toBe(true))

    nav('Irrégularités')
    setGlobalCategory('driver')
    await waitFor(() => expect(hasCategory('/api/rh/irregularities/weeks/', 'driver')).toBe(true))
  })

  it('compte limité à une école : l’école mémorisée hors attribution est ignorée', async () => {
    window.localStorage.setItem('ncil-school', 'NCIL')
    currentUser = { ...DRH, schools: ['NCILII'] }
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    nav('Pointeuses')
    expect(await screen.findByText('Choisissez d’abord une école')).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'NCIL' })).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'NCILII' }))
    await waitFor(() => expect(calls()).toContain(`/api/rh/attendance/weeks/?school=NCILII&month=${MONTH}`))
    expect(calls().some((url) => url.includes('school=NCIL&') || url.endsWith('school=NCIL'))).toBe(false)
  })

  it('Comptes : le Fondateur attribue des écoles à un nouveau compte', async () => {
    currentUser = FOUNDER
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    nav('Comptes')
    fireEvent.click(await screen.findByRole('button', { name: /Créer un compte/ }))
    const dialog = await screen.findByRole('dialog')
    const form = dialog.querySelector('form')
    fireEvent.change(form.elements.username, { target: { value: 'proviseur2' } })
    fireEvent.change(form.elements.password, { target: { value: 'Kola-Bambou-4821!' } })
    fireEvent.change(form.elements.role, { target: { value: 'Proviseur' } })
    fireEvent.submit(form)
    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/auth/users/' && init?.method === 'POST')).toBe(false)
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'NCILII' }))
    expect(form.elements.password.getAttribute('minlength')).toBe('10')
    fireEvent.submit(form)
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) => url === '/api/auth/users/' && init?.method === 'POST')).toBe(true))
    const [, init] = fetchMock.mock.calls.find(([url, request]) => url === '/api/auth/users/' && request?.method === 'POST')
    expect(JSON.parse(init.body)).toMatchObject({ username: 'proviseur2', role: 'Proviseur', schools: ['NCILII'] })
    // Confirmation visible et liste mise a jour immediatement.
    expect(await screen.findByText('Compte @proviseur2 créé (Proviseur).')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('Compte @proviseur2 créé')
    expect(await screen.findByText('@proviseur2')).toBeTruthy()
  })

  it('mot de passe provisoire : écran obligatoire avant d’accéder à l’application', async () => {
    currentUser = { ...DRH, mustChangePassword: true }
    await login()
    expect(await screen.findByRole('heading', { name: 'Bienvenue, Awa Diop' })).toBeTruthy()
    expect(document.querySelector('.main-nav')).toBeNull()
    fireEvent.change(screen.getByLabelText('Mot de passe actuel'), { target: { value: 'Bon-Mot-2026!' } })
    fireEvent.change(screen.getByLabelText('Nouveau mot de passe'), { target: { value: 'Kola-Bambou-Perso-77' } })
    fireEvent.change(screen.getByLabelText('Confirmer le nouveau mot de passe'), { target: { value: 'Kola-Bambou-Perso-77' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer et continuer' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Changer mon mot de passe' })).toBeTruthy()
  })

  it('Comptes : réinitialiser un mot de passe affiche un provisoire une seule fois', async () => {
    currentUser = FOUNDER
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    nav('Comptes')
    fireEvent.click(await screen.findByRole('button', { name: 'Réinitialiser le mot de passe de prof' }))
    const confirmation = await screen.findByRole('alertdialog', { name: 'Réinitialiser le mot de passe ?' })
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Réinitialiser le mot de passe' }))
    const dialog = await screen.findByRole('dialog', { name: 'Mot de passe provisoire' })
    const password = dialog.querySelector('.pw-temp code').textContent
    expect(password).toMatch(/^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/)
    const patch = fetchMock.mock.calls.find(([url, init]) => url === '/api/auth/users/?id=5' && init?.method === 'PATCH')
    expect(JSON.parse(patch[1].body)).toEqual({ password })
    fireEvent.click(screen.getByRole('button', { name: 'C’est noté' }))
    expect(screen.queryByText(password)).toBeNull()
    expect(document.querySelector('.account-temp-password').textContent).toBe('Mot de passe provisoire')
  })

  it('menu coulissant : ouverture, fermeture par Échap et au choix d’un module', async () => {
    await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    const burger = screen.getByRole('button', { name: 'Ouvrir le menu' })
    fireEvent.click(burger)
    expect(burger.getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById('app-sidebar').classList.contains('sidebar-open')).toBe(true)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(burger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(burger)
    nav('Emploi du temps')
    expect(burger.getAttribute('aria-expanded')).toBe('false')
  })

  it('déconnexion : retour à l’écran de connexion', async () => {
    const container = await login()
    await screen.findByRole('heading', { level: 1, name: 'Vue d’ensemble' })
    fireEvent.click(screen.getByRole('button', { name: /Se déconnecter|Déconnexion/ }))
    await waitFor(() => expect(container.querySelector('input[name="username"]')).toBeTruthy())
  })
})


describe('Mot de passe oublié (application)', () => {
  it('lien sur l’écran de connexion, identifiant repris, retour à la connexion', async () => {
    const { container } = render(<App />)
    const username = await waitFor(() => {
      const input = container.querySelector('input[name="username"]')
      if (!input) throw new Error('formulaire absent')
      return input
    })
    fireEvent.change(username, { target: { value: 'awa' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mot de passe oublié ?' }))
    expect(screen.getByLabelText('Identifiant').value).toBe('awa')
    fireEvent.click(screen.getByRole('button', { name: 'Envoyer la demande au Fondateur' }))
    expect(await screen.findByText('Demande en attente')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retour à la connexion' }))
    // Le suivi reste accessible depuis l'écran de connexion.
    expect(screen.getByRole('button', { name: 'Consulter ma demande au Fondateur' })).toBeTruthy()
  })

  it('le Fondateur voit la pastille du menu Comptes et les demandes', async () => {
    currentUser = FOUNDER
    await login()
    const accounts = await screen.findByRole('button', { name: 'Comptes' })
    await waitFor(() => expect(accounts.querySelector('.nav-badge')?.textContent).toBe('1'))
    fireEvent.click(accounts)
    expect(await screen.findByText('Demandes « mot de passe oublié »')).toBeTruthy()
    expect(screen.getAllByText('Prof Ngah').length).toBeGreaterThan(0)
  })
})


describe('Code provisoire affiché puis repris à la connexion', () => {
  it('« Me connecter avec ce code » préremplit identifiant et code', async () => {
    window.localStorage.setItem('ncil-reset-token', 'jeton')
    resetStatus = { status: 'approved', username: 'awa', createdAt: '2026-10-23T08:00:00Z', code: '4821', codeExpiresAt: '2026-10-25T08:00:00Z' }
    const { container } = render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Consulter ma demande au Fondateur' }))
    expect((await screen.findByLabelText('Code provisoire')).textContent).toBe('4821')
    fireEvent.click(screen.getByRole('button', { name: 'Me connecter avec ce code' }))
    await waitFor(() => expect(container.querySelector('input[name="username"]').value).toBe('awa'))
    expect(container.querySelector('input[name="password"]').value).toBe('4821')
  })
})
