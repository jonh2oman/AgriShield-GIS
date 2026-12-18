import os
import sys

# Ensure project root is on sys.path for cPanel Passenger WSGI
APP_DIR = os.path.dirname(os.path.abspath(__file__))
if APP_DIR not in sys.path:
    sys.path.insert(0, APP_DIR)

from app import app as application  # noqa: E402, F401
