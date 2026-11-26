ROLE_PERMISSIONS = {
    'Fondateur': {
        'label': 'Fondateur',
        'level': 'Direction générale',
        'theme': 'founder',
        'views': ['overview', 'collaborators', 'attendance', 'timetable', 'irregularities', 'video', 'punctuality', 'salary', 'bonuses', 'reports', 'followup', 'access', 'accounts'],
        'actions': ['view_staff', 'manage_staff', 'manage_salary', 'view_attendance', 'import_attendance', 'export_reports', 'manage_roles', 'manage_accounts', 'manage_bonuses', 'manage_timetable'],
    },
    'DRH': {
        'label': 'DRH',
        'level': 'Ressources humaines',
        'theme': 'hr',
        'views': ['overview', 'collaborators', 'attendance', 'timetable', 'irregularities', 'video', 'punctuality', 'salary', 'bonuses', 'reports', 'followup'],
        'actions': ['view_staff', 'manage_staff', 'manage_salary', 'view_attendance', 'import_attendance', 'export_reports', 'manage_bonuses', 'manage_timetable'],
    },
    'Proviseur': {
        'label': 'Proviseur',
        'level': 'Direction pédagogique',
        'theme': 'principal',
        'views': ['overview', 'collaborators', 'attendance', 'timetable', 'irregularities', 'video', 'punctuality', 'followup'],
        'actions': ['view_staff', 'view_attendance', 'manage_timetable'],
    },
    'Surveillant': {
        'label': 'Surveillant',
        'level': 'Vie scolaire',
        'theme': 'supervisor',
        'views': ['overview', 'attendance', 'timetable', 'irregularities'],
        'actions': ['view_attendance'],
    },
    'Collaborateur': {
        'label': 'Collaborateur',
        'level': 'Espace personnel',
        'theme': 'collaborator',
        'views': ['overview'],
        'actions': ['view_own_profile'],
    },
    'Admin': {
        'label': 'Admin',
        'level': 'Administration système',
        'theme': 'admin',
        'views': ['overview', 'accounts'],
        'actions': ['manage_accounts'],
    },
}


def ensure_role_groups(sender, **kwargs):
    from django.contrib.auth.models import Group

    for role_name in ROLE_PERMISSIONS:
        Group.objects.get_or_create(name=role_name)


def role_for_user(user):
    if user.is_superuser:
        return 'Fondateur'
    group_names = {group.name for group in user.groups.all()}
    matching_roles = [role for role in ROLE_PERMISSIONS if role in group_names]
    return matching_roles[0] if len(matching_roles) == 1 else None
