import sys
import os

# Add current backend folder to python path
sys.path.insert(0, os.path.dirname(__file__))

from a2wsgi import WSGIMiddleware
from main import app as fastapi_app

# Convert ASGI FastAPI application to WSGI for Hostinger Passenger WSGI environment
application = WSGIMiddleware(fastapi_app)
