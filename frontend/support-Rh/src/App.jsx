import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine,
  ArrowUpRight,
  Banknote,
  KeyRound,
  BookOpenCheck,
  CalendarDays,
  Check,
  Video,
  ChevronDown,
  ChevronRight,
  ChevronsUpDown,
  Clock3,
  Eye,
  EyeOff,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Menu,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  TrendingUp,
  UsersRound,
  UserPlus,
  X,
} from 'lucide-react'
import './App.css'
// Modules charges a la demande : la page de connexion et le 1er affichage restent legers.
const named = (loader, name) => lazy(() => loader().then((module) => ({ default: module[name] })))
const TimetableView = named(() => import('./Timetable.jsx'), 'TimetableView')
const OverviewPipeline = named(() => import('./Overview.jsx'), 'OverviewPipeline')
const ReportsView = named(() => import('./Reports.jsx'), 'ReportsView')
const PunctualityView = named(() => import('./Punctuality.jsx'), 'PunctualityView')
const BonusesView = named(() => import('./Bonuses.jsx'), 'BonusesView')
const TeachersView = named(() => import('./Teachers.jsx'), 'TeachersView')
const VideoAssistanceView = named(() => import('./VideoAssistance.jsx'), 'VideoAssistanceView')
const AttendanceWeeksView = named(() => import('./Attendance.jsx'), 'AttendanceWeeksView')
const IrregularitiesWeeksView = named(() => import('./Irregularities.jsx'), 'IrregularitiesWeeksView')
const FollowUpView = named(() => import('./FollowUp.jsx'), 'FollowUpView')
const SalaryView = named(() => import('./Salary.jsx'), 'SalaryView')

function ModuleLoading() {
  return <section className="panel tt-loading" aria-busy="true" aria-label="Chargement du module"><span className="tt-skeleton" /><span className="tt-skeleton" /><span className="tt-skeleton" /></section>
}
import { SchoolGate } from './components/SchoolPicker.jsx'
import { canonicalSchoolCode, currentMonth, readStoredSchool, storeSchool } from './utils/school'
import { personnelTypesForSchool, personnelTypeLabel, readStoredPersonnelType, storePersonnelType } from './utils/personnelTypes'
import { monthOptions, recentMonths, schoolYearLabel, schoolYearOf } from './utils/months'
import { MonthSelect } from './components/MonthSelect'
import { Toaster } from './components/Toaster.jsx'
import { ChangePasswordDialog, ForcedPasswordScreen, TemporaryPasswordDialog } from './components/PasswordDialogs.jsx'
import { ForgotPassword } from './components/ForgotPassword.jsx'
import { PasswordRequests } from './components/PasswordRequests.jsx'
import { readResetToken } from './utils/passwordReset'
import { generateTemporaryPassword } from './utils/passwords'
import { notifySuccess, runUndo } from './utils/notify'
import { apiGet, apiSend } from './api/client'
import { Modal } from './components/Modal.jsx'

const PAGE_SIZE_OPTIONS = [10, 25, 50]

/* Langue memorisee : stockage indisponible (navigation privee, cookies bloques) = francais. */
const LANGUAGE_STORAGE_KEY = 'ncil-language'
function readStoredLanguage() {
  try { return window.localStorage.getItem(LANGUAGE_STORAGE_KEY) === 'en' ? 'en' : 'fr' } catch { return 'fr' }
}
function storeLanguage(language) {
  try { window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language) } catch { /* stockage indisponible */ }
}

/* ---------- Petits utilitaires d'affichage ---------- */

// Tableau avec recherche et « Voir plus » (liste des comptes).
function PagedTable({ rows, columns, rowKey, initialPageSize = 10, searchKeys = [], searchPlaceholder, emptyMessage }) {
  const [query, setQuery] = useState('')
  const [visibleCount, setVisibleCount] = useState(initialPageSize)
  const [pageSize, setPageSize] = useState(initialPageSize)

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return rows
    return rows.filter((row) => searchKeys.some((key) => String(row[key] ?? '').toLowerCase().includes(needle)))
  }, [rows, query, searchKeys])

  const visible = filtered.slice(0, visibleCount)
  const remaining = filtered.length - visible.length

  return (
    <div className="paged-table">
      <div className="paged-table-toolbar">
        {searchKeys.length > 0 && (
          <label className="search-box paged-search"><Search size={15} /><input value={query} onChange={(event) => { setQuery(event.target.value); setVisibleCount(pageSize) }} placeholder={searchPlaceholder} /></label>
        )}
        <span className="paged-count">{filtered.length} / {rows.length}</span>
        <label className="paged-size"><span>Afficher</span><select value={pageSize} onChange={(event) => { setPageSize(Number(event.target.value)); setVisibleCount(Number(event.target.value)) }}>{PAGE_SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}</option>)}</select></label>
      </div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Tableau défilant"><table>
        <thead><tr>{columns.map((column) => <th key={column.key}>{column.label}</th>)}</tr></thead>
        <tbody>
          {visible.map((row) => <tr key={rowKey(row)}>{columns.map((column) => <td key={column.key}>{column.render ? column.render(row) : row[column.key]}</td>)}</tr>)}
          {filtered.length === 0 && <tr><td colSpan={columns.length} className="accounts-empty">{emptyMessage}</td></tr>}
        </tbody>
      </table></div>
      {remaining > 0 && (
        <button type="button" className="see-more-button" onClick={() => setVisibleCount((count) => count + pageSize)}>
          <Eye size={15} />Voir plus ({remaining} restants)
        </button>
      )}
      {visibleCount > pageSize && (
        <button type="button" className="see-less-button" onClick={() => setVisibleCount(pageSize)}>
          <ChevronsUpDown size={14} />Réduire
        </button>
      )}
    </div>
  )
}

const rolePresentation = {
  Fondateur: { initials: 'FO', theme: 'founder' },
  DRH: { initials: 'RH', theme: 'hr' },
  Proviseur: { initials: 'PR', theme: 'principal' },
  Surveillant: { initials: 'SV', theme: 'supervisor' },
  Collaborateur: { initials: 'CO', theme: 'collaborator' },
  Admin: { initials: 'AD', theme: 'admin' },
}

const translations = {
  fr: {
    workspace: 'ESPACE DE TRAVAIL', overview: 'Vue d’ensemble', collaborators: 'Collaborateurs', video: 'Vidéo assistance', attendance: 'Pointeuses', timetable: 'Emploi du temps', irregularities: 'Irrégularités', punctuality: 'Ponctualité', salary: 'Salaire', bonuses: 'Primes', reports: 'Rapports', followup: 'Suivi', access: 'Accès & rôles', accounts: 'Comptes',
    accountTitle: 'Comptes utilisateurs', accountSubtitle: 'Création et suivi des accès au portail', manageAccounts: 'Gérer les comptes', switchAccount: 'Changer de compte', logout: 'Se déconnecter',
    createAccount: 'Créer un compte', editAccount: 'Modifier le compte', deleteAccount: 'Supprimer le compte', portalAccounts: 'Comptes du portail',
    username: 'Nom d’utilisateur', firstName: 'Prénom', lastName: 'Nom', email: 'Adresse e-mail', password: 'Mot de passe initial', newPassword: 'Nouveau mot de passe (facultatif)', profile: 'Profil', active: 'Compte actif',
    save: 'Enregistrer', cancel: 'Annuler', create: 'Créer le compte', edit: 'Modifier', delete: 'Supprimer', close: 'Fermer',
    confirmDelete: 'Supprimer ce compte ?', deleteWarning: 'Cette action est définitive. La personne ne pourra plus se connecter.',
    switchTitle: 'Changer de compte', switchSubtitle: 'Reconnectez-vous avec les identifiants du compte à utiliser.', loading: 'Chargement…', noAccounts: 'Aucun compte trouvé.', accountCount: 'compte(s)', activeStatus: 'Actif', disabledStatus: 'Désactivé',
    login: 'Connexion', signIn: 'Se connecter', loggingIn: 'Connexion…', secureAccess: 'ACCÈS SÉCURISÉ',
    demoData: 'RELEVÉ MENSUEL', school: 'TABULAR', profileTitle: 'Profil', status: 'Statut', actions: 'Actions',
    roleCollaborator: 'Collaborateur', ownSpace: 'Espace personnel', viewOwn: 'Consulter son espace personnel',
    roleFounder: 'Fondateur', roleHr: 'DRH', rolePrincipal: 'Proviseur', roleSupervisor: 'Surveillant', roleAdmin: 'Admin',
    levelFounder: 'Direction générale', levelHr: 'Ressources humaines', levelPrincipal: 'Direction pédagogique', levelSupervisor: 'Vie scolaire', levelCollaborator: 'Espace personnel', levelAdmin: 'Administration système',
    saveModules: 'Enregistrer les modules', modulesSaved: 'Modules enregistrés', saveModulesError: 'Impossible d’enregistrer les modules.', founderRequiredModules: 'Le Fondateur conserve toujours Vue d’ensemble, Accès & rôles et Comptes.',
    department: 'Département', allDepartments: 'Tous les départements', class: 'Classe', allClasses: 'Toutes les classes', week: 'Mois', date: 'Date',
    importWeek: 'Importer un relevé mensuel', weekArchive: 'Historique des relevés', readOnly: 'Consultation seule', selectDepartment: 'Saisir le code département (créé à l’import)',
    staffCode: 'Code', firstScan: 'Premier pointage', absence: 'Absence', justified: 'Justifiée', late: 'Retard', reason: 'Motif', resolve: 'Enregistrer la correction',
    standardStart: 'Heure de début attendue', grace: 'Délai de grâce (minutes)', punctualityRate: 'Taux de ponctualité', punctualDays: 'Jours ponctuels', recordedDays: 'Jours pointés',
    awardType: 'Type de prime', awardTitle: 'Intitulé', awardAmount: 'Montant', awardDate: 'Date', addAward: 'Attribuer une prime',
    noWeeklyFiles: 'Aucun relevé importé. Importez le fichier mensuel du dossier DATA_POINTEUSE.', immutableImport: 'Le fichier original est conservé. Les corrections sont enregistrées séparément.',
    importSaved: 'Relevé mensuel importé et archivé.', searchPlaceholder: 'Rechercher par nom ou code',
    networkError: 'Connexion impossible. Actualisez la page puis réessayez.', saveError: 'L’enregistrement a échoué.',
  },
  en: {
    workspace: 'WORKSPACE', overview: 'Overview', collaborators: 'Staff', video: 'Video assistance', attendance: 'Attendance', timetable: 'Timetable', irregularities: 'Irregularities', punctuality: 'Punctuality', salary: 'Salary', bonuses: 'Bonuses', reports: 'Reports', followup: 'Follow-up', access: 'Access & roles', accounts: 'Accounts',
    accountTitle: 'User accounts', accountSubtitle: 'Create and manage portal access', manageAccounts: 'Manage accounts', switchAccount: 'Switch account', logout: 'Sign out',
    createAccount: 'Create account', editAccount: 'Edit account', deleteAccount: 'Delete account', portalAccounts: 'Portal accounts',
    username: 'Username', firstName: 'First name', lastName: 'Last name', email: 'Email address', password: 'Initial password', newPassword: 'New password (optional)', profile: 'Profile', active: 'Account active',
    save: 'Save changes', cancel: 'Cancel', create: 'Create account', edit: 'Edit', delete: 'Delete', close: 'Close',
    confirmDelete: 'Delete this account?', deleteWarning: 'This action is permanent. This person will no longer be able to sign in.',
    switchTitle: 'Switch account', switchSubtitle: 'Sign in again with the credentials of the account you want to use.', loading: 'Loading…', noAccounts: 'No accounts found.', accountCount: 'account(s)', activeStatus: 'Active', disabledStatus: 'Disabled',
    login: 'Sign in', signIn: 'Sign in', loggingIn: 'Signing in…', secureAccess: 'SECURE ACCESS',
    demoData: 'MONTHLY REPORT', school: 'TABULAR', profileTitle: 'Profile', status: 'Status', actions: 'Actions',
    roleCollaborator: 'Staff member', ownSpace: 'Personal workspace', viewOwn: 'View personal workspace',
    roleFounder: 'Founder', roleHr: 'HR manager', rolePrincipal: 'Principal', roleSupervisor: 'Supervisor', roleAdmin: 'Admin',
    levelFounder: 'Executive leadership', levelHr: 'Human resources', levelPrincipal: 'School leadership', levelSupervisor: 'Student supervision', levelCollaborator: 'Personal workspace', levelAdmin: 'System administration',
    saveModules: 'Save modules', modulesSaved: 'Modules saved', saveModulesError: 'Could not save modules.', founderRequiredModules: 'The Founder always keeps Overview, Access & roles and Accounts.',
    department: 'Department', allDepartments: 'All departments', class: 'Class', allClasses: 'All classes', week: 'Month', date: 'Date',
    importWeek: 'Import a monthly report', weekArchive: 'Report history', readOnly: 'Read only', selectDepartment: 'Enter department code (created on import)',
    staffCode: 'Code', firstScan: 'First check-in', absence: 'Absence', justified: 'Justified', late: 'Late', reason: 'Reason', resolve: 'Save correction',
    standardStart: 'Expected start time', grace: 'Grace period (minutes)', punctualityRate: 'Punctuality rate', punctualDays: 'On-time days', recordedDays: 'Days recorded',
    awardType: 'Bonus type', awardTitle: 'Title', awardAmount: 'Amount', awardDate: 'Date', addAward: 'Award bonus',
    noWeeklyFiles: 'No reports imported. Import the monthly file from DATA_POINTEUSE.', immutableImport: 'The original file is preserved. Corrections are stored separately.',
    importSaved: 'Monthly report imported and archived.', searchPlaceholder: 'Search by name or code',
    networkError: 'Connection lost. Refresh the page and try again.', saveError: 'Saving failed.',
  },
}

// Message de connexion dans la langue memorisee (effets lances avant le rendu traduit).
const networkErrorText = () => translations[readStoredLanguage()].networkError

// color : teinte de l'icone du menu ; group : premier element du fil d'Ariane du titre.
const navigation = [
  { id: 'overview', label: 'Vue d’ensemble', icon: LayoutDashboard, color: '#e8590c', group: 'home' },
  { id: 'collaborators', label: 'Collaborateurs', icon: UsersRound, color: '#0f6cbd', group: 'staff' },
  { id: 'attendance', label: 'Pointeuses', icon: Clock3, color: '#00897b', group: 'staff' },
  { id: 'timetable', label: 'Emploi du temps', icon: BookOpenCheck, color: '#7c3aed', group: 'staff' },
  { id: 'irregularities', label: 'Irrégularités', icon: CalendarDays, color: '#d13438', group: 'tracking' },
  { id: 'video', label: 'Vidéo assistance', icon: Video, color: '#c239b3', group: 'tracking' },
  { id: 'punctuality', label: 'Ponctualité', icon: Check, color: '#107c10', group: 'tracking' },
  { id: 'salary', label: 'Salaire', icon: Banknote, color: '#0b7a75', group: 'tracking' },
  { id: 'bonuses', label: 'Primes', icon: ArrowUpRight, color: '#ca5010', group: 'tracking' },
  { id: 'reports', label: 'Rapports', icon: ArrowDownToLine, color: '#4f6bed', group: 'tracking' },
  { id: 'followup', label: 'Suivi', icon: TrendingUp, color: '#038387', group: 'tracking' },
  { id: 'access', label: 'Accès & rôles', icon: ShieldCheck, color: '#5c6670', group: 'admin' },
  { id: 'accounts', label: 'Comptes', icon: UserPlus, color: '#8764b8', group: 'admin' },
]

const navigationGroups = {
  home: ['Accueil', 'Home'],
  staff: ['Personnel', 'Staff'],
  tracking: ['Suivi RH', 'HR tracking'],
  admin: ['Administration', 'Administration'],
}

const viewTitles = {
  overview: ['Vue d’ensemble', ''],
  collaborators: ['Collaborateurs', 'Enseignants de l’emploi du temps · statistiques du fichier de pointage · vue 360°'],
  video: ['Vidéo assistance', ''],
  attendance: ['Pointeuses', 'Relevé de l’école découpé par semaine · arrivées, départs, heures sur place'],
  timetable: ['Emploi du temps', 'Lundi → Samedi · fichiers DATA_POINTEUSE modifiables'],
  irregularities: ['Irrégularités', 'Absences, retards, départs anticipés et oublis de pointage, semaine par semaine'],
  punctuality: ['Ponctualité', 'Présence, retards et autres événements par établissement et catégorie'],
  salary: ['Salaire', 'Taux par période, présences réelles, absences justifiées et impressions mensuelles'],
  bonuses: ['Primes', 'Suivi des récompenses attribuées aux collaborateurs'],
  reports: ['Rapports RH', 'Indicateurs et exports du mois'],
  followup: ['Suivi', 'Évolution du personnel par école et par catégorie, sur un mois ou une année scolaire'],
  access: ['Accès & rôles', 'Profils et périmètres de consultation'],
  accounts: ['Comptes utilisateurs', 'Création et suivi des accès au portail'],
}

const viewTitlesEn = {
  overview: ['Overview', ''],
  collaborators: ['Staff', 'Timetable teachers · punch statistics · 360° view'],
  video: ['Video assistance', ''],
  attendance: ['Attendance tracking', 'School report split by week · arrivals, departures, hours on site'],
  timetable: ['Timetable', 'Monday → Saturday · editable DATA_POINTEUSE files'],
  irregularities: ['Irregularities', 'Absences, late arrivals, early leaves and missing punches, week by week'],
  punctuality: ['Punctuality', 'Attendance, lateness and other events by school and staff category'],
  salary: ['Salary', 'Period rates, actual attendance, justified absences and monthly statements'],
  bonuses: ['Bonuses', 'Track rewards assigned to staff'],
  reports: ['HR reports', 'Monthly indicators and exports'],
  followup: ['Follow-up', 'Staff trends by school and category, over a month or a school year'],
  access: ['Access & roles', 'Profiles and access scopes'],
  accounts: ['User accounts', 'Create and manage portal access'],
}

function PasswordField({ label, name = 'password', autoComplete = 'new-password', required = false, minLength, autoFocus = false, lang = 'fr', className = '', inputClassName = '', defaultValue }) {
  const [visible, setVisible] = useState(false)
  const id = useId()
  const toggleLabel = lang === 'fr' ? (visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe') : (visible ? 'Hide password' : 'Show password')
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="password-field-label">{label}</label>
      <div className="relative">
        <input id={id} name={name} type={visible ? 'text' : 'password'} autoComplete={autoComplete} required={required} minLength={minLength} autoFocus={autoFocus} defaultValue={defaultValue} className={`pr-10! ${inputClassName}`} />
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => setVisible((value) => !value)} aria-label={toggleLabel} aria-pressed={visible} title={toggleLabel} className="absolute top-1/2 right-2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-md text-[#6f7f76] transition-colors hover:bg-[#edf4e9] hover:text-[#28634f]">{visible ? <EyeOff size={16} /> : <Eye size={16} />}</button>
      </div>
    </div>
  )
}

function App() {
  const [authUser, setAuthUser] = useState(null)
  const [authChecking, setAuthChecking] = useState(true)
  const [authError, setAuthError] = useState('')
  const [loggingIn, setLoggingIn] = useState(false)
  // Ecran « Mot de passe oublie » (demande au Fondateur) : identifiant pre-rempli.
  const [forgot, setForgot] = useState(null)
  // Identifiant + code provisoire repris depuis « Consulter ma demande » (cle : remonte le formulaire).
  const [loginPrefill, setLoginPrefill] = useState({ key: 0, username: '', code: '' })
  // Fondateur : demandes « mot de passe oublie » en attente (pastille du menu Comptes).
  const [resetPending, setResetPending] = useState(0)
  const [roleDefinitions, setRoleDefinitions] = useState(null)
  const [savingRoleAccess, setSavingRoleAccess] = useState({})
  const savedRoleModules = useRef({})
  const [roleAccessMessages, setRoleAccessMessages] = useState({})
  const [managedUsers, setManagedUsers] = useState(null)
  const [accountError, setAccountError] = useState('')
  const [savingAccount, setSavingAccount] = useState(false)
  const [accountModal, setAccountModal] = useState(null)
  const [accountDeleteTarget, setAccountDeleteTarget] = useState(null)
  const [accountResetTarget, setAccountResetTarget] = useState(null)
  const [resettingAccountPassword, setResettingAccountPassword] = useState(false)
  const [accountActionError, setAccountActionError] = useState('')
  const [switchModalOpen, setSwitchModalOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [temporaryPassword, setTemporaryPassword] = useState(null)
  // Menu coulissant (tablette / telephone, < 1024 px).
  const [menuOpen, setMenuOpen] = useState(false)
  const [switchingAccount, setSwitchingAccount] = useState(false)
  // Identifiant partagé par plusieurs écoles (ex. « proviseur ») avec le même
  // mot de passe : le serveur demande l'école (écoles proposées).
  const [loginSchools, setLoginSchools] = useState([])
  const [switchSchools, setSwitchSchools] = useState([])
  const [language, setLanguage] = useState(readStoredLanguage)
  const [now, setNow] = useState(() => new Date())
  const [activeView, setActiveView] = useState('overview')
  const [departments, setDepartments] = useState([])
  // Aucune donnée prédéfinie : le département est saisi à l'import (créé en DB),
  // le mois = 1er jour du mois du fichier (ex: 2026-10-01 pour 10-01...10-31).
  const [weeklyImports, setWeeklyImports] = useState([])
  // Tous les mois ayant un relevé (sans limite, chargés une fois à la connexion).
  const [reportMonths, setReportMonths] = useState([])
  // Ecole globale (Vue d'ensemble, en-tete, modules) : chaque enseignant appartient
  // a une ecole, aucune donnee d'une autre ecole n'est affichee.
  const [storedSchool, setSchool] = useState(() => readStoredSchool())
  const [personnelType, setPersonnelType] = useState(readStoredPersonnelType)
  const [irregularityMonth, setIrregularityMonth] = useState('')
  // Mois global : choisi dans l'en-tête (à gauche du rôle), il est le mois de
  // départ de chaque module. Un module peut changer de mois pour lui seul ;
  // cela ne modifie ni le mois global ni les autres modules.
  const [globalMonth, setGlobalMonth] = useState(() => currentMonth())
  // Mois global (en-tête) : le mois en cours et chaque mois ayant un relevé.
  const globalMonthChoices = useMemo(
    // 12 derniers mois (toujours) + mois ayant un relevé : choix possible dans tous les modules.
    () => monthOptions(globalMonth, [...recentMonths(currentMonth(), 12), ...reportMonths, ...weeklyImports.map((item) => item.month || item.weekStart?.slice(0, 7))]),
    [globalMonth, weeklyImports, reportMonths],
  )
  const [irregularityStateFilter, setIrregularityStateFilter] = useState('pending')
  function changePersonnelType(value) {
    setPersonnelType(value)
    storePersonnelType(value)
  }
  // Un compte sans écoles attribuées n'est pas limité ; si des écoles sont attribuées,
  // une école mémorisée hors attribution est ignorée pour forcer le choix d'une école valide.
  const school = authUser?.schools?.length
    ? (authUser.schools.includes(storedSchool) ? storedSchool : '')
    : storedSchool
  function changeSchool(code) {
    const canonicalCode = canonicalSchoolCode(code)
    setSchool(canonicalCode)
    storeSchool(canonicalCode)
    if (!personnelTypesForSchool(canonicalCode).some((item) => item.value === personnelType)) {
      changePersonnelType('collaborator')
    }
  }

  useEffect(() => {
    let cancelled = false

    async function restoreSession() {
      try {
        await apiGet('/api/auth/csrf/')
        const data = await apiGet('/api/auth/me/')
        if (!cancelled) setAuthUser(data.user)
      } catch (error) {
        if (!cancelled && error.status !== 401) {
          setAuthError(error.message || networkErrorText())
        }
      } finally {
        if (!cancelled) setAuthChecking(false)
      }
    }

    restoreSession()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!authUser || !['access', 'accounts'].includes(activeView)) return undefined
    let cancelled = false

    const endpoint = activeView === 'access' ? 'roles' : 'users'
    apiGet(`/api/auth/${endpoint}/`)
      .then((data) => {
        if (cancelled) return
        // Modules enregistres cote serveur : base du retour en arriere.
        savedRoleModules.current = Object.fromEntries(Object.entries(data.roles).map(([name, role]) => [name, role.views]))
        if (activeView === 'access') setRoleDefinitions(data.roles)
        else {
          setManagedUsers(data.users)
          setRoleDefinitions(data.roles)
        }
      })
      .catch((error) => { if (!cancelled) setAuthError(error.message) })

    return () => { cancelled = true }
  }, [authUser, activeView])

  // Mois ayant un relevé : une fois par connexion, puis après chaque import.
  useEffect(() => {
    if (!authUser) return undefined
    let cancelled = false
    apiGet('/api/rh/months/')
      .then((data) => { if (!cancelled) setReportMonths(data.months || []) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [authUser, weeklyImports.length])

  useEffect(() => {
    if (!authUser) return undefined
    let cancelled = false

    async function loadOperationalData() {
      try {
        if (['overview', 'attendance', 'collaborators', 'timetable', 'irregularities', 'punctuality', 'salary', 'bonuses', 'reports', 'followup', 'accounts'].includes(activeView)) {
          const data = await apiGet('/api/rh/departments/')
          if (!cancelled) setDepartments(data.departments)
        }

        if (['overview', 'attendance', 'reports'].includes(activeView) && authUser.permissions.views.includes('attendance')) {
          const data = await apiGet(activeView === 'overview' ? '/api/rh/weekly-imports/?includePending=1' : '/api/rh/weekly-imports/')
          if (!cancelled) setWeeklyImports(data.imports)
        }
      } catch (error) {
        if (!cancelled) setAuthError(error.message || networkErrorText())
      }
    }

    loadOperationalData()
    return () => { cancelled = true }
  }, [authUser, activeView])

  const t = (key) => translations[language][key] ?? key
  const roleLabel = (role) => ({ Fondateur: t('roleFounder'), DRH: t('roleHr'), Proviseur: t('rolePrincipal'), Surveillant: t('roleSupervisor'), Collaborateur: t('roleCollaborator'), Admin: t('roleAdmin') })[role] ?? role
  const roleLevel = (role) => ({ Fondateur: t('levelFounder'), DRH: t('levelHr'), Proviseur: t('levelPrincipal'), Surveillant: t('levelSupervisor'), Collaborateur: t('levelCollaborator'), Admin: t('levelAdmin') })[role] ?? ''
  const dateLocale = language === 'fr' ? 'fr-FR' : 'en-US'
  const todayLong = new Intl.DateTimeFormat(dateLocale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Dakar' }).format(now)
  const todayShort = new Intl.DateTimeFormat(dateLocale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Dakar' }).format(now)
  const currentRole = authUser ? {
    ...rolePresentation[authUser.role],
    name: roleLabel(authUser.role),
    subtitle: roleLevel(authUser.role),
    access: roleLevel(authUser.role),
    views: authUser.permissions.views,
    actions: authUser.permissions.actions,
  } : null
  // Fondateur : pastille des demandes « mot de passe oublie » (actualisee toutes les 2 min).
  useEffect(() => {
    // Mot de passe provisoire : l'API reste fermée (403) tant qu'il n'est pas changé.
    if (authUser?.role !== 'Fondateur' || authUser?.mustChangePassword) return undefined
    let cancelled = false
    const refresh = () => apiGet('/api/auth/password-reset/requests/')
      .then((data) => { if (!cancelled && data) setResetPending(data.pending) })
      .catch(() => {})
    refresh()
    const timer = window.setInterval(refresh, 120000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [authUser?.role, authUser?.mustChangePassword])

  const accessibleNavigation = currentRole
    ? navigation.filter((item) => currentRole.views.includes(item.id)).map((item) => ({ ...item, label: t(item.id) }))
    : []
  const title = language === 'en' ? viewTitlesEn[activeView] : viewTitles[activeView]
  const currentTitle = activeView === 'overview' ? [title[0], todayLong] : title
  // Fil d'Ariane « Suivi RH › Irrégularités » : le parent ouvre le premier module du groupe.
  const activeItem = navigation.find((item) => item.id === activeView)
  const activeGroup = activeItem && activeItem.group !== 'home' ? {
    label: navigationGroups[activeItem.group][language === 'fr' ? 0 : 1],
    target: accessibleNavigation.find((item) => item.group === activeItem.group)?.id || activeView,
  } : null
  useEffect(() => {
    storeLanguage(language)
  }, [language])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  async function loginUser(event) {
    event.preventDefault()
    const form = event.currentTarget
    const username = form.elements.username.value
    const password = form.elements.password.value
    const school = form.elements.school?.value || ''
    setAuthError('')
    setLoggingIn(true)
    try {
      const data = await apiSend('/api/auth/login/', { json: { username, password, ...(school ? { school } : {}) }, fallback: 'La connexion a échoué.' })
      setLoginSchools([])
      setAuthUser(data.user)
      setActiveView('overview')
    } catch (error) {
      if (error.data?.needSchool) setLoginSchools(error.data.schools || [])
      setAuthError(error.message || t('networkError'))
    } finally {
      setLoggingIn(false)
    }
  }

  async function logoutUser() {
    setAuthError('')
    try {
      await apiSend('/api/auth/logout/', { fallback: 'La déconnexion a échoué.' })
      setAuthUser(null)
      setRoleDefinitions(null)
      setActiveView('overview')
    } catch (error) {
      setAuthError(error.message || t('networkError'))
    }
  }

  function sendAuth(url, method, json) {
    return apiSend(url, { method, json, fallback: t('networkError') })
  }

  // Retour en arriere sur un compte : creation -> suppression ; modification -> anciennes valeurs.
  async function undoAccount(editing, previous, saved) {
    if (!editing) {
      await sendAuth(`/api/auth/users/?id=${saved.id}`, 'DELETE')
      setManagedUsers((users) => (users ?? []).filter((user) => user.id !== saved.id))
      return
    }
    const restored = await sendAuth(`/api/auth/users/?id=${previous.id}`, 'PATCH', {
      username: previous.username, firstName: previous.firstName, lastName: previous.lastName, email: previous.email,
      role: previous.role, active: previous.active, ...(previous.id !== authUser.id ? { schools: previous.schools ?? [] } : {}),
    })
    setManagedUsers((users) => (users ?? []).map((user) => (user.id === restored.user.id ? restored.user : user)))
  }

  // Reinitialisation par un administrateur : mot de passe provisoire affiche une seule fois.
  function resetPassword(user) {
    setAccountActionError('')
    setAccountResetTarget(user)
  }

  async function confirmResetPassword() {
    if (!accountResetTarget) return
    const user = accountResetTarget
    setAccountActionError('')
    setResettingAccountPassword(true)
    const password = generateTemporaryPassword()
    try {
      const data = await sendAuth(`/api/auth/users/?id=${user.id}`, 'PATCH', { password })
      setManagedUsers((users) => (users ?? []).map((item) => (item.id === data.user.id ? data.user : item)))
      setAccountResetTarget(null)
      setTemporaryPassword({ account: data.user, password })
      notifySuccess(language === 'fr' ? `Mot de passe de @${user.username} réinitialisé : à changer à la prochaine connexion.` : 'Password reset.')
    } catch (error) {
      setAccountActionError(error.message || t('networkError'))
    } finally {
      setResettingAccountPassword(false)
    }
  }

  async function saveAccount(event) {
    event.preventDefault()
    const form = event.currentTarget
    const editing = accountModal?.mode === 'edit'
    const account = {
      username: form.elements.username.value,
      firstName: form.elements.firstName.value,
      lastName: form.elements.lastName.value,
      email: form.elements.email.value,
      role: form.elements.role.value,
      active: form.elements.active.checked,
    }
    if (form.elements.password.value) account.password = form.elements.password.value
    const schoolBoxes = [...form.querySelectorAll('input[name="schools"]')]
    if (schoolBoxes.length) {
      account.schools = schoolBoxes.filter((box) => box.checked).map((box) => box.value)
      if (['DRH', 'Proviseur'].includes(account.role) && !account.schools.length) {
        setAccountError(language === 'fr'
          ? 'Sélectionnez au moins une école pour un compte DRH ou Proviseur.'
          : 'Select at least one school for a DRH or Principal account.')
        return
      }
    } else if (['DRH', 'Proviseur'].includes(account.role) && accountModal?.user?.id !== authUser.id) {
      setAccountError(language === 'fr'
        ? 'Aucune école disponible pour attribuer ce compte.'
        : 'No schools are available to assign to this account.')
      return
    }
    setAccountError('')
    setSavingAccount(true)
    try {
      const data = await apiSend(editing ? `/api/auth/users/?id=${accountModal.user.id}` : '/api/auth/users/', {
        method: editing ? 'PATCH' : 'POST', json: account, fallback: t('saveError'),
      })
      setManagedUsers((users) => {
        const nextUsers = editing
          ? users.map((user) => user.id === data.user.id ? data.user : user)
          : [...(users ?? []), data.user]
        return nextUsers.sort((first, second) => first.username.localeCompare(second.username))
      })
      const previous = accountModal?.user
      setAccountModal(null)
      notifySuccess(language === 'fr'
        ? (editing ? `Compte @${data.user.username} mis à jour.` : `Compte @${data.user.username} créé (${roleLabel(data.user.role)}).`)
        : (editing ? `Account @${data.user.username} updated.` : `Account @${data.user.username} created.`), {
        undoLabel: language === 'fr' ? 'Annuler' : 'Undo',
        undo: () => runUndo(() => undoAccount(editing, previous, data.user), language === 'fr'
          ? (editing ? `Retour en arrière : informations précédentes de @${previous.username} rétablies.` : `Retour en arrière : compte @${data.user.username} supprimé.`)
          : 'Undone.'),
      })
    } catch (error) {
      setAccountError(error.message || t('networkError'))
    } finally {
      setSavingAccount(false)
    }
  }

  function toggleRoleModule(roleName, moduleId) {
    setRoleAccessMessages((messages) => ({ ...messages, [roleName]: '' }))
    setRoleDefinitions((definitions) => {
      const currentModules = definitions[roleName].views
      const enabled = currentModules.includes(moduleId)
      return {
        ...definitions,
        [roleName]: {
          ...definitions[roleName],
          views: enabled
            ? currentModules.filter((module) => module !== moduleId)
            : [...currentModules, moduleId],
        },
      }
    })
  }

  async function saveRoleModules(roleName, modulesOverride) {
    const previousModules = savedRoleModules.current[roleName]
    setSavingRoleAccess((saving) => ({ ...saving, [roleName]: true }))
    setRoleAccessMessages((messages) => ({ ...messages, [roleName]: '' }))
    try {
      const data = await apiSend('/api/auth/roles/', {
        method: 'PATCH', json: { role: roleName, modules: modulesOverride ?? roleDefinitions[roleName].views }, fallback: t('saveModulesError'),
      })
      setRoleDefinitions((definitions) => ({ ...definitions, [roleName]: data.permissions }))
      if (roleName === authUser.role) {
        setAuthUser((user) => ({ ...user, permissions: data.permissions }))
      }
      savedRoleModules.current[roleName] = data.permissions.views
      setRoleAccessMessages((messages) => ({ ...messages, [roleName]: t('modulesSaved') }))
      if (!modulesOverride) {
        notifySuccess(language === 'fr' ? `Modules du profil ${roleLabel(roleName)} enregistrés.` : `${roleLabel(roleName)} modules saved.`, previousModules ? {
          undoLabel: language === 'fr' ? 'Annuler' : 'Undo',
          undo: () => runUndo(() => saveRoleModules(roleName, previousModules), language === 'fr' ? `Retour en arrière : modules précédents du profil ${roleLabel(roleName)} rétablis.` : 'Previous modules restored.'),
        } : undefined)
      }
    } catch (error) {
      setRoleAccessMessages((messages) => ({ ...messages, [roleName]: error.message || t('networkError') }))
      if (modulesOverride) throw error
    } finally {
      setSavingRoleAccess((saving) => ({ ...saving, [roleName]: false }))
    }
  }

  async function deleteAccount() {
    if (!accountDeleteTarget) return
    setAccountActionError('')
    try {
      await apiSend(`/api/auth/users/?id=${accountDeleteTarget.id}`, { method: 'DELETE', fallback: t('deleteAccount') })
      setManagedUsers((users) => users.filter((user) => user.id !== accountDeleteTarget.id))
      notifySuccess(language === 'fr' ? `Compte @${accountDeleteTarget.username} supprimé.` : `Account @${accountDeleteTarget.username} deleted.`)
      setAccountDeleteTarget(null)
    } catch (error) {
      setAccountActionError(error.message || t('networkError'))
    }
  }

  async function switchAccount(event) {
    event.preventDefault()
    const form = event.currentTarget
    setAccountActionError('')
    setSwitchingAccount(true)
    try {
      const school = form.elements.school?.value || ''
      const data = await apiSend('/api/auth/login/', {
        json: { username: form.elements.username.value, password: form.elements.password.value, ...(school ? { school } : {}) }, fallback: 'Identifiant ou mot de passe incorrect.',
      })
      setSwitchSchools([])
      setAuthUser(data.user)
      setSwitchModalOpen(false)
      notifySuccess(language === 'fr' ? `Connecté en tant que ${data.user.name}.` : `Signed in as ${data.user.name}.`)
      setRoleDefinitions(null)
      setManagedUsers(null)
      setActiveView('overview')
    } catch (error) {
      if (error.data?.needSchool) setSwitchSchools(error.data.schools || [])
      setAccountActionError(error.message || t('networkError'))
    } finally {
      setSwitchingAccount(false)
    }
  }


  useEffect(() => {
    if (!menuOpen) return undefined
    const onKeyDown = (event) => { if (event.key === 'Escape') setMenuOpen(false) }
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKeyDown)
    document.querySelector('#app-sidebar .nav-link-active, #app-sidebar .nav-link')?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  function navigateTo(view) {
    setActiveView(view)
    setMenuOpen(false)
    window.scrollTo({ top: 0 })
  }


  function renderOverview() {
    const canImport = currentRole.actions.includes('import_attendance')
    return (
      <OverviewPipeline
        language={language}
        canImport={canImport}
        canReplace={['Fondateur', 'DRH'].includes(authUser.role)}
        schools={departments}
        school={school}
        onSchool={changeSchool}
        imports={weeklyImports}
        personnelType={personnelType}
        onPersonnelTypeChange={changePersonnelType}
        analysisMonth={globalMonth}
        onAnalysisMonthChange={(month) => { setGlobalMonth(month); setIrregularityMonth('') }}
        // Un reimport remplace la version active du meme ecole + mois.
        onImported={(item) => setWeeklyImports((imports) => [item, ...imports.filter((entry) => entry.id !== item.id && !(entry.department === item.department && entry.month === item.month && (entry.personnelType || 'collaborator') === (item.personnelType || 'collaborator')))])}
        onRolledBack={(cancelled, restored) => setWeeklyImports((imports) => [...(restored ? [restored] : []), ...imports.filter((entry) => entry.id !== cancelled.id && entry.id !== restored?.id)])}
        onOpenIrregularities={currentRole.views.includes('irregularities') ? (month, type, stateFilter = 'pending') => {
          if (type) changePersonnelType(type)
          setIrregularityMonth(month || '')
          setIrregularityStateFilter(stateFilter)
          navigateTo('irregularities')
        } : null}
      />
    )
  }

  // Pointeuses : releve de l'ecole decoupe par semaine (17/10/2026).
  // Video assistance : remplace Performance, module vide (27/10/2026).
  function renderVideoAssistance() {
    return <VideoAssistanceView language={language} />
  }

  function renderAttendance() {
    if (!school) return renderSchoolGate()
    return <AttendanceWeeksView key={`${globalMonth}|${personnelType}`} language={language} school={school} initialMonth={globalMonth} initialPersonnelType={personnelType} />
  }

  // Enseignants de l'emploi du temps + statistiques du releve importe (fiche 360°).
  function renderCollaborators() {
    if (!school) return renderSchoolGate()
    return <TeachersView key={`${globalMonth}|${personnelType}`} language={language} schools={departments} school={school} onSchool={changeSchool} canManage={currentRole.actions.includes('manage_staff')} initialMonth={globalMonth} initialPersonnelType={personnelType} />
  }

  function renderTimetable() {
    const canEdit = currentRole?.actions?.includes('manage_timetable') ?? false
    if (!school) return renderSchoolGate()
    return <TimetableView key={`${school}|${personnelType}`} language={language} canEdit={canEdit} school={school} initialPersonnelType={personnelType} />
  }

  function renderReports() {
    if (!school) return renderSchoolGate()
    return <ReportsView key={`${school}|${globalMonth}|${personnelType}`} language={language} school={school} schools={departments} initialMonth={globalMonth} initialPersonnelType={personnelType} />
  }

  // Suivi : evolution par ecole et categorie, sur un mois ou une annee scolaire (05/11/2026).
  function renderFollowUp() {
    if (!school) return renderSchoolGate()
    return <FollowUpView key={`${globalMonth}|${personnelType}`} language={language} schools={departments} school={school} onSchool={changeSchool} initialMonth={globalMonth} initialPersonnelType={personnelType} />
  }

  // Irregularites par semaine de pointage (nouveau module, 17/10/2026).
  function renderIrregularities() {
    if (!school) return renderSchoolGate()
    return <IrregularitiesWeeksView
      language={language}
      school={school}
      canResolve={currentRole.actions.includes('manage_staff')}
      initialPersonnelType={personnelType}
      key={`${irregularityMonth || globalMonth}|${personnelType}`}
      initialMonth={irregularityMonth || globalMonth}
      initialStateFilter={irregularityStateFilter}
      onPersonnelTypeChange={changePersonnelType}
    />
  }

  function renderSchoolGate() {
    return <SchoolGate fr={language === 'fr'} schools={departments} onChange={changeSchool} />
  }

  // Ponctualite et Primes recodes (17/10/2026) : modules dedies, scoppes par ecole.
  function renderPunctuality() {
    if (!school) return renderSchoolGate()
    return <PunctualityView key={`${school}|${globalMonth}|${personnelType}`} language={language} school={school} schools={departments} onSchool={changeSchool} canManagePolicy={currentRole.actions.includes('manage_staff')} initialMonth={globalMonth} initialPersonnelType={personnelType} onPersonnelTypeChange={changePersonnelType} />
  }

  function renderSalary() {
    if (!school) return renderSchoolGate()
    return <SalaryView key={`${school}|${globalMonth}`} language={language} schools={departments} school={school} onSchool={changeSchool} initialMonth={globalMonth} canManage={currentRole.actions.includes('manage_salary')} />
  }

  function renderBonuses() {
    if (!school) return renderSchoolGate()
    return <BonusesView key={`${globalMonth}|${personnelType}`} language={language} school={school} canManage={currentRole.actions.includes('manage_bonuses')} initialMonth={globalMonth} initialPersonnelType={personnelType} onPersonnelTypeChange={changePersonnelType} />
  }

  function renderAccess() {
    const initials = Object.fromEntries(Object.entries(rolePresentation).map(([role, value]) => [role, value.initials]))
    const founderRequiredModules = ['overview', 'access', 'accounts']

    return <section className="panel access-panel">
      <div className="panel-heading">
        <div><h2>{language === 'fr' ? 'Modules par profil' : 'Modules by profile'}</h2><p>{language === 'fr' ? 'Choisissez les espaces visibles pour chaque type de compte.' : 'Choose which sections each account type can access.'}</p></div>
        <LockKeyhole size={18} className="muted-icon" />
      </div>
      <div className="module-access-list">
        {roleDefinitions ? Object.entries(roleDefinitions).map(([name, role]) => <article className={`module-access-row ${authUser.role === name ? 'module-access-current' : ''}`} key={name}>
          <div className="module-access-heading">
            <span className={`avatar role-avatar-${role.theme}`}>{initials[name]}</span>
            <span className="module-access-role"><strong>{roleLabel(name)}</strong><small>{roleLevel(name)}</small></span>
            {authUser.role === name && <span className="active-chip">{language === 'fr' ? 'Votre profil' : 'Your profile'}</span>}
          </div>
          <div className="module-checkbox-grid">
            {navigation.map((module) => {
              const required = name === 'Fondateur' && founderRequiredModules.includes(module.id)
              return <label className={`module-checkbox ${required ? 'module-checkbox-required' : ''}`} key={module.id}>
                <input type="checkbox" checked={role.views.includes(module.id)} disabled={required || savingRoleAccess[name]} onChange={() => toggleRoleModule(name, module.id)} />
                <span>{t(module.id)}</span>
                {required && <LockKeyhole size={12} title={language === 'fr' ? 'Module requis pour le Fondateur' : 'Required for Founder'} />}
              </label>
            })}
          </div>
          <div className="module-access-footer">
            <span className={`module-save-message ${roleAccessMessages[name] && roleAccessMessages[name] !== t('modulesSaved') ? 'module-save-error' : ''}`} role="status">{roleAccessMessages[name] || ''}</span>
            <button className="primary-button module-save-button" type="button" disabled={savingRoleAccess[name]} onClick={() => saveRoleModules(name)}>{savingRoleAccess[name] ? t('loading') : t('saveModules')}</button>
          </div>
        </article>) : <p className="empty-preview">{t('loading')}</p>}
      </div>
      <p className="security-note"><ShieldCheck size={15} />{language === 'fr' ? 'Seul le Fondateur peut enregistrer les accès. Les modules sont vérifiés à chaque action.' : 'Only the Founder can save access. Modules are checked on every action.'}</p>
    </section>
  }

  function renderAccounts() {
    const roleTheme = Object.fromEntries(Object.entries(rolePresentation).map(([role, value]) => [role, value.theme]))

    const accountColumns = [
      {
        key: 'name', label: t('username'),
        render: (user) => <div className="account-person-cell"><span className={`avatar role-avatar-${roleTheme[user.role] ?? 'founder'}`}>{user.name.split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase()}</span><span><strong>{user.name}</strong><small>@{user.username}</small></span></div>,
      },
      { key: 'role', label: t('profileTitle'), render: (user) => <span className={`account-role account-role-${roleTheme[user.role] ?? 'founder'}`}>{roleLabel(user.role)}</span> },
      { key: 'schools', label: language === 'fr' ? 'Écoles' : 'Schools', render: (user) => user.role === 'Fondateur' || !user.schools?.length ? <span className="account-schools-all">{language === 'fr' ? 'Toutes' : 'All'}</span> : user.schools.join(', ') },
      { key: 'active', label: t('status'), render: (user) => <span className="account-state-cell"><span className={`account-state ${user.active ? 'account-active' : ''}`}><i />{user.active ? t('activeStatus') : t('disabledStatus')}</span>{user.mustChangePassword && <small className="account-temp-password">{language === 'fr' ? 'Mot de passe provisoire' : 'Temporary password'}</small>}</span> },
      {
        key: 'actions', label: t('actions'),
        render: (user) => <div className="account-row-actions"><button className="icon-button" type="button" aria-label={`${t('edit')} ${user.username}`} title={t('edit')} disabled={user.protected} onClick={() => { setAccountError(''); setAccountModal({ mode: 'edit', user }) }}><Pencil size={15} /></button><button className="icon-button" type="button" aria-label={`${language === 'fr' ? 'Réinitialiser le mot de passe de' : 'Reset password of'} ${user.username}`} title={language === 'fr' ? 'Réinitialiser le mot de passe' : 'Reset password'} disabled={user.protected || user.id === authUser.id} onClick={() => resetPassword(user)}><KeyRound size={15} /></button><button className="icon-button danger-action" type="button" aria-label={`${t('delete')} ${user.username}`} title={t('delete')} disabled={!user.canDelete} onClick={() => { setAccountActionError(''); setAccountDeleteTarget(user) }}><Trash2 size={15} /></button></div>,
      },
    ]

    return (
      <>
      {authUser.role === 'Fondateur' && <PasswordRequests fr={language === 'fr'} onPendingChange={setResetPending} />}
      <section className="panel account-list-panel account-management-panel">
        <div className="panel-heading">
          <div>
            <h2>{t('portalAccounts')}</h2>
            <p>{managedUsers ? `${managedUsers.length} ${t('accountCount')}` : t('loading')}</p>
          </div>
          <button className="primary-button" type="button" onClick={() => { setAccountError(''); setAccountModal({ mode: 'create' }) }}>
            <Plus size={15} />{t('createAccount')}
          </button>
        </div>
        <PagedTable
          rows={managedUsers ?? []}
          columns={accountColumns}
          rowKey={(user) => user.id}
          initialPageSize={10}
          searchKeys={['username', 'name', 'role']}
          searchPlaceholder={language === 'fr' ? 'Rechercher un compte' : 'Search accounts'}
          emptyMessage={t('noAccounts')}
        />
        <p className="account-footnote"><ShieldCheck size={14} />{language === 'fr' ? 'Les modifications sont enregistrées immédiatement.' : 'Changes are saved immediately.'}</p>
      </section>
      </>
    )
  }

  function renderAccountDialogs() {
    const editingUser = accountModal?.mode === 'edit' ? accountModal.user : null
    const availableRoles = Object.keys(roleDefinitions ?? {}).filter((role) => role !== 'Fondateur' || authUser.canCreateFounder || editingUser?.role === 'Fondateur')

    return <>
      {accountModal && <Modal onClose={() => setAccountModal(null)} labelledBy="account-dialog-title">
          <div className="dialog-heading"><span className="dialog-icon"><UserPlus size={18} /></span><div><h2 id="account-dialog-title">{editingUser ? t('editAccount') : t('createAccount')}</h2><p>{editingUser ? editingUser.username : t('accountSubtitle')}</p></div><button className="icon-button dialog-close" type="button" aria-label={t('close')} onClick={() => setAccountModal(null)}><X size={18} /></button></div>
          <form className="account-form dialog-form" onSubmit={saveAccount}>
            <label><span>{t('username')}</span><input name="username" defaultValue={editingUser?.username ?? ''} autoComplete="off" required aria-describedby="account-username-hint" /><small id="account-username-hint" className="account-field-hint">{language === 'fr' ? 'Un même identifiant (ex. « proviseur ») peut servir à plusieurs comptes s’ils sont rattachés à des écoles différentes.' : 'The same username (e.g. “proviseur”) can be used by several accounts assigned to different schools.'}</small></label>
            <div className="account-name-fields"><label><span>{t('firstName')}</span><input name="firstName" defaultValue={editingUser?.firstName ?? ''} autoComplete="given-name" /></label><label><span>{t('lastName')}</span><input name="lastName" defaultValue={editingUser?.lastName ?? ''} autoComplete="family-name" /></label></div>
            <label><span>{t('email')}</span><input name="email" type="email" defaultValue={editingUser?.email ?? ''} autoComplete="email" /></label>
            <PasswordField label={editingUser ? t('newPassword') : t('password')} autoComplete="new-password" required={!editingUser} minLength="10" lang={language} />
            <label><span>{t('profile')}</span><select name="role" defaultValue={editingUser?.role ?? 'Collaborateur'} disabled={editingUser?.id === authUser.id} required>{availableRoles.map((role) => <option key={role} value={role}>{roleLabel(role)}</option>)}</select></label>
            {editingUser?.id !== authUser.id && departments.length > 0 && <fieldset className="account-schools">
              <legend>{language === 'fr' ? 'Écoles attribuées' : 'Assigned schools'}</legend>
              <div>{departments.map((item) => <label className="checkbox-field" key={item.code}><input name="schools" type="checkbox" value={item.code} defaultChecked={editingUser?.schools?.includes(item.code) ?? false} /><span>{item.code}</span></label>)}</div>
              <small>{language === 'fr' ? 'Sélection obligatoire pour les comptes DRH et Proviseur. Pour les autres profils, aucune sélection donne accès à toutes les écoles.' : 'Selection is required for DRH and Principal accounts. For other profiles, no selection grants access to every school.'}</small>
            </fieldset>}
            <label className="checkbox-field"><input name="active" type="checkbox" defaultChecked={editingUser?.active ?? true} /><span>{t('active')}</span></label>
            {accountError && <p className="login-error" role="alert">{accountError}</p>}
            <div className="dialog-actions"><button className="secondary-button" type="button" onClick={() => setAccountModal(null)}>{t('cancel')}</button><button className="primary-button" type="submit" disabled={savingAccount}>{savingAccount ? t('loading') : editingUser ? t('save') : t('create')}</button></div>
          </form>
      </Modal>}

      {accountDeleteTarget && <Modal onClose={() => setAccountDeleteTarget(null)} role="alertdialog" labelledBy="delete-dialog-title" className="dialog-panel confirm-dialog">
        <div className="dialog-heading"><span className="dialog-icon dialog-danger"><Trash2 size={18} /></span><div><h2 id="delete-dialog-title">{t('confirmDelete')}</h2><p>{accountDeleteTarget.name} · @{accountDeleteTarget.username}</p></div><button className="icon-button dialog-close" type="button" aria-label={t('close')} onClick={() => setAccountDeleteTarget(null)}><X size={18} /></button></div><p className="delete-warning">{t('deleteWarning')}</p>{accountActionError && <p className="login-error" role="alert">{accountActionError}</p>}<div className="dialog-actions"><button className="secondary-button" type="button" onClick={() => setAccountDeleteTarget(null)}>{t('cancel')}</button><button className="danger-button" type="button" onClick={deleteAccount}>{t('delete')}</button></div>
      </Modal>}

      {accountResetTarget && <Modal onClose={() => setAccountResetTarget(null)} closable={!resettingAccountPassword} role="alertdialog" labelledBy="reset-password-dialog-title" className="dialog-panel confirm-dialog">
        <div className="dialog-heading"><span className="dialog-icon"><KeyRound size={18} /></span><div><h2 id="reset-password-dialog-title">{language === 'fr' ? 'Réinitialiser le mot de passe ?' : 'Reset password?'}</h2><p>{accountResetTarget.name} · @{accountResetTarget.username}</p></div><button className="icon-button dialog-close" type="button" aria-label={t('close')} disabled={resettingAccountPassword} onClick={() => setAccountResetTarget(null)}><X size={18} /></button></div>
        <p className="delete-warning">{language === 'fr' ? 'Son mot de passe actuel ne fonctionnera plus. Un mot de passe provisoire sera affiché une seule fois.' : 'Their current password will stop working. A temporary password will be shown once.'}</p>
        {accountActionError && <p className="login-error" role="alert">{accountActionError}</p>}
        <div className="dialog-actions"><button className="secondary-button" type="button" disabled={resettingAccountPassword} onClick={() => setAccountResetTarget(null)}>{t('cancel')}</button><button className="primary-button" type="button" disabled={resettingAccountPassword} onClick={confirmResetPassword}>{resettingAccountPassword ? t('loading') : language === 'fr' ? 'Réinitialiser le mot de passe' : 'Reset password'}</button></div>
      </Modal>}

      {switchModalOpen && <Modal onClose={() => setSwitchModalOpen(false)} labelledBy="switch-dialog-title" className="dialog-panel switch-dialog">
        <div className="dialog-heading"><span className="dialog-icon"><UsersRound size={18} /></span><div><h2 id="switch-dialog-title">{t('switchTitle')}</h2><p>{t('switchSubtitle')}</p></div><button className="icon-button dialog-close" type="button" aria-label={t('close')} onClick={() => setSwitchModalOpen(false)}><X size={18} /></button></div><form className="account-form dialog-form" onSubmit={switchAccount}><label><span>{t('username')}</span><input name="username" defaultValue={authUser.username} autoComplete="username" required /></label><PasswordField label={t('password')} autoComplete="current-password" required autoFocus lang={language} />{switchSchools.length > 0 && <label><span>{language === 'fr' ? 'Votre école' : 'Your school'}</span><select name="school" required defaultValue=""><option value="" disabled>{language === 'fr' ? 'Choisir l’école…' : 'Choose school…'}</option>{switchSchools.map((code) => <option key={code} value={code}>{code}</option>)}</select></label>}{accountActionError && <p className="login-error" role="alert">{accountActionError}</p>}<div className="dialog-actions"><button className="secondary-button" type="button" onClick={() => setSwitchModalOpen(false)}>{t('cancel')}</button><button className="primary-button" type="submit" disabled={switchingAccount}>{switchingAccount ? t('loggingIn') : t('switchAccount')}</button></div></form>
      </Modal>}
    </>
  }

  if (authChecking) {
    return <div className="auth-loading" role="status"><span className="brand-mark"><BookOpenCheck size={20} /></span><strong>TABULAR</strong><span>Vérification de la session…</span></div>
  }

  if (!authUser) {
    return (
      <main className="login-screen relative isolate grid min-h-screen overflow-hidden bg-[#f7f8f6] lg:grid-cols-[1.05fr_.95fr]">
        <section className="login-brand-panel relative flex min-h-0 flex-col overflow-hidden bg-[#102a24] px-6 py-6 text-white sm:px-10 lg:min-h-screen lg:px-[clamp(2rem,6vw,6rem)] lg:py-10">
          <div className="pointer-events-none absolute -right-32 top-20 h-96 w-96 rounded-full border border-white/10" />
          <div className="pointer-events-none absolute -right-16 top-36 h-64 w-64 rounded-full border border-white/10" />
          <div className="pointer-events-none absolute -bottom-48 -left-24 h-96 w-96 rounded-full bg-emerald-300/10 blur-3xl" />
          <div className="login-brand relative z-10 flex items-center gap-3">
            <span className="brand-mark grid h-12 w-12 place-items-center rounded-2xl bg-[#c7e879] text-[#173b35] shadow-lg shadow-black/10"><BookOpenCheck size={23} /></span>
            <span><strong className="block text-lg font-extrabold tracking-[.14em] text-white">TABULAR</strong><small className="mt-1.5 block text-[9px] font-bold tracking-[.2em] text-emerald-100/70">ESPACE RESSOURCES HUMAINES</small></span>
          </div>
          <div className="login-editorial relative z-10 my-auto hidden max-w-xl py-14 lg:block">
            <span className="eyebrow inline-flex items-center gap-2 rounded-full border border-emerald-200/20 bg-white/5 px-3 py-2 text-[10px] font-bold tracking-[.18em] text-[#c7e879]"><span className="h-1.5 w-1.5 rounded-full bg-[#c7e879]" />PORTAIL DU PERSONNEL</span>
            <h1 className="mt-7 max-w-lg text-5xl font-semibold leading-[1.12] tracking-[-.045em] text-[#f5f7f2]">La vie de l’école,<br /><span className="text-[#c7e879]">bien coordonnée.</span></h1>
            <p className="mt-5 max-w-sm text-base leading-7 text-emerald-50/70">Un espace de travail sécurisé pour le suivi des équipes, des présences et de l’activité de votre établissement.</p>
            <div className="mt-12 max-w-md rounded-2xl border border-white/10 bg-white/[.06] p-5 shadow-2xl shadow-black/10 backdrop-blur-sm">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-white/85">Votre espace de gestion</span>
                <span className="rounded-full bg-emerald-300/10 px-2.5 py-1 text-[9px] font-bold tracking-wide text-emerald-200">SÉCURISÉ</span>
              </div>
              <div className="mt-5 grid grid-cols-3 gap-3">
                {[['01', 'Équipes'], ['02', 'Présences'], ['03', 'Rapports']].map(([number, label]) => (
                  <div key={number} className="rounded-xl border border-white/[.07] bg-black/10 px-3 py-3">
                    <span className="block text-[10px] font-bold text-[#c7e879]">{number}</span>
                    <span className="mt-1 block text-[11px] font-medium text-white/75">{label}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <span className="login-footer relative z-10 hidden items-center gap-2 text-[11px] text-emerald-50/55 lg:flex">NCIL <i className="h-1 w-1 rounded-full bg-[#c7e879]" /> Gestion des collaborateurs</span>
        </section>
        <section className="login-form-panel grid min-h-[calc(100vh-5rem)] place-items-center bg-[radial-gradient(ellipse_at_top_right,_#eef4e9,_transparent_42%),linear-gradient(135deg,_#fbfcfa,_#f5f7f3)] px-5 py-8 sm:px-8 lg:min-h-screen lg:px-12">
          {forgot ? (
            <div className="w-full max-w-md rounded-3xl border border-[#e5ebe6] bg-white p-6 shadow-[0_24px_70px_rgba(25,49,37,.09)] sm:p-9">
              <ForgotPassword
                fr={language === 'fr'}
                initialUsername={forgot.username}
                onBack={() => setForgot(null)}
                onUseCode={({ username, code }) => { setLoginPrefill((current) => ({ key: current.key + 1, username, code })); setForgot(null) }}
              />
            </div>
          ) : (
          <form className="login-form w-full max-w-md rounded-3xl border border-[#e5ebe6] bg-white p-6 shadow-[0_24px_70px_rgba(25,49,37,.09)] sm:p-9" onSubmit={loginUser} key={loginPrefill.key}>
            <div className="login-language mb-8 flex self-end rounded-xl border border-[#e5ebe6] bg-[#f8faf8] p-1"><button type="button" className={language === 'fr' ? 'language-active' : ''} aria-pressed={language === 'fr'} onClick={() => setLanguage('fr')}>FR</button><button type="button" className={language === 'en' ? 'language-active' : ''} aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>EN</button></div>
            <span className="login-lock mb-5 grid h-12 w-12 place-items-center rounded-2xl bg-[#edf5e9] text-[#28634f]"><LockKeyhole size={21} /></span>
            <span className="eyebrow text-[10px] font-bold tracking-[.17em] text-[#39775a]">{t('secureAccess')}</span>
            <h2 className="mb-2 mt-2 text-3xl font-bold tracking-[-.035em] text-[#1d3329]">{t('login')}</h2>
            <p className="mb-7 text-sm leading-6 text-[#77837d]">{language === 'fr' ? 'Connectez-vous avec les identifiants remis par l’administration de votre établissement.' : 'Sign in with the credentials provided by your school administrator.'}</p>
            <label className="login-field mb-5 block"><span>{t('username')}</span><input className="h-12! rounded-xl! border-[#dbe5df]! px-4! text-sm! shadow-sm! focus:border-emerald-600! focus:outline-none! focus:ring-4! focus:ring-emerald-100!" name="username" autoComplete="username" required autoFocus defaultValue={loginPrefill.username} /></label>
            <PasswordField className="login-field mb-5 block" inputClassName="h-12! rounded-xl! border-[#dbe5df]! px-4! text-sm! shadow-sm! focus:border-emerald-600! focus:outline-none! focus:ring-4! focus:ring-emerald-100!" label={language === 'fr' ? 'Mot de passe' : 'Password'} autoComplete="current-password" required lang={language} defaultValue={loginPrefill.code} />
            {loginSchools.length > 0 && (
              <label className="login-field mb-5 block"><span>{language === 'fr' ? 'Votre école' : 'Your school'}</span>
                <select className="h-12! w-full rounded-xl! border border-[#dbe5df] bg-white px-4 text-sm shadow-sm focus:border-emerald-600 focus:outline-none focus:ring-4 focus:ring-emerald-100" name="school" required defaultValue="">
                  <option value="" disabled>{language === 'fr' ? 'Choisir l’école…' : 'Choose school…'}</option>
                  {loginSchools.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
              </label>
            )}
            <div className="login-help-links">
              <button type="button" className="link-button" onClick={(event) => setForgot({ username: event.currentTarget.form?.elements.username.value || '' })}>{language === 'fr' ? 'Mot de passe oublié ?' : 'Forgot password?'}</button>
              {readResetToken() && <button type="button" className="link-button" onClick={() => setForgot({ username: '' })}>{language === 'fr' ? 'Consulter ma demande au Fondateur' : 'Check my request'}</button>}
            </div>
            {authError && <p className="login-error" role="alert">{authError}</p>}
            <button className="login-submit mt-7! h-12! rounded-xl! bg-[#28634f]! px-5! text-sm! font-bold! shadow-lg! shadow-emerald-900/15! transition! hover:-translate-y-0.5! hover:bg-[#1e523f]! hover:shadow-xl! disabled:translate-y-0!" type="submit" disabled={loggingIn}>{loggingIn ? t('loggingIn') : t('signIn')}<span className="grid h-8 w-8 place-items-center rounded-lg bg-white/10"><ArrowUpRight size={17} /></span></button>
            <span className="login-security mt-6! text-[11px]!"><ShieldCheck size={15} />{language === 'fr' ? 'Connexion protégée · accès selon votre fonction' : 'Protected sign-in · access based on your role'}</span>
          </form>
          )}
        </section>
      </main>
    )
  }

  if (authUser.mustChangePassword) {
    return <>
      <ForcedPasswordScreen fr={language === 'fr'} user={authUser} onLogout={logoutUser} onDone={(user) => { setAuthUser(user); notifySuccess(language === 'fr' ? 'Mot de passe enregistré : bienvenue !' : 'Password saved.') }} />
      <Toaster fr={language === 'fr'} />
    </>
  }

  return (
    <div className={`app-shell theme-${currentRole.theme}`}>
      <div className={`sidebar-backdrop ${menuOpen ? 'is-visible' : ''}`} aria-hidden="true" onClick={() => setMenuOpen(false)} />
      <aside id="app-sidebar" className={`sidebar ${menuOpen ? 'sidebar-open' : ''}`} aria-label={language === 'fr' ? 'Menu principal' : 'Main menu'}>
        <button className="icon-button sidebar-close" type="button" aria-label={language === 'fr' ? 'Fermer le menu' : 'Close menu'} onClick={() => setMenuOpen(false)}><X size={18} /></button>
        <a className="brand brand-school" href="#accueil" onClick={(event) => { event.preventDefault(); navigateTo('overview') }}><span className="brand-mark"><BookOpenCheck size={17} /></span><span><strong>TABULAR</strong><small>ESPACE GESTIONS</small></span></a>
        <div className="sidebar-profile">
          <span className="avatar sidebar-avatar" aria-hidden="true">{currentRole.initials}</span>
          <span className="profile-meta"><strong>{authUser.name}</strong><small>{authUser.email || `@${authUser.username}`}</small><small className="sidebar-profile-role">{currentRole.name === 'Collaborateur' ? t('roleCollaborator') : currentRole.name}</small></span>
        </div>
        <nav className="main-nav" aria-label="Navigation principale">{accessibleNavigation.map((item) => { const Icon = item.icon; return <button className={`nav-link ${activeView === item.id ? 'nav-link-active' : ''}`} key={item.id} type="button" title={item.label} aria-label={item.label} aria-current={activeView === item.id ? 'page' : undefined} onClick={() => navigateTo(item.id)}><span className="nav-icon" style={{ '--nav-color': item.color }}><Icon size={18} /></span><span>{item.label}</span>{item.id === 'accounts' && resetPending > 0 && <span className="nav-badge" title={language === 'fr' ? 'Demandes de mot de passe en attente' : 'Pending password requests'}>{resetPending}</span>}</button> })}</nav>
        <div className="sidebar-bottom">
          <button className="sidebar-action" type="button" onClick={() => setPasswordOpen(true)} title={language === 'fr' ? 'Changer mon mot de passe' : 'Change my password'} aria-label={language === 'fr' ? 'Changer mon mot de passe' : 'Change my password'}><KeyRound size={16} /><span>{language === 'fr' ? 'Mot de passe' : 'Password'}</span></button>
          <button className="sidebar-action" type="button" onClick={logoutUser} title={t('logout')} aria-label={t('logout')}><LogOut size={16} /><span>{t('logout')}</span></button>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <button className="icon-button menu-toggle" type="button" aria-label={language === 'fr' ? 'Ouvrir le menu' : 'Open menu'} aria-expanded={menuOpen} aria-controls="app-sidebar" onClick={() => setMenuOpen(true)}><Menu size={20} /></button>
          <strong className="topbar-title">{currentTitle[0]}</strong>
          <div className="top-actions">
            {authUser.role !== 'Collaborateur' && (
              <label className="topbar-month" title={language === 'fr' ? 'Mois analysé dans tous les modules' : 'Month analyzed in every module'}>
                <CalendarDays size={14} aria-hidden="true" />
                <MonthSelect value={globalMonth} months={globalMonthChoices} fr={language === 'fr'} ariaLabel={language === 'fr' ? 'Mois global' : 'Global month'}
                  onChange={(value) => { setGlobalMonth(value); setIrregularityMonth('') }} />
              </label>
            )}
            {authUser.role !== 'Collaborateur' && (
              <label className="topbar-month topbar-category" title={language === 'fr' ? 'Catégorie de départ dans les modules' : 'Starting category for each module'}>
                <UsersRound size={14} aria-hidden="true" />
                <select value={personnelType} onChange={(event) => changePersonnelType(event.target.value)} aria-label={language === 'fr' ? 'Catégorie globale' : 'Global category'}>
                  {personnelTypesForSchool(school).map(({ value }) => <option key={value} value={value}>{personnelTypeLabel(value, language === 'fr')}</option>)}
                </select>
              </label>
            )}
            <span className="role-badge">{currentRole.name === 'Collaborateur' ? t('roleCollaborator') : currentRole.name}</span>
            {authUser.role !== 'Collaborateur' && (
              <label className="topbar-school" title={language === 'fr' ? 'École affichée dans tous les modules' : 'School shown in every module'}>
                <span className="sr-only">{language === 'fr' ? 'École' : 'School'}</span>
                <select value={school} onChange={(event) => changeSchool(event.target.value)} aria-label={language === 'fr' ? 'École' : 'School'}>
                  {!school && <option value="">{language === 'fr' ? 'Choisir l’école…' : 'Choose school…'}</option>}
                  {(departments.length ? departments : (authUser.schools ?? ['NCBS', 'NCIL', 'NCIIBS', 'NCILII']).map((code) => ({ code }))).map((item) => <option key={item.code} value={item.code}>{item.code}</option>)}
                </select>
              </label>
            )}
            <div className="language-switch" role="group" aria-label={language === 'fr' ? 'Choisir la langue' : 'Choose language'}>
              <button className={language === 'fr' ? 'language-active' : ''} type="button" aria-pressed={language === 'fr'} onClick={() => setLanguage('fr')}>FR</button>
              <button className={language === 'en' ? 'language-active' : ''} type="button" aria-pressed={language === 'en'} onClick={() => setLanguage('en')}>EN</button>
            </div>
            <button className="account-switch-trigger" type="button" title={t('switchAccount')} onClick={() => { setAccountActionError(''); setSwitchModalOpen(true) }}><UsersRound size={15} />{t('switchAccount')}</button>
            {currentRole.actions.includes('manage_accounts') && <button className="admin-shortcut" type="button" onClick={() => setActiveView('accounts')}>{t('manageAccounts')}<ArrowUpRight size={13} /></button>}
          </div>
        </header>
        <div className="page-content">
          <div className="page-heading"><div><div className="page-breadcrumb">{activeGroup && <><button type="button" className="page-breadcrumb-parent" onClick={() => navigateTo(activeGroup.target)}>{activeGroup.label}</button><ChevronRight size={22} aria-hidden="true" /></>}<h1>{currentTitle[0]}</h1></div><p>{currentTitle[1]}</p></div><div className="page-heading-actions">{/* Recherche globale masquee : elle ouvrait l'annuaire (module Collaborateurs vide). */}<button className="date-button" type="button" aria-label={todayLong}><CalendarDays size={15} />{todayShort}<ChevronDown size={14} /></button></div></div>
          <div className="role-context"><span className="role-context-icon"><ShieldCheck size={16} /></span><span><strong>{currentRole.access}</strong><small>{language === 'fr' ? (authUser.role === 'Fondateur' ? 'Accès complet aux espaces, au personnel, aux pointages et à la gestion des rôles.' : authUser.role === 'DRH' ? 'Gestion du personnel, des pointages et des rapports RH.' : authUser.role === 'Proviseur' ? 'Consultation de l’équipe pédagogique et des présences.' : authUser.role === 'Admin' ? 'Gestion des comptes et configuration via l’administration système.' : authUser.role === 'Collaborateur' ? 'Accès à votre espace personnel.' : 'Suivi quotidien des présences et retards de la vie scolaire.') : (authUser.role === 'Fondateur' ? 'Full access to staff, attendance, reports and role management.' : authUser.role === 'DRH' ? 'Manage staff, attendance imports and HR reports.' : authUser.role === 'Proviseur' ? 'View teaching staff and attendance records.' : authUser.role === 'Admin' ? 'Manage portal accounts and system settings.' : authUser.role === 'Collaborateur' ? 'Access your personal workspace.' : 'Review daily attendance and late arrivals.')}</small></span>{currentRole.actions.includes('manage_accounts') && <button className="admin-context-link" type="button" onClick={() => setActiveView('accounts')}>{t('manageAccounts')} <ArrowUpRight size={14} /></button>}</div>
          <Suspense fallback={<ModuleLoading />}>
          {activeView === 'overview' && (authUser.role === 'Collaborateur' ? <section className="panel own-profile-panel"><span className="own-profile-icon"><UsersRound size={20} /></span><div><span className="eyebrow">{t('ownSpace')}</span><h2>{language === 'fr' ? `Bienvenue, ${authUser.name}` : `Welcome, ${authUser.name}`}</h2><p>{t('viewOwn')}</p><dl><div><dt>{t('username')}</dt><dd>{authUser.username}</dd></div><div><dt>{t('profile')}</dt><dd>{t('roleCollaborator')}</dd></div></dl></div></section> : renderOverview())}
          {activeView === 'collaborators' && renderCollaborators()}
          {activeView === 'video' && renderVideoAssistance()}
          {activeView === 'attendance' && renderAttendance()}
          {activeView === 'timetable' && renderTimetable()}
          {activeView === 'irregularities' && renderIrregularities()}
          {activeView === 'punctuality' && renderPunctuality()}
          {activeView === 'salary' && renderSalary()}
          {activeView === 'bonuses' && renderBonuses()}
          {activeView === 'reports' && renderReports()}
          {activeView === 'followup' && renderFollowUp()}
          {activeView === 'access' && renderAccess()}
          {activeView === 'accounts' && renderAccounts()}
          </Suspense>
          {authError && <p className="app-error" role="alert">{authError}</p>}
          <footer className="page-footer"><span>TABULAR <i /> Espace RH</span><span>{schoolYearLabel(schoolYearOf(currentMonth()), language === 'fr')}</span></footer>
        </div>
      </main>
      {renderAccountDialogs()}
      {passwordOpen && <ChangePasswordDialog fr={language === 'fr'} username={authUser.username} onClose={() => setPasswordOpen(false)} onDone={(user) => { setAuthUser(user); setPasswordOpen(false); notifySuccess(language === 'fr' ? 'Mot de passe changé. Vos autres sessions ont été déconnectées.' : 'Password changed.') }} />}
      {temporaryPassword && <TemporaryPasswordDialog fr={language === 'fr'} account={temporaryPassword.account} password={temporaryPassword.password} onClose={() => setTemporaryPassword(null)} />}
      <Toaster fr={language === 'fr'} />
    </div>
  )
}

export default App
