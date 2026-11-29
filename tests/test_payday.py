import unittest
from datetime import date
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cache, payday
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    payday = None

TODAY = date(2026, 11, 15)
SALES = [
    {"id": 1, "sold_on": "2026-11-02", "customer": "Lopez", "commission": 400, "status": "paid", "paid_on": "2026-11-10"},
    {"id": 2, "sold_on": "2026-11-05", "customer": "Kim", "commission": 600, "status": "pending",
     "expected_pay_date": "2026-11-30"},
    {"id": 3, "sold_on": "2026-11-06", "customer": "Ng", "commission": 300, "status": "cancelled"},
    {"id": 4, "sold_on": "2026-11-07", "customer": "Ross", "commission": 250, "status": "clawed_back", "paid_on": "2026-11-09"},
    {"id": 5, "sold_on": "2026-10-20", "customer": "Diaz", "commission": 500, "status": "pending",
     "expected_pay_date": "2026-11-01", "prospect_id": "osm:1"},
]


@unittest.skipIf(payday is None, "fastapi not installed")
class SummaryTests(unittest.TestCase):
    def test_month_totals(self):
        s = payday.summarize(SALES, {"monthly_goal": 3000, "tax_rate": 25}, TODAY)
        self.assertEqual(s["month"], "2026-11")
        self.assertEqual(s["earned"], 1000.0)      # paid + pending; cancelled and clawed back count nothing
        self.assertEqual(s["closes"], 2)
        self.assertEqual(s["paid"], 400.0)
        self.assertEqual(s["clawed_back"], 250.0)
        self.assertEqual(s["owed"], 1100.0)        # every pending sale, any month
        self.assertEqual(s["overdue_count"], 1)    # Diaz was due Nov 1
        self.assertEqual(s["tax_set_aside"], 100.0)
        self.assertEqual(s["forecast"], 2000.0)    # $1,000 in 15 of 30 days

    def test_goal_and_closes_needed(self):
        s = payday.summarize(SALES, {"monthly_goal": 3000, "tax_rate": 25}, TODAY)
        self.assertEqual(s["goal_remaining"], 2000.0)
        self.assertEqual(s["avg_commission"], 500.0)  # 400, 600, 500 over the last 90 days
        self.assertEqual(s["closes_to_goal"], 4)
        self.assertAlmostEqual(s["goal_pct"], 33.3)

    def test_no_goal_and_past_month(self):
        s = payday.summarize(SALES, {"monthly_goal": 0, "tax_rate": 25}, TODAY, "2026-10")
        self.assertIsNone(s["goal_pct"])
        self.assertIsNone(s["closes_to_goal"])
        self.assertEqual(s["earned"], 500.0)
        self.assertEqual(s["forecast"], 500.0)     # past months aren't projected
        self.assertEqual([h["month"] for h in s["history"]][-2:], ["2026-09", "2026-10"])

    def test_upcoming_sorted_by_pay_date(self):
        s = payday.summarize(SALES, {}, TODAY)
        self.assertEqual([u["id"] for u in s["upcoming"]], [5, 2])

    def test_bad_month(self):
        with self.assertRaises(HTTPException):
            payday.summarize(SALES, {}, TODAY, "November")

    def test_clean_sale(self):
        sale = payday.clean_sale({"customer": "A", "commission": "120.456", "status": "paid", "sold_on": "2026-11-01"})
        self.assertEqual(sale["commission"], 120.46)
        self.assertIsNotNone(sale["paid_on"])      # marking paid fills in today
        sale = payday.clean_sale({"status": "pending", "paid_on": "2026-11-01"})
        self.assertIsNone(sale["paid_on"])
        with self.assertRaises(HTTPException):
            payday.clean_sale({"status": "maybe"})

    def test_won_not_logged(self):
        pipeline = [{"prospect_id": "osm:1", "name": "Diaz", "stage": "Won"},
                    {"prospect_id": "osm:2", "name": "Park", "stage": "Won"},
                    {"prospect_id": "osm:3", "name": "Lee", "stage": "Contacted"}]
        self.assertEqual([d["prospect_id"] for d in payday.won_not_logged(pipeline, SALES)], ["osm:2"])


@unittest.skipIf(payday is None, "fastapi not installed")
class PaydayRouteTests(unittest.TestCase):
    def setUp(self):
        cache.clear()
        main.app.dependency_overrides[current_user] = lambda: User("u-1", "rep@example.com")
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)
        self.count = mock.patch.object(payday, "count_logged_since", return_value=0)
        self.count.start()
        self.addCleanup(self.count.stop)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_requires_sign_in(self):
        main.app.dependency_overrides.pop(current_user)
        self.assertEqual(self.client.get("/v1/payday/summary").status_code, 401)

    def test_create_is_scoped_to_user(self):
        resp = mock.Mock(status_code=201)
        resp.json.return_value = [{"id": 9, "customer": "Kim", "commission": 600, "status": "pending"}]
        with mock.patch.object(payday.requests, "post", return_value=resp) as post:
            r = self.client.post("/v1/payday/sales", json={"customer": "Kim", "commission": 600, "prospect_id": "osm:2"})
        self.assertEqual(r.status_code, 200)
        row = post.call_args.kwargs["json"][0]
        self.assertEqual(row["owner_user_id"], "u-1")
        self.assertEqual(row["prospect_id"], "osm:2")

    def test_negative_commission_rejected(self):
        r = self.client.post("/v1/payday/sales", json={"commission": -5})
        self.assertEqual(r.status_code, 422)

    def test_update_other_users_sale_is_404(self):
        resp = mock.Mock(status_code=200)
        resp.json.return_value = []
        with mock.patch.object(payday.requests, "patch", return_value=resp) as patch:
            r = self.client.put("/v1/payday/sales/5", json={"commission": 1})
        self.assertEqual(r.status_code, 404)
        self.assertEqual(patch.call_args.kwargs["params"]["owner_user_id"], "eq.u-1")

    def test_summary_route(self):
        with mock.patch.object(payday, "list_sales", return_value=SALES), \
                mock.patch.object(payday, "list_payouts", return_value=[]), \
                mock.patch.object(payday, "get_settings_row", return_value={"monthly_goal": 0, "tax_rate": 20}):
            r = self.client.get("/v1/payday/summary", params={"month": "2026-11"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["earned"], 1000.0)

    def test_one_payment_paid_moves_from_owed_to_paid(self):
        sales = [{"id": 1, "customer": "Mo's Deli", "sold_on": "2026-11-24", "commission": 2000, "status": "pending",
                  "expected_pay_date": "2026-11-24", "paid_on": None}]
        payouts = [{"id": 10, "sale_id": 1, "label": "At signing", "amount": 200, "expected_on": "2026-11-24",
                    "status": "paid", "paid_on": "2026-11-26"},
                   {"id": 11, "sale_id": 1, "label": "At install", "amount": 800, "expected_on": "2026-11-25", "status": "pending"},
                   {"id": 12, "sale_id": 1, "label": "60 days later", "amount": 1000, "expected_on": "2027-01-23", "status": "pending"}]
        s = payday.summarize(sales, {"tax_rate": 25}, date(2026, 11, 29), payouts=payouts)
        self.assertEqual((s["earned"], s["paid"], s["owed"], s["tax_set_aside"]), (2000.0, 200.0, 1800.0, 50.0))
        self.assertEqual(s["overdue_count"], 1)  # the install payment was due Nov 25
        self.assertEqual(s["upcoming"][0]["label"], "At install")


if __name__ == "__main__":
    unittest.main()
