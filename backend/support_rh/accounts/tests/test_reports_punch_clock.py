"""Rapports lus dans la pointeuse (décision du 2026-12-01).

« Jamais venu » = personne de la liste ACTUELLE de la pointeuse (relevé du
mois le plus récent) sans aucun pointage sur les mois choisis ; la pointeuse
NCSS est relue avant le rapport.
"""
import json
from datetime import date
from unittest import mock

from accounts import observation_views
from accounts.models import WeeklyImport
from accounts.ncss_import import NcssSyncError

from .helpers import ApiTestCase


def person(code, name, scans_by_date=None):
    return {'code': code, 'name': name,
            'days': [{'date': day, 'scans': scans} for day, scans in (scans_by_date or {}).items()]}


class CurrentRosterTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        user = self.login_as('DRH')
        school = self.school('NCBS')
        self.make_staff('A-1', 'Agent Pointe', school='NCBS', personnel_type='administration')
        self.make_staff('A-2', 'Agent Absent', school='NCBS', personnel_type='administration')
        self.make_staff('A-3', 'Agent Parti', school='NCBS', personnel_type='administration')
        self.make_staff('A-4', 'Agent Nouveau', school='NCBS', personnel_type='administration')
        for month, rows in (
            ('2026-10', [person('A-1', 'Agent Pointe', {'2026-10-05': ['07:30', '15:00']}), person('A-2', 'Agent Absent'), person('A-3', 'Agent Parti')]),
            # Liste actuelle (mois en cours) : A-3 retiré, A-4 ajouté.
            ('2026-11', [person('A-1', 'Agent Pointe'), person('A-2', 'Agent Absent'), person('A-4', 'Agent Nouveau')]),
        ):
            WeeklyImport.objects.create(school=school, personnel_type='administration', month=month,
                                        week_start=date.fromisoformat(f'{month}-01'), status='active', rows=rows,
                                        imported_by=user)

    def staff(self, query):
        data = self.client.get(f'/api/rh/reports/observations/?school=NCBS&personnelType=administration&{query}').json()
        return data, {item['staffCode']: item for item in data['staff']}

    def never(self, query):
        _, staff = self.staff(query)
        return sorted(code for code, item in staff.items() if item['inCurrentRoster'] and not item['hasPunch'])

    def test_jamais_venu_seulement_dans_la_liste_actuelle(self):
        self.assertEqual(self.never('month=2026-10'), ['A-2', 'A-4'])
        self.assertEqual(self.never('months=2026-10,2026-11'), ['A-2', 'A-4'])
        # Novembre seul : A-1 n'a pas pointé en novembre.
        self.assertEqual(self.never('month=2026-11'), ['A-1', 'A-2', 'A-4'])
        data, staff = self.staff('month=2026-10')
        self.assertFalse(staff['A-3']['inCurrentRoster'])
        self.assertEqual((data['roster']['month'], data['roster']['count']), ('2026-11', 3))

    def test_mois_sans_releve_toute_la_liste_actuelle(self):
        self.assertEqual(self.never('month=2026-09'), ['A-1', 'A-2', 'A-4'])


class PunchClockRefreshTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')

    def refresh(self, months):
        return self.api('post', '/api/rh/reports/punch-clock/refresh/', {'months': months})

    def test_relit_les_mois_choisis_et_le_mois_en_cours(self):
        with mock.patch.object(observation_views, 'current_month', return_value='2026-12'), \
                mock.patch.object(observation_views, 'sync_ncss', return_value={'rowsImported': 176}) as sync:
            response = self.refresh(['2026-11', '2026-10'])
        self.assertEqual(response.status_code, 200)
        self.assertEqual([call.args[0] for call in sync.call_args_list], ['2026-10', '2026-11', '2026-12'])
        self.assertTrue(all(item['ok'] for item in response.json()['months']))

    def test_echec_partiel_et_total(self):
        def fake(month, user):
            if month == '2026-12':
                raise NcssSyncError('Le mois 2026-12 est absent de la liste des mois NCSS.')
            return {'rowsImported': 10}
        with mock.patch.object(observation_views, 'current_month', return_value='2026-12'), \
                mock.patch.object(observation_views, 'sync_ncss', side_effect=fake):
            partial = self.refresh(['2026-11'])
        self.assertEqual(partial.status_code, 200)
        self.assertEqual([item['ok'] for item in partial.json()['months']], [True, False])
        with mock.patch.object(observation_views, 'sync_ncss', side_effect=NcssSyncError('NCSS injoignable')):
            self.assertEqual(self.refresh(['2026-11']).status_code, 502)

    def test_validation(self):
        self.assertEqual(self.refresh('2026-11').status_code, 400)
        self.assertEqual(self.refresh(['2026-13']).status_code, 400)
        self.assertEqual(self.api('post', '/api/rh/reports/punch-clock/refresh/', json.dumps([])).status_code, 400)


class ReportMonthsTests(ApiTestCase):
    """Sélecteur de mois global : tous les mois, sans limite (12+ ans d'utilisation)."""

    def test_tous_les_mois_sans_limite(self):
        user = self.login_as('DRH')
        school = self.school('NCBS')
        months = [f'{year}-{number:02d}' for year in range(2026, 2039) for number in range(1, 13)]
        WeeklyImport.objects.bulk_create([
            WeeklyImport(school=school, personnel_type='administration', month=month, status='active', rows=[],
                         week_start=date.fromisoformat(f'{month}-01'), imported_by=user)
            for month in months
        ])
        data = self.client.get('/api/rh/months/').json()
        self.assertEqual(len(data['months']), len(months))
        self.assertEqual((data['months'][0], data['months'][-1]), ('2038-12', '2026-01'))
        self.assertEqual(self.client.get('/api/rh/months/?school=NCIL').json()['months'], [])


class NcssRosterDeactivationTests(ApiTestCase):
    """Synchronisation du mois en cours : une personne absente de la pointeuse
    pour son école et sa catégorie devient inactive (2026-12-01)."""

    def record(self, code, name, month):
        return {'school': 'NCILII', 'schoolName': 'NCILII', 'department': 'Administration', 'departmentId': '77',
                'personnelType': 'administration', 'code': code, 'name': name, 'days': {f'{month}-01': ['07:30', '15:00']},
                'monthDataId': '1'}

    def test_absent_de_la_pointeuse_actuelle_desactive(self):
        from accounts.models import Staff
        from accounts.ncss_import import import_records

        user = self.login_as('Fondateur')
        staying = self.make_staff('NII-10', 'Agent Reste', school='NCILII', personnel_type='administration')
        gone = self.make_staff('NII-49', 'WABO FOTSO Aymeric', school='NCILII', personnel_type='administration')
        other = self.make_staff('NII-11', 'Enseignant', school='NCILII')  # autre catégorie : intouché
        with mock.patch('accounts.ncss_import.current_month', return_value='2026-12'):
            # Mois passé : personne n'est désactivé.
            import_records([self.record('NII-10', 'Agent Reste', '2026-11')], '2026-11', '1', user, 'NCSS.json')
            gone.refresh_from_db()
            self.assertTrue(gone.is_active)
            result = import_records([self.record('NII-10', 'Agent Reste', '2026-12')], '2026-12', '1', user, 'NCSS.json')
        self.assertEqual(result['deactivatedStaff'], ['NCILII · NII-49 · WABO FOTSO Aymeric'])
        self.assertEqual(
            dict(Staff.objects.filter(pk__in=[staying.pk, gone.pk, other.pk]).values_list('staff_code', 'is_active')),
            {'NII-10': True, 'NII-49': False, 'NII-11': True},
        )
