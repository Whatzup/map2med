import os
import sys
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

BACKEND_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)

from src.routes.bookings import router as bookings_router  # noqa: E402


class SandboxPaymentTests(unittest.TestCase):
    def setUp(self):
        app = FastAPI()
        app.include_router(bookings_router)
        self.client = TestClient(app)

    def test_sandbox_create_order_and_verify_signature_in_production_env(self):
        with patch.dict(
            os.environ,
            {
                "ENVIRONMENT": "production",
                "RAZORPAY_KEY_ID": "",
                "RAZORPAY_KEY_SECRET": "",
                "PAYMENT_GATEWAY_SECRET": "test_gateway_secret_2026",
            },
            clear=False,
        ):
            order_res = self.client.post(
                "/api/payments/create-order",
                json={"amount": 55000, "currency": "INR", "receipt": "rcpt_sandbox_1"},
            )
            self.assertEqual(order_res.status_code, 201)
            order_data = order_res.json()
            self.assertTrue(order_data["success"])
            self.assertEqual(order_data["mode"], "sandbox")
            self.assertTrue(order_data["orderId"].startswith("order_"))
            self.assertTrue(order_data["sandboxPaymentId"].startswith("pay_sbx_"))
            self.assertTrue(len(order_data["sandboxSignature"]) == 64)

            verify_res = self.client.post(
                "/api/payments/verify",
                json={
                    "orderId": order_data["orderId"],
                    "paymentId": order_data["sandboxPaymentId"],
                    "signature": order_data["sandboxSignature"],
                    "amount": 55000,
                },
            )
            self.assertEqual(verify_res.status_code, 200)
            verify_data = verify_res.json()
            self.assertTrue(verify_data["success"])
            self.assertTrue(verify_data["verified"])
            self.assertEqual(verify_data["mode"], "sandbox")
            self.assertEqual(verify_data["signature"], order_data["sandboxSignature"])

    def test_invalid_signature_rejected_with_400_and_clear_error(self):
        with patch.dict(
            os.environ,
            {"ENVIRONMENT": "production", "RAZORPAY_KEY_ID": "", "RAZORPAY_KEY_SECRET": ""},
            clear=False,
        ):
            res = self.client.post(
                "/api/payments/verify",
                json={
                    "orderId": "order_123",
                    "paymentId": "pay_456",
                    "signature": "sig_tampered_invalid",
                },
            )
            self.assertEqual(res.status_code, 400)
            body = res.json()
            self.assertFalse(body["success"])
            self.assertIn("HMAC", body["error"])

    def test_missing_order_or_payment_id_returns_400(self):
        res = self.client.post("/api/payments/verify", json={"orderId": "order_only"})
        self.assertEqual(res.status_code, 400)
        self.assertFalse(res.json()["success"])


if __name__ == "__main__":
    unittest.main()
