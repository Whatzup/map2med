import os
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, declarative_base
from dotenv import load_dotenv

load_dotenv()

# Hostinger MySQL Configuration
MYSQL_HOST = os.getenv("MYSQL_HOST", "localhost")
MYSQL_PORT = os.getenv("MYSQL_PORT", "3306")
MYSQL_USER = os.getenv("MYSQL_USER", "u123456789_map2med")
MYSQL_PASSWORD = os.getenv("MYSQL_PASSWORD", "YourDatabasePasswordHere")
MYSQL_DATABASE = os.getenv("MYSQL_DATABASE", "u123456789_map2med_db")

# Hostinger MySQL SQLAlchemy connection URL using PyMySQL driver
DATABASE_URL = os.getenv(
    "DATABASE_URL",
    f"mysql+pymysql://{MYSQL_USER}:{MYSQL_PASSWORD}@{MYSQL_HOST}:{MYSQL_PORT}/{MYSQL_DATABASE}?charset=utf8mb4"
)

# Engine configured exclusively for Hostinger MySQL connection pool
engine = create_engine(
    DATABASE_URL,
    pool_size=10,
    max_overflow=20,
    pool_recycle=3600,
    pool_pre_ping=True
)

SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    """Dependency for obtaining Hostinger MySQL database sessions per request."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
