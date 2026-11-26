"""Fiche de paie individuelle : pointages jour par jour et calcul du salaire."""
from datetime import date
from decimal import Decimal

from accounts.models import MonthlySalary, StaffPayrollRate

from .helpers import ApiTestCase, month_row


class SalarySheetTests(ApiTestCase):
    def setUp(self):
        super().setUp()
        self.login_as('DRH')
        self.vacataire = self.make_staff('V-01', 'NGANTCHA ALAIN')
        self.permanent = self.make_staff('P-01', 'Permanent Test', employment_type='permanent')
        self.import_month([month_row('V-01', 'NGANTCHA ALAIN', {
            '2026-10-05': '07:20\n12:00',
            '2026-10-12': '07:20\n12:00',
            '2026-10-19': '07:20\n12:00',
        })])
        StaffPayrollRate.objects.create(staff=self.vacataire, effective_from=date(2026, 10, 1), amount=Decimal('1800'))

    def sheet(self, code='V-01', months='2026-10'):
        return self.client.get(f'/api/rh/salary/sheet/?department=NCIL&staffCode={code}&months={months}')

    def test_vacataire_jours_pointages_et_calcul_heures_x_taux(self):
        response = self.sheet()
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data['staff']['hourly'])
        month = data['months'][0]
        self.assertEqual(len(month['days']), 31)
        monday = next(day for day in month['days'] if day['date'] == '2026-10-05')
        self.assertEqual(monday['scans'], ['07:20', '12:00'])
        self.assertEqual((monday['lessons'], monday['paidHours']), (1, 1))
        self.assertEqual(month['totals']['paidHours'], 3)
        self.assertEqual(month['formula'], {'type': 'hourly', 'hours': 3, 'rate': '1800.00'})
        self.assertEqual(month['amount'], '5400.00')
        # Même résultat que le tableau du module Salaire.
        row = next(item for item in self.client.get('/api/rh/salary/?department=NCIL&month=2026-10').json()['rows']
                   if item['code'] == 'V-01')
        self.assertEqual(row['calculation']['amount'], month['amount'])

    def test_plusieurs_mois_et_total(self):
        data = self.sheet(months='2026-11,2026-10').json()
        self.assertEqual([item['month'] for item in data['months']], ['2026-10', '2026-11'])
        self.assertFalse(data['months'][1]['attendanceAvailable'])
        self.assertEqual(data['total']['amount'], '5400.00')
        self.assertEqual(data['total']['paidHours'], 3)

    def test_permanent_salaire_fixe(self):
        MonthlySalary.objects.create(staff=self.permanent, month='2026-10', amount=Decimal('325000'))
        data = self.sheet('P-01').json()
        self.assertFalse(data['staff']['hourly'])
        self.assertEqual(data['months'][0]['formula']['type'], 'fixed')
        self.assertEqual(data['months'][0]['amount'], '325000.00')

    def test_parametres_invalides(self):
        self.assertEqual(self.sheet(months='').status_code, 400)
        self.assertEqual(self.sheet(months='2026-13').status_code, 400)
        self.assertEqual(self.sheet(months=','.join(f'2025-{m:02d}' for m in range(1, 13)) + ',2026-01').status_code, 400)
        self.assertEqual(self.sheet(code='INCONNU').status_code, 404)
