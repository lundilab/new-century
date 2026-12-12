from django.contrib.auth.models import User
from django.core.management import call_command
from django.test import TestCase

from accounts.models import NcssDepartment, NcssPunch, Staff


class SeedDemoDataCommandTests(TestCase):
    def run_command(self):
        from io import StringIO

        output = StringIO()
        call_command('seed_demo_data', stdout=output)
        return output.getvalue()

    def test_creates_only_synthetic_records_and_is_idempotent(self):
        first_output = self.run_command()

        self.assertIn('2 collaborateur(s) et 6 pointage(s) créés', first_output)
        self.assertEqual(
            list(Staff.objects.order_by('staff_code').values_list('staff_code', 'name')),
            [
                ('DEMO-NCIL-001', 'Demo Teacher One'),
                ('DEMO-NCIL-002', 'Demo Teacher Two'),
            ],
        )
        self.assertEqual(NcssDepartment.objects.count(), 1)
        self.assertEqual(NcssPunch.objects.count(), 6)
        self.assertEqual(User.objects.count(), 0)

        second_output = self.run_command()

        self.assertIn('0 collaborateur(s) et 0 pointage(s) créés', second_output)
        self.assertEqual(Staff.objects.count(), 2)
        self.assertEqual(NcssPunch.objects.count(), 6)
