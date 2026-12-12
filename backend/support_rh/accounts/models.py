from datetime import date, time

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models


class School(models.Model):
    """École canonique : NCBS, NCIIBS, NCILII ou NCIL.

    Remplace Department. Les lignes existantes sont migrees
    (Department -> School, code conserve).
    """

    code = models.CharField(max_length=20, unique=True)
    name = models.CharField(max_length=120)
    source_system = models.CharField(max_length=20, blank=True)
    language = models.CharField(max_length=20, blank=True)
    level = models.CharField(max_length=20, blank=True)
    salary_deduction_enabled = models.BooleanField(default=False)
    salary_prorata_enabled = models.BooleanField(default=True)
    salary_arrears_enabled = models.BooleanField(default=True)
    salary_absence_divisor = models.PositiveIntegerField(null=True, blank=True)
    salary_absence_divisors = models.JSONField(default=dict, blank=True)

    class Meta:
        ordering = ['code']

    def __str__(self):
        return f'{self.code} - {self.name}'


# Alias de compatibilite : l'ancien nom Department pointe vers School.
Department = School


class UserSchool(models.Model):
    """Rattachement d'un utilisateur a une ou plusieurs ecoles.

    Fondateur : voit tout (aucune ligne requise).
    DRH / Proviseur : ne voient que leurs ecoles.
    """

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='schools_link')
    school = models.ForeignKey(School, on_delete=models.CASCADE, related_name='users_link')

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['user', 'school'], name='uniq_user_school'),
        ]

    def __str__(self):
        return f'{self.user} -> {self.school.code}'


EMPLOYMENT_CHOICES = [
    ('permanent', 'Permanent'),
    ('vacataire', 'Vacataire'),
]

PERSONNEL_TYPE_CHOICES = [
    ('collaborator', 'Collaborateur'),
    ('aide', 'Aide'),
    ('administration', 'Administration'),
    ('driver', 'Personnel chauffeur'),
    ('cleaning', 'Service d’entretien'),
]


class Staff(models.Model):
    """Collaborateur : staff_code unique, rattache a une ecole."""

    staff_code = models.CharField(max_length=80, unique=True)
    name = models.CharField(max_length=180)
    school = models.ForeignKey(School, on_delete=models.PROTECT, related_name='staff')
    ncss_department = models.ForeignKey(
        'NcssDepartment', null=True, blank=True, on_delete=models.SET_NULL, related_name='staff',
    )
    class_name = models.CharField(max_length=100, blank=True)
    subject = models.CharField(max_length=120, blank=True)
    personnel_type = models.CharField(max_length=20, choices=PERSONNEL_TYPE_CHOICES, default='collaborator')
    is_active = models.BooleanField(default=True)
    is_hidden = models.BooleanField(default=False)
    user = models.OneToOneField(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='staff_profile')
    # Statut actuel (copie du dernier StaffEmploymentChange) ; vacataire par defaut,
    # la DRH passe un collaborateur en permanent en cochant ses jours.
    employment_type = models.CharField(max_length=12, choices=EMPLOYMENT_CHOICES, default='vacataire')
    # Jours contractuels actuels d'un permanent (ex. ["lundi", "mercredi", "jeudi"]).
    work_days = models.JSONField(default=list, blank=True)
    # Numéro de compte bancaire (paie) : verrouillé une fois saisi ; le Fondateur
    # et la DRH le déverrouillent pour corriger (StaffBankAccountChange).
    bank_account = models.CharField(max_length=64, blank=True, default='')

    class Meta:
        ordering = ['name']
        indexes = [
            models.Index(fields=['school', 'is_active'], name='staff_school_active_idx'),
            models.Index(fields=['is_active', 'name'], name='staff_active_name_idx'),
        ]

    def __str__(self):
        return f'{self.staff_code} - {self.name}'


class NcssDepartment(models.Model):
    school = models.ForeignKey(School, on_delete=models.CASCADE, related_name='ncss_departments')
    remote_id = models.CharField(max_length=100, blank=True)
    name = models.CharField(max_length=120)
    personnel_type = models.CharField(max_length=20, choices=PERSONNEL_TYPE_CHOICES)

    class Meta:
        ordering = ['school__code', 'name']
        constraints = [
            models.UniqueConstraint(fields=['school', 'name'], name='uniq_ncss_department_name'),
            models.UniqueConstraint(
                fields=['school', 'remote_id'],
                condition=~models.Q(remote_id=''),
                name='uniq_ncss_remote_department',
            ),
        ]

    def __str__(self):
        return f'{self.school.code} · {self.name}'


class NcssPunch(models.Model):
    staff = models.ForeignKey(Staff, on_delete=models.CASCADE, related_name='ncss_punches')
    date = models.DateField()
    heure_arrivee = models.TimeField(null=True, blank=True)
    month = models.CharField(max_length=7)
    month_id = models.CharField(max_length=32, blank=True)

    class Meta:
        ordering = ['date', 'staff__staff_code']
        constraints = [
            models.UniqueConstraint(fields=['staff', 'date'], name='uniq_ncss_punch_staff_date'),
        ]
        indexes = [
            models.Index(fields=['month', 'staff'], name='ncss_punch_month_staff_idx'),
        ]

    def __str__(self):
        return f'{self.staff.staff_code} · {self.date}'


class StaffEmploymentChange(models.Model):
    """Historique du statut permanent / vacataire d'un collaborateur.

    Le statut (et les jours contractuels d'un permanent) d'un jour = dernier
    changement dont effective_from <= ce jour ;
    avant le premier changement, le premier statut connu s'applique.
    Saisi par la DRH (ou importe depuis le fichier des grades).
    """

    SOURCE_CHOICES = [('manual', 'Saisie'), ('import', 'Fichier des grades')]
    staff = models.ForeignKey(Staff, on_delete=models.CASCADE, related_name='employment_changes')
    employment_type = models.CharField(max_length=12, choices=EMPLOYMENT_CHOICES)
    # Permanent : jours ou il doit venir ; vide = jours non saisis (jugé sur l'EDT seul).
    work_days = models.JSONField(default=list, blank=True)
    effective_from = models.DateField()
    source = models.CharField(max_length=10, choices=SOURCE_CHOICES, default='manual')
    comment = models.CharField(max_length=300, blank=True)
    changed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    changed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['staff', 'effective_from', 'changed_at']
        constraints = [
            models.UniqueConstraint(fields=['staff', 'effective_from'], name='uniq_staff_employment_day'),
        ]

    def __str__(self):
        return f'{self.staff.staff_code} · {self.employment_type} · {self.effective_from}'


# Alias de compatibilite pour l'existant (Timetable, vues).
StaffMember = Staff



class WeeklyImport(models.Model):
    PERSONNEL_TYPE_CHOICES = PERSONNEL_TYPE_CHOICES
    STATUS_CHOICES = [
        ('active', 'Active'),
        ('replaced', 'Remplacee'),
        ('cancelled', 'Annulee'),
    ]
    school = models.ForeignKey(School, on_delete=models.PROTECT, related_name='weekly_imports')
    personnel_type = models.CharField(max_length=20, choices=PERSONNEL_TYPE_CHOICES, default='collaborator')
    # Mois du releve au format YYYY-MM (ex: 2026-10).
    month = models.CharField(max_length=7, default='')
    week_start = models.DateField(null=True, blank=True)
    original_filename = models.CharField(max_length=255)
    filename = models.CharField(max_length=255, default='')
    imported_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name='weekly_imports')
    imported_at = models.DateTimeField(auto_now_add=True)
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default='active')
    raw_payload = models.JSONField(default=list, blank=True)
    rows = models.JSONField(default=list)
    # Rapport fige a l'import : resume, irregularites, croisement EDT.
    # Les archives du module Rapports sont construites depuis ce champ.
    summary = models.JSONField(default=dict, blank=True)
    ncss_checksum = models.CharField(max_length=64, blank=True)
    is_readonly = models.BooleanField(default=True)
    version = models.PositiveIntegerField(default=1)

    class Meta:
        ordering = ['-week_start', 'school__code']
        constraints = [
            # Un releve actif et une suite de versions par ecole, mois et categorie.
            models.UniqueConstraint(fields=['school', 'month', 'personnel_type'], condition=models.Q(status='active'), name='uniq_active_import_per_school_month_type'),
            models.UniqueConstraint(fields=['school', 'month', 'personnel_type', 'version'], name='uniq_school_month_type_version'),
        ]
        indexes = [
            models.Index(fields=['-week_start'], name='weekly_week_start_idx'),
            # Années d'utilisation : listes de mois et relevés actifs d'un mois.
            models.Index(fields=['status', 'month'], name='weekly_status_month_idx'),
        ]

    def __str__(self):
        return f'{self.school.code} · {self.month or self.week_start}'

    @property
    def department(self):
        return self.school


class PunchRecord(models.Model):
    """Pointage journalier issu d'un import : entree / sortie."""

    staff = models.ForeignKey(Staff, on_delete=models.CASCADE, related_name='punches')
    date = models.DateField()
    check_in = models.TimeField(null=True, blank=True)
    check_out = models.TimeField(null=True, blank=True)
    source_import = models.ForeignKey(WeeklyImport, on_delete=models.CASCADE, related_name='punches')

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['staff', 'date', 'source_import'], name='uniq_punch'),
        ]
        indexes = [
            models.Index(fields=['date'], name='punch_date_idx'),
        ]

    def __str__(self):
        return f'{self.staff} · {self.date}'


class Irregularity(models.Model):
    """Anomalie detectee a l'import : retard, absence, depart anticipe, oubli."""

    TYPE_CHOICES = [
        ('late', 'Retard'),
        ('absent', 'Absence'),
        ('early_leave', 'Depart anticipe'),
        ('missing_punch', 'Oubli de pointage'),
    ]
    STATUS_CHOICES = [
        ('pending', 'En attente'),
        ('justified', 'Justifiee'),
        ('unjustified', 'Non justifiee'),
    ]
    staff = models.ForeignKey(Staff, on_delete=models.PROTECT, related_name='irregularities')
    date = models.DateField()
    type = models.CharField(max_length=15, choices=TYPE_CHOICES)
    status = models.CharField(max_length=12, choices=STATUS_CHOICES, default='pending')
    comment = models.CharField(max_length=500, blank=True)
    reviewed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)

    class Meta:
        ordering = ['date', 'staff__name']

    def __str__(self):
        return f'{self.staff} · {self.date} · {self.type}'


class AttendanceCorrection(models.Model):
    STATUS_CHOICES = [
        ('PRESENT', 'Présent'),
        ('ABSENT', 'Absent'),
        ('JUSTIFIED', 'Absence justifiée'),
        ('LATE', 'En retard'),
        ('EXCUSED', 'Retard excusé'),
        # Cours manqué (vacataire / permanent hors contrat) confirmé non justifié :
        # la journée reste une présence (il a donné ses autres cours).
        ('MISSED', 'Cours manqué'),
    ]
    weekly_import = models.ForeignKey(WeeklyImport, on_delete=models.CASCADE, related_name='corrections')
    staff_member = models.ForeignKey(Staff, on_delete=models.PROTECT, related_name='attendance_corrections')
    staff = models.ForeignKey(Staff, on_delete=models.PROTECT, related_name='attendance_corrections_alias', null=True, blank=True)
    date = models.DateField()
    status = models.CharField(max_length=20, choices=STATUS_CHOICES)
    reason = models.CharField(max_length=500, blank=True)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    # Rôle de l'auteur au moment de la décision (Fondateur, DRH…) : l'historique
    # reste juste même si le rôle du compte change ensuite.
    updated_by_role = models.CharField(max_length=40, blank=True, default='')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['date', 'staff_member__name']
        constraints = [
            models.UniqueConstraint(fields=['weekly_import', 'staff_member', 'date'], name='unique_attendance_correction'),
        ]
        indexes = [
            models.Index(fields=['weekly_import', 'date'], name='correction_import_date_idx'),
        ]

    def __str__(self):
        return f'{self.staff_member} · {self.date} · {self.status}'


class PunctualityPolicy(models.Model):
    """Définition du retard : heure de début de journée + délai de grâce.

    Règles en cascade (décision du 2026-12-01) : école + catégorie, sinon
    école (toutes catégories, personnel_type vide), sinon règle générale
    (school vide). Voir resolver().
    """

    school = models.ForeignKey(School, null=True, blank=True, on_delete=models.SET_NULL, related_name='policies')
    # '' = toutes les catégories de l'école (ou règle générale si school est vide).
    personnel_type = models.CharField(max_length=20, blank=True, default='')
    standard_start = models.TimeField(default=time(8, 0))
    # Tolerance apres le debut de chaque cours (regle validee : 10 min).
    late_grace_minutes = models.PositiveSmallIntegerField(default=10)
    late_threshold_minutes = models.PositiveSmallIntegerField(default=0)
    # Vacataires (enseignants avec emploi du temps) : arrivée attendue N minutes
    # AVANT le début de leur 1er cours (ex. 10 -> 09:50 pour un cours à 10:00).
    lesson_lead_minutes = models.PositiveSmallIntegerField(default=0)
    # Permanents (enseignants avec emploi du temps) : heure d'arrivée fixe
    # (standard_start, ex. 07:10) au lieu du début de leur 1er cours.
    permanent_fixed_start = models.BooleanField(default=False)
    effective_from = models.DateField(default=date.today)
    version = models.PositiveIntegerField(default=1)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f'Délai de grâce {self.late_grace_minutes} min (v{self.version})'

    @classmethod
    def current(cls):
        """Politique en vigueur, creee avec les valeurs par defaut si absente.

        Point d'acces unique : import, irregularites, ponctualite et rapports
        appliquent toujours le meme delai de grace.
        """
        return (cls.objects.filter(school__isnull=True, personnel_type='').order_by('pk').first()
                or cls.objects.create())

    @property
    def grace(self):
        """Délai de grâce transmis aux moteurs, avec l'avance avant le cours."""
        from .attendance_analysis import LessonGrace

        fixed = (self.standard_start.hour * 60 + self.standard_start.minute) if self.permanent_fixed_start else None
        return LessonGrace(self.late_grace_minutes, lead=self.lesson_lead_minutes, permanent_start=fixed)

    @classmethod
    def resolver(cls):
        """Fonction (école, catégorie) -> règle applicable, toutes règles lues une fois.

        Ordre : école + catégorie, école (toutes catégories), règle générale.
        """
        from .schools import canonical_school_code

        rules = {(rule.school.code if rule.school_id else '', rule.personnel_type): rule
                 for rule in cls.objects.select_related('school')}
        default = rules.get(('', '')) or cls.current()

        def resolve(school_code='', personnel_type=''):
            code = canonical_school_code(school_code or '')
            return rules.get((code, personnel_type or '')) or rules.get((code, '')) or default
        return resolve

    @classmethod
    def for_scope(cls, school_code='', personnel_type=''):
        return cls.resolver()(school_code, personnel_type)


class Bonus(models.Model):
    """Prime mensuelle : calculee puis validee par la DRH."""

    staff = models.ForeignKey(Staff, on_delete=models.CASCADE, related_name='computed_bonuses')
    month = models.CharField(max_length=7, default='')
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(0)])
    computed_from = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=12, default='pending')

    def __str__(self):
        return f'{self.staff} · {self.month} · {self.amount}'


class StaffBonus(models.Model):
    BONUS_TYPES = [
        ('PUNCTUALITY', 'Ponctualité'),
        ('ATTENDANCE', 'Assiduité'),
        ('PERFORMANCE', 'Performance'),
        ('RESPONSIBILITY', 'Charges supplémentaires'),
        ('DEVELOPMENT', 'Développement professionnel'),
        ('TEAMWORK', 'Esprit d’équipe'),
        ('SPECIAL', 'Prime exceptionnelle'),
    ]
    staff_member = models.ForeignKey(Staff, on_delete=models.PROTECT, related_name='bonuses')
    bonus_type = models.CharField(max_length=20, choices=BONUS_TYPES)
    title = models.CharField(max_length=160)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(0)])
    awarded_on = models.DateField()
    note = models.CharField(max_length=500, blank=True)
    awarded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-awarded_on', 'staff_member__name']
        indexes = [
            models.Index(fields=['-awarded_on'], name='bonus_awarded_on_idx'),
        ]

    def __str__(self):
        return f'{self.staff_member} · {self.title} · {self.amount}'


class DefaultSalary(models.Model):
    """Salaire mensuel par défaut d'une catégorie dans une école (2026-12-01).

    Il pré-remplit automatiquement le salaire fixe du mois de chaque personne
    de la catégorie ; le montant reste modifiable pour chaque personne et
    chaque mois (MonthlySalary). Remplace la notion de grade.
    """

    school = models.ForeignKey(School, on_delete=models.CASCADE, related_name='default_salaries')
    personnel_type = models.CharField(max_length=20, choices=PERSONNEL_TYPE_CHOICES)
    # Statut (2026-12-01) : 'permanent' / 'vacataire' (« vacant » pour l'entretien)
    # là où il existe (NCIL, NCILII) ; '' sinon (administration, chauffeurs, NCBS…).
    employment = models.CharField(max_length=12, blank=True, default='')
    # Montant : salaire MENSUEL pour un salaire fixe, TAUX HORAIRE pour une
    # personne payée à l'heure (vacataire de NCIL/NCILII, personnel de NCBS/NCIIBS).
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(0)])
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['school__code', 'personnel_type', 'employment']
        constraints = [
            models.UniqueConstraint(fields=['school', 'personnel_type', 'employment'], name='uniq_default_salary_school_type_status'),
        ]

    def __str__(self):
        return f'{self.school.code} · {self.personnel_type} · {self.employment or "-"} · {self.amount}'


class StaffBankAccountChange(models.Model):
    """Historique des numéros de compte bancaire (ajout ou correction)."""

    staff = models.ForeignKey(Staff, on_delete=models.CASCADE, related_name='bank_account_changes')
    previous_account = models.CharField(max_length=64, blank=True, default='')
    account = models.CharField(max_length=64, blank=True, default='')
    changed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    changed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-changed_at']

    def __str__(self):
        return f'{self.staff} · {self.previous_account or "-"} -> {self.account or "-"}'


class SalaryArrears(models.Model):
    """Arriérés versés avec la paie d'un mois : s'ajoutent au salaire du mois
    (total à payer = salaire + arriérés). Saisis par personne et par mois."""

    staff = models.ForeignKey(Staff, on_delete=models.PROTECT, related_name='salary_arrears')
    month = models.CharField(max_length=7)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(0)])
    reason = models.CharField(max_length=300, blank=True, default='')
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['month', 'staff__name']
        constraints = [models.UniqueConstraint(fields=['staff', 'month'], name='uniq_staff_month_arrears')]
        indexes = [models.Index(fields=['month', 'staff'], name='arrears_month_staff_idx')]

    def __str__(self):
        return f'{self.staff} · {self.month} · {self.amount}'


class MonthlySalary(models.Model):
    """Montant de paie mensuel enregistré pour un collaborateur."""

    staff = models.ForeignKey(Staff, on_delete=models.PROTECT, related_name='monthly_salaries')
    month = models.CharField(max_length=7)
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(0)])
    base_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    reason = models.CharField(max_length=500, blank=True)
    # Montant issu du salaire par défaut de la catégorie (et non saisi à la main) :
    # il n'est pas figé, il suit le salaire par défaut actuel (2026-12-01).
    from_default = models.BooleanField(default=False)
    # Heures payées : séances de cours (NCIL, NCILII) ou ancien calcul horaire
    # de présence pointée (NCBS, NCIIBS : 8 h 45 = 8.75).
    worked_hours = models.DecimalField(max_digits=7, decimal_places=2, null=True, blank=True,
                                       validators=[MinValueValidator(0)])
    approved_at = models.DateTimeField(null=True, blank=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    approved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['staff__name']
        constraints = [
            models.UniqueConstraint(fields=['staff', 'month'], name='uniq_staff_monthly_salary'),
        ]
        indexes = [
            models.Index(fields=['month', 'staff'], name='salary_month_staff_idx'),
        ]

    def __str__(self):
        return f'{self.staff} · {self.month} · {self.amount}'


class MonthlySalaryRevision(models.Model):
    """Historique append-only de création ou modification d'une paie mensuelle."""

    salary = models.ForeignKey(MonthlySalary, on_delete=models.CASCADE, related_name='revisions')
    previous_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    previous_reason = models.CharField(max_length=500, blank=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    reason = models.CharField(max_length=500, blank=True)
    changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    changed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-changed_at', '-pk']


class StaffPayrollRate(models.Model):
    """Taux horaire applicable à compter d'une date."""

    staff = models.ForeignKey(Staff, on_delete=models.PROTECT, related_name='payroll_rates')
    effective_from = models.DateField()
    amount = models.DecimalField(max_digits=12, decimal_places=2, validators=[MinValueValidator(0.01)])
    reason = models.CharField(max_length=500, blank=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['staff__name', '-effective_from']
        constraints = [
            models.UniqueConstraint(fields=['staff', 'effective_from'], name='uniq_staff_payroll_rate_day'),
        ]
        indexes = [
            models.Index(fields=['staff', 'effective_from'], name='pay_rate_staff_date_idx'),
        ]

    def __str__(self):
        return f'{self.staff} · {self.effective_from} · {self.amount}'


class StaffPayrollRateRevision(models.Model):
    """Historique des changements de taux horaires."""

    payroll_rate = models.ForeignKey(StaffPayrollRate, on_delete=models.CASCADE, related_name='revisions')
    previous_amount = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    previous_reason = models.CharField(max_length=500, blank=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    reason = models.CharField(max_length=500, blank=True)
    changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    changed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-changed_at', '-pk']


class RoleModuleAccess(models.Model):
    role_name = models.CharField(max_length=40, unique=True)
    modules = models.JSONField(default=list)

    class Meta:
        ordering = ['role_name']

    def __str__(self):
        return self.role_name

class DecisionLog(models.Model):
    """Journal des decisions prises sur les irregularites (justification,
    validation, annulation). Alimente les rapports hebdomadaires."""

    weekly_import = models.ForeignKey(WeeklyImport, on_delete=models.CASCADE, related_name='decisions')
    school = models.ForeignKey(School, on_delete=models.PROTECT, related_name='decisions')
    staff_code = models.CharField(max_length=80)
    staff_name = models.CharField(max_length=180)
    date = models.DateField()
    previous_status = models.CharField(max_length=20, blank=True)
    status = models.CharField(max_length=20)
    reason = models.CharField(max_length=500, blank=True)
    decided_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name='decisions')
    decided_by_role = models.CharField(max_length=40, blank=True, default='')
    decided_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['decided_at', 'pk']
        indexes = [models.Index(fields=['school', 'date'], name='decision_school_date_idx')]

    def __str__(self):
        return f'{self.staff_name} · {self.date} · {self.previous_status} -> {self.status}'


class ReportSpecialDays(models.Model):
    """Dates ignorees dans le rapport d'observations pour un utilisateur."""

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='report_special_days')
    school = models.ForeignKey(School, on_delete=models.CASCADE, related_name='report_special_days')
    month = models.CharField(max_length=7)
    dates = models.JSONField(default=list, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['user', 'school', 'month'], name='uniq_user_report_special_days'),
        ]

    def __str__(self):
        return f'{self.user} · {self.school.code} · {self.month}'


class WeeklyReport(models.Model):
    """Rapport d'une semaine cloturee (lundi -> dimanche, borne au mois).

    Instantane fige : indicateurs, irregularites avec decision finale et
    journal des decisions. Une nouvelle version est creee si des decisions
    sont prises apres la generation ; les versions precedentes restent.
    """

    school = models.ForeignKey(School, on_delete=models.PROTECT, related_name='weekly_reports')
    weekly_import = models.ForeignKey(WeeklyImport, on_delete=models.PROTECT, related_name='weekly_reports')
    month = models.CharField(max_length=7)
    week_index = models.PositiveSmallIntegerField()
    week_start = models.DateField()
    week_end = models.DateField()
    version = models.PositiveIntegerField(default=1)
    generated_at = models.DateTimeField(auto_now_add=True)
    generated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='weekly_reports')
    last_decision_id = models.PositiveIntegerField(default=0)
    payload = models.JSONField(default=dict)

    class Meta:
        ordering = ['-week_start', '-version']
        constraints = [
            models.UniqueConstraint(fields=['school', 'week_start', 'version'], name='uniq_weekly_report_version'),
        ]

    def __str__(self):
        return f'{self.school} · semaine du {self.week_start} · v{self.version}'


class AccountSecurity(models.Model):
    """Etat de securite d'un compte : mot de passe provisoire a changer."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='security')
    # Vrai apres une creation ou une reinitialisation par un administrateur :
    # le titulaire doit choisir son propre mot de passe avant d'utiliser l'API RH.
    must_change_password = models.BooleanField(default=False)
    password_changed_at = models.DateTimeField(null=True, blank=True)

    def __str__(self):
        return f'{self.user} · changement requis={self.must_change_password}'


class AccountLogin(models.Model):
    """Identifiant de connexion d'un compte (celui que l'on saisit a l'ecran).

    Plusieurs comptes peuvent partager un identifiant (ex. deux « proviseur »)
    a condition d'etre rattaches a des ecoles differentes. User.username reste
    une cle interne unique (ex. « proviseur@NCIL ») imposee par Django.
    """

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='login_identity')
    login_name = models.CharField(max_length=150, db_index=True)

    def __str__(self):
        return f'{self.login_name} -> {self.user}'


class PasswordResetRequest(models.Model):
    """« Mot de passe oublie » : demande adressee au Fondateur.

    Le Fondateur l'accepte en definissant un code provisoire a 4 chiffres,
    affiche sur le lien de suivi de l'appareil qui a fait la demande (decision
    du 23/10/2026) ; le titulaire se connecte avec ce code puis choisit son
    propre mot de passe. Le code expire (code_expires_at), est annule apres trop
    d'essais rates et efface des qu'il a servi.
    """

    STATUS_CHOICES = [
        ('pending', 'En attente'),
        ('approved', 'Acceptee'),
        ('rejected', 'Refusee'),
        ('used', 'Utilisee'),
        ('expired', 'Expiree'),
    ]
    # Identifiant saisi ; user vide s'il ne correspond a aucun compte (le
    # demandeur ne le sait pas : la reponse est la meme dans les deux cas).
    username = models.CharField(max_length=150)
    # Ecole precisee par le demandeur : departage un identifiant partage par
    # plusieurs ecoles (ex. « proviseur » a NCIL et a NCILII).
    school = models.CharField(max_length=10, blank=True, default='')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.CASCADE, related_name='password_reset_requests')
    message = models.CharField(max_length=300, blank=True)
    # Jeton secret du lien « Suivre ma demande » (statut seulement).
    token = models.CharField(max_length=64, unique=True)
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default='pending')
    created_at = models.DateTimeField(auto_now_add=True)
    ip = models.CharField(max_length=64, blank=True)
    decided_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    decided_at = models.DateTimeField(null=True, blank=True)
    decision_note = models.CharField(max_length=300, blank=True)
    code_expires_at = models.DateTimeField(null=True, blank=True)
    # Code provisoire en clair, le temps qu'il soit lu sur le lien de suivi ;
    # efface a la premiere connexion, a l'expiration ou a l'annulation.
    code = models.CharField(max_length=4, blank=True)
    failed_attempts = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ['-created_at']
        indexes = [models.Index(fields=['status', '-created_at'], name='pwreset_status_idx')]

    def __str__(self):
        return f'{self.username} · {self.status}'
