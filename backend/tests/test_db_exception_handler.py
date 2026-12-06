import os
import sys
import unittest
from unittest.mock import patch

import pymysql
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy.exc import DisconnectionError, InterfaceError, OperationalError
from sqlalchemy.exc import TimeoutError as SATimeoutError

BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

import main as backend_main  # noqa: E402


class GlobalDbExceptionHandlerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        async def _raise_pymysql_base():
            raise pymysql.MySQLError("mysql://admin:supersecret@db.internal:3306/carex lost connection")

        async def _raise_pymysql_operational():
            raise pymysql.err.OperationalError(2003, "Can't connect to MySQL server on 'secret-host'")

        async def _raise_sa_operational():
            raise OperationalError(
                "SELECT * FROM secret_table WHERE token='abc'",
                {},
                Exception("connection refused: mysql://user:pass@host/db"),
            )

        async def _raise_sa_interface():
            raise InterfaceError("SELECT 1", {}, Exception("pool interface error"))

        async def _raise_sa_disconnection():
            raise DisconnectionError("server closed the connection unexpectedly")

        async def _raise_sa_timeout():
            raise SATimeoutError("QueuePool limit of size 10 overflow 20 reached")

        cls._test_routes = [
            APIRoute("/api/_test/db-err/pymysql-base", _raise_pymysql_base, methods=["GET"]),
            APIRoute("/api/_test/db-err/pymysql-op", _raise_pymysql_operational, methods=["GET"]),
            APIRoute("/api/_test/db-err/sa-op", _raise_sa_operational, methods=["GET"]),
            APIRoute("/api/_test/db-err/sa-iface", _raise_sa_interface, methods=["GET"]),
            APIRoute("/api/_test/db-err/sa-disc", _raise_sa_disconnection, methods=["GET"]),
            APIRoute("/api/_test/db-err/sa-timeout", _raise_sa_timeout, methods=["GET"]),
        ]
        # Insert ahead of any SPA catch-all route in backend_main.app
        for idx, route in enumerate(cls._test_routes):
            backend_main.app.router.routes.insert(idx, route)
        cls.client = TestClient(backend_main.app, raise_server_exceptions=False)

    @classmethod
    def tearDownClass(cls):
        for route in cls._test_routes:
            if route in backend_main.app.router.routes:
                backend_main.app.router.routes.remove(route)

    def _assert_503_payload(self, path: str, expected_exc_type: str) -> None:
        with patch.object(backend_main.logger, "exception") as mock_log:
            res = self.client.get(path)

        self.assertEqual(res.status_code, 503)
        self.assertEqual(res.headers.get("retry-after"), "5")
        self.assertIn("no-store", res.headers.get("cache-control", ""))

        body = res.json()
        self.assertEqual(
            body,
            {
                "success": False,
                "error": "Database Connection Error / Service Unavailable",
                "detail": "Database service temporarily unavailable",
            },
        )
        raw_text = res.text
        self.assertNotIn("supersecret", raw_text)
        self.assertNotIn("secret_table", raw_text)
        self.assertNotIn("secret-host", raw_text)
        self.assertNotIn("mysql://", raw_text)

        mock_log.assert_called_once()
        self.assertEqual(mock_log.call_args[0][3], expected_exc_type)

    def test_pymysql_errors_return_503_without_leaks(self):
        self._assert_503_payload("/api/_test/db-err/pymysql-base", "MySQLError")
        self._assert_503_payload("/api/_test/db-err/pymysql-op", "OperationalError")

    def test_sqlalchemy_errors_return_503_without_leaks(self):
        self._assert_503_payload("/api/_test/db-err/sa-op", "OperationalError")
        self._assert_503_payload("/api/_test/db-err/sa-iface", "InterfaceError")
        self._assert_503_payload("/api/_test/db-err/sa-disc", "DisconnectionError")
        self._assert_503_payload("/api/_test/db-err/sa-timeout", "TimeoutError")


if __name__ == "__main__":
    unittest.main()
