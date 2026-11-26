from django.urls import path, re_path

from . import password_reset, views

# Auth-only routes. RH routes live in rh_urls.py mounted at /api/rh/.
urlpatterns = [
    path('csrf/', views.csrf_token, name='auth-csrf'),
    path('login/', views.login_view, name='auth-login'),
    path('me/', views.current_user, name='auth-me'),
    path('logout/', views.logout_view, name='auth-logout'),
    path('password/', views.change_own_password, name='auth-password'),
    # Mot de passe oublie : demande au Fondateur, code provisoire a 4 chiffres.
    path('password-reset/', password_reset.request_reset, name='auth-password-reset'),
    path('password-reset/status/', password_reset.reset_status, name='auth-password-reset-status'),
    path('password-reset/requests/', password_reset.list_requests, name='auth-password-reset-requests'),
    re_path(r'^password-reset/requests/(?P<request_id>\d+)/approve/$', password_reset.approve_request, name='auth-password-reset-approve'),
    re_path(r'^password-reset/requests/(?P<request_id>\d+)/reject/$', password_reset.reject_request, name='auth-password-reset-reject'),
    path('roles/', views.role_access, name='auth-roles'),
    path('users/', views.user_accounts, name='auth-users'),
]
