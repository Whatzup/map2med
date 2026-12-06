from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from queue import LifoQueue, Empty
import json
import ssl
import time
from typing import Any, Callable, Dict, Optional, Tuple
from urllib.parse import urlparse, unquote
import pymysql
import pymysql.cursors
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, declarative_base

from src.config import (
    MYSQL_HOST,
    MYSQL_PORT,
    MYSQL_USER,
    MYSQL_PASSWORD,
    MYSQL_DATABASE,
    DATABASE_URL,
)

# Resolve effective MySQL credentials from DATABASE_URL when individual vars aren't set
_eff_host = MYSQL_HOST
_eff_port = MYSQL_PORT
_eff_user = MYSQL_USER
_eff_password = MYSQL_PASSWORD
_eff_db = MYSQL_DATABASE

if DATABASE_URL and DATABASE_URL.startswith("mysql"):
    parsed = urlparse(DATABASE_URL.replace("mysql+pymysql://", "mysql://"))
    if parsed.hostname:
        _eff_host = parsed.hostname
    if parsed.port:
        _eff_port = parsed.port
    if parsed.username:
        _eff_user = unquote(parsed.username)
    if parsed.password is not None:
        _eff_password = unquote(parsed.password)
    if parsed.path and len(parsed.path) > 1:
        _eff_db = parsed.path.lstrip("/")


def _create_raw_connection() -> pymysql.connections.Connection:
    return pymysql.connect(
        host=_eff_host,
        port=_eff_port,
        user=_eff_user,
        password=_eff_password,
        database=_eff_db,
        charset="utf8mb4",
        cursorclass=pymysql.cursors.DictCursor,
        autocommit=True,
        connect_timeout=4,
        read_timeout=10,
        write_timeout=10,
    )


_DISCONNECT_MYSQL_CODES = {2006, 2013, 2055, 4031}
_DISCONNECT_MESSAGE_TOKENS = (
    "gone away",
    "lost connection",
    "ssleoferror",
    "eof occurred",
    "broken pipe",
    "connection reset",
    "connection aborted",
)


def is_mysql_disconnect_error(err: BaseException) -> bool:
    """Return True if err (or its cause chain) represents a dropped MySQL/TLS socket."""
    seen: set[int] = set()
    curr: Optional[BaseException] = err
    while curr is not None and id(curr) not in seen:
        seen.add(id(curr))
        if isinstance(curr, (ssl.SSLError, EOFError, ConnectionError, BrokenPipeError)):
            return True
        if isinstance(curr, (pymysql.err.OperationalError, pymysql.err.InterfaceError)):
            if getattr(curr, "args", None):
                code = curr.args[0]
                if isinstance(code, int) and code in _DISCONNECT_MYSQL_CODES:
                    return True
        msg = str(curr).lower()
        if any(token in msg for token in _DISCONNECT_MESSAGE_TOKENS):
            return True
        curr = curr.__cause__ or curr.__context__
    return False


class MySQLConnectionPool:
    """Thread-safe PyMySQL LIFO connection pool with idle-aware ping, recycle, and stale-socket eviction."""

    def __init__(self, max_size: int = 20, pool_recycle: int = 120, ping_idle_seconds: float = 2.0):
        self._pool: LifoQueue[Tuple[pymysql.connections.Connection, float, float]] = LifoQueue(maxsize=max_size)
        self._max_size = max_size
        self._pool_recycle = pool_recycle
        self._ping_idle_seconds = ping_idle_seconds

    def clear_idle(self) -> int:
        closed = 0
        while True:
            try:
                conn, _, _ = self._pool.get_nowait()
            except Empty:
                break
            try:
                conn.close()
            except Exception:
                pass
            closed += 1
        return closed

    def warm_up(self, min_connections: int = 2) -> int:
        created = 0
        conns: list[Tuple[pymysql.connections.Connection, float, float]] = []
        target = min(min_connections, self._max_size)
        for _ in range(target):
            try:
                conn = _create_raw_connection()
                now = time.monotonic()
                conns.append((conn, now, now))
                created += 1
            except Exception:
                break
        for entry in conns:
            try:
                self._pool.put_nowait(entry)
            except Exception:
                try:
                    entry[0].close()
                except Exception:
                    pass
        return created

    def _acquire_entry(self) -> Tuple[pymysql.connections.Connection, float]:
        now = time.monotonic()
        while True:
            try:
                conn, last_used, created_at = self._pool.get_nowait()
            except Empty:
                break

            if (now - created_at) >= self._pool_recycle or not getattr(conn, "open", False):
                try:
                    conn.close()
                except Exception:
                    pass
                continue

            if (now - last_used) >= self._ping_idle_seconds:
                try:
                    conn.ping(reconnect=False)
                except Exception:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    continue

            return conn, created_at

        for attempt in range(2):
            try:
                conn = _create_raw_connection()
                return conn, time.monotonic()
            except Exception as err:
                if attempt == 0 and is_mysql_disconnect_error(err):
                    time.sleep(0.1)
                    continue
                raise
        raise RuntimeError("Failed to create MySQL connection")

    def acquire(self) -> pymysql.connections.Connection:
        conn, _ = self._acquire_entry()
        return conn

    def release(
        self,
        conn: Optional[pymysql.connections.Connection],
        created_at: Optional[float] = None,
        broken: bool = False,
    ) -> None:
        if not conn:
            return
        now = time.monotonic()
        if broken or not getattr(conn, "open", False) or (created_at is not None and (now - created_at) >= self._pool_recycle):
            try:
                conn.close()
            except Exception:
                pass
            return
        try:
            conn.autocommit(True)
            if not self._pool.full():
                self._pool.put_nowait((conn, now, created_at if created_at is not None else now))
                return
        except Exception:
            pass
        try:
            conn.close()
        except Exception:
            pass

    @contextmanager
    def connection(self):
        conn, created_at = self._acquire_entry()
        broken = False
        try:
            yield conn
        except Exception as err:
            if isinstance(err, (pymysql.err.OperationalError, pymysql.err.InterfaceError)) or is_mysql_disconnect_error(err):
                broken = True
                if is_mysql_disconnect_error(err):
                    self.clear_idle()
            raise
        finally:
            self.release(conn, created_at=created_at, broken=broken)

    @contextmanager
    def transaction(self):
        conn, created_at = self._acquire_entry()
        broken = False
        try:
            conn.autocommit(False)
            conn.begin()
            yield conn
            conn.commit()
        except Exception as err:
            disconnected = is_mysql_disconnect_error(err)
            if disconnected or isinstance(err, (pymysql.err.OperationalError, pymysql.err.InterfaceError)):
                broken = True
                if disconnected:
                    self.clear_idle()
            if not disconnected:
                try:
                    conn.rollback()
                except Exception:
                    broken = True
            raise
        finally:
            if not broken:
                try:
                    conn.autocommit(True)
                except Exception:
                    broken = True
            self.release(conn, created_at=created_at, broken=broken)


mysql_pool = MySQLConnectionPool(max_size=20, pool_recycle=120, ping_idle_seconds=2.0)


def query_all(conn, sql: str, params: tuple | list = ()) -> list[dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(sql, params)
        rows = cur.fetchall()
        return list(rows) if rows else []


def query_one(conn, sql: str, params: tuple | list = ()) -> Optional[dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchone()


def execute_stmt(conn, sql: str, params: tuple | list = ()) -> int:
    with conn.cursor() as cur:
        return cur.execute(sql, params)


def safe_json_parse(val: Any) -> Any:
    if val is None:
        return None
    if not isinstance(val, (str, bytes)):
        return val
    try:
        return json.loads(val)
    except Exception:
        return None


# SQLAlchemy engine & declarative base for ORM compatibility
_sa_url = DATABASE_URL
if _sa_url.startswith("mysql://"):
    _sa_url = "mysql+pymysql://" + _sa_url[len("mysql://"):]

engine = create_engine(
    _sa_url,
    pool_size=10,
    max_overflow=20,
    pool_recycle=120,
    pool_pre_ping=True,
    pool_use_lifo=True,
    connect_args={"connect_timeout": 4, "read_timeout": 10, "write_timeout": 10},
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


_QUERY_EXECUTOR = ThreadPoolExecutor(max_workers=10, thread_name_prefix="mysql-par")


def run_parallel_queries(
    tasks: Dict[str, Callable[[Any], Any]],
    fallback_conn: Any = None,
) -> Dict[str, Any]:
    """Execute independent read queries concurrently across warm pooled MySQL connections."""
    if not tasks:
        return {}
    if len(tasks) == 1 and fallback_conn is not None:
        key, fn = next(iter(tasks.items()))
        return {key: fn(fallback_conn)}

    def _run_with_pooled_conn(fn: Callable[[Any], Any]) -> Any:
        for attempt in range(2):
            try:
                with mysql_pool.connection() as pooled_conn:
                    return fn(pooled_conn)
            except Exception as err:
                if attempt == 0 and is_mysql_disconnect_error(err):
                    continue
                raise

    futures = {key: _QUERY_EXECUTOR.submit(_run_with_pooled_conn, fn) for key, fn in tasks.items()}
    results: Dict[str, Any] = {}
    for key, fut in futures.items():
        results[key] = fut.result()
    return results
