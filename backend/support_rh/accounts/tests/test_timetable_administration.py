"""EDT des collaborateurs : les agents administratifs qui y figurent en sont retirés."""
from unittest.mock import patch

from django.test import TestCase

from accounts import attendance_analysis as aa
from accounts.models import School, Staff

INDEX = {
    'lukong steph': {'lundi': [{'time': '7:30 - 8:15', 'subject': 'ENG', 'class': '1A'}]},
    'tang': {'mardi': [{'time': '8:15 - 9:00', 'subject': 'MATHS', 'class': '2A'}]},
    'ngantcha alain': {'lundi': [{'time': '7:30 - 8:15', 'subject': 'MATHS', 'class': '1B'}]},
}


class AdministrationInTimetableTests(TestCase):
    def setUp(self):
        self.school, _ = School.objects.get_or_create(code='NCIL', defaults={'name': 'NCIL'})
        Staff.objects.create(school=self.school, staff_code='A-1', name='LUKONG STEPHEN LOWEH', personnel_type='administration')
        Staff.objects.create(school=self.school, staff_code='A-2', name='TANG TANG Elie', personnel_type='administration')
        Staff.objects.create(school=self.school, staff_code='C-1', name='TANG Paul', personnel_type='collaborator')
        Staff.objects.create(school=self.school, staff_code='C-2', name='NGANTCHA ALAIN', personnel_type='collaborator')

    def build(self, personnel_type='collaborator', school='NCIL'):
        with patch.object(aa, '_read_timetable_index', return_value=dict(INDEX)):
            return aa.build_timetable_index(school, personnel_type)

    def test_agent_administratif_retire_des_collaborateurs(self):
        index = self.build()
        self.assertNotIn('lukong steph', index)
        self.assertIn('ngantcha alain', index)

    def test_nom_partage_avec_un_collaborateur_conserve(self):
        self.assertIn('tang', self.build())

    def test_autres_ecoles_et_categories_inchangees(self):
        self.assertIn('lukong steph', self.build(school='NCILII'))
        self.assertIn('lukong steph', self.build(personnel_type='administration'))

    def test_agent_inactif_ignore(self):
        Staff.objects.filter(staff_code='A-1').update(is_active=False)
        self.assertIn('lukong steph', self.build())
