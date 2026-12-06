import sys
import os

# Add current backend folder to python path regardless of Passenger CWD
BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from a2wsgi import WSGIMiddleware
from main import app as fastapi_app

# Convert ASGI FastAPI application to WSGI for Hostinger Passenger WSGI environment
application = WSGIMiddleware(fastapi_app)
