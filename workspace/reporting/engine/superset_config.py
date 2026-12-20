"""Auto-PM trusted, internal-only project engine. Never expose its port publicly."""
import os
from reporting_bridge import mutate_app
SECRET_KEY = os.environ['SUPERSET_SECRET_KEY']
SQLALCHEMY_DATABASE_URI = os.environ['REPORTING_METADATA_URI']
APPLICATION_ROOT = os.environ['REPORTING_PREFIX']
SESSION_COOKIE_NAME = 'autopm_reports_' + os.environ['REPORTING_PROJECT'].replace('-', '')
SESSION_COOKIE_PATH = APPLICATION_ROOT
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SAMESITE = 'Strict'
ENABLE_PROXY_FIX = True
WTF_CSRF_ENABLED = True
TALISMAN_ENABLED = False  # Gateway supplies SAMEORIGIN framing and strict origin checks.
ENABLE_CORS = False
FEATURE_FLAGS = {'DASHBOARD_RBAC': True, 'ENABLE_TEMPLATE_PROCESSING': False}
CACHE_CONFIG = {'CACHE_TYPE': 'SimpleCache', 'CACHE_DEFAULT_TIMEOUT': 60}
DATA_CACHE_CONFIG = {'CACHE_TYPE': 'NullCache'}
SQLLAB_ASYNC_TIME_LIMIT_SEC = 30
SQLLAB_TIMEOUT = 30
SUPERSET_WEBSERVER_TIMEOUT = 60
ROW_LIMIT = 50000
FLASK_APP_MUTATOR = mutate_app

ENABLE_JAVASCRIPT_CONTROLS = False
# Scope every engine query cache to its own process; shared cache services are absent.
APP_ICON = APPLICATION_ROOT + '/static/assets/images/superset-logo-horiz.png'
FAVICONS = [{'href': APPLICATION_ROOT + '/static/assets/images/favicon.png'}]
