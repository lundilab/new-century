"""Routes de l'API (le frontend React est servi separement)."""
from django.urls import include, path, re_path

from accounts import pointages
from accounts import views as accounts_views

urlpatterns = [
    path('api/health/', accounts_views.health_check, name='health-check'),
    re_path(r'^api/pointages/?$', pointages.pointages, name='pointages'),
    re_path(r'^api/ecoles/?$', pointages.schools, name='pointage-schools'),
    re_path(r'^api/departements/?$', pointages.departments, name='pointage-departments'),
    re_path(r'^api/mois/?$', pointages.months, name='pointage-months'),
    re_path(r'^api/import/?$', pointages.import_upload, name='pointage-import'),
    path('api/rh/pointages/synchroniser/', pointages.sync, name='pointage-sync'),
    path('api/auth/', include('accounts.urls')),
    path('api/rh/', include('accounts.rh_urls')),
]

# Erreurs en JSON (jamais de page HTML ni de trace) : le frontend lit toujours du JSON.
handler400 = 'accounts.views.json_bad_request'
handler403 = 'accounts.views.json_forbidden'
handler404 = 'accounts.views.json_not_found'
handler500 = 'accounts.views.json_server_error'
