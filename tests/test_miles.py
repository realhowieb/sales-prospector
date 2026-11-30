import base64
import unittest
from datetime import date
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import limits
    from api import miles as m
    from api import tolls
    from api import spots
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    m = None

TODAY = date(2026, 11, 30)  # a Monday
TRIPS = [{"id": 1, "trip_date": "2026-11-30", "miles": 42.5, "purpose": "Knocking"},
         {"id": 2, "trip_date": "2026-11-12", "miles": 10, "purpose": "Customer visit"},
         {"id": 3, "trip_date": "2025-12-30", "miles": 99, "purpose": "Last year"}]
EXPENSES = [{"id": 1, "spent_on": "2026-11-29", "amount": 54.20, "category": "gas"},
            {"id": 2, "spent_on": "2026-03-02", "amount": 12.5, "category": "meals"},
            {"id": 3, "spent_on": "2026-03-03", "amount": 3, "category": "weird"}]


@unittest.skipIf(m is None, "fastapi not installed")
class MilesTests(unittest.TestCase):
    def test_summary(self):
        s = m.summary(TRIPS, EXPENSES, 2026, 0.70, TODAY)
        self.assertEqual((s["miles"], s["mileage_deduction"], s["expenses"], s["total_deduction"]), (52.5, 36.75, 69.7, 106.45))
        self.assertEqual(s["this_week_miles"], 42.5)
        self.assertEqual({c["category"]: c["amount"] for c in s["by_category"]}, {"gas": 54.2, "meals": 12.5, "other": 3.0})
        self.assertEqual(s["months"][10], {"month": "2026-11", "label": "Nov", "miles": 52.5, "spent": 54.2})

    def test_validation(self):
        self.assertEqual(m.clean_trip({"trip_date": "2026-11-30", "miles": "12.34", "purpose": " Knocking "})["miles"], 12.3)
        with self.assertRaises(HTTPException):
            m.clean_trip({"miles": 10, "purpose": ""})        # the IRS wants the business purpose
        with self.assertRaises(HTTPException):
            m.clean_trip({"miles": 0, "purpose": "x"})
        self.assertEqual(m.clean_expense({"amount": 5, "category": "nope"})["category"], "other")

    def test_route_suggestions(self):
        route = {"id": 7, "name": "Redwood City Tuesday", "start": {"lat": 37.4852, "lon": -122.2364},
                 "stops": [{"id": "a", "name": "Cafe A", "lat": 37.4900, "lon": -122.2300},
                           {"id": "b", "name": "Shop B", "lat": 37.5000, "lon": -122.2300},
                           {"id": "c", "name": "Not visited", "lat": 37.6, "lon": -122.3}],
                 "visits": {"a": {"outcome": "Not home", "at": "2026-11-24T18:00:00+00:00"},
                            "b": {"outcome": "Talked to owner", "at": "2026-11-24T19:00:00+00:00"}}}
        out = m.route_suggestions([route], set())
        self.assertEqual(len(out), 1)
        s = out[0]
        self.assertEqual((s["trip_date"], s["stops"], s["source_ref"], s["from_label"], s["to_label"]),
                         ("2026-11-24", 2, "route:7:2026-11-24", "Cafe A", "Shop B"))
        self.assertTrue(0.8 < s["miles"] < 1.6)
        self.assertIn("Redwood City Tuesday", s["purpose"])
        self.assertEqual(m.route_suggestions([route], {"route:7:2026-11-24"}), [])   # already logged

    def test_evening_check_offs_count_on_the_local_day(self):
        route = {"id": 1, "name": "R", "stops": [{"id": "a", "lat": 37.0, "lon": -122.0}, {"id": "b", "lat": 37.01, "lon": -122.0}],
                 "visits": {"a": {"at": "2026-11-25T03:00:00+00:00"}, "b": {"at": "2026-11-25T03:30:00+00:00"}}}  # 7 PM Pacific on the 24th
        self.assertEqual(m.route_suggestions([route], set())[0]["trip_date"], "2026-11-24")


@unittest.skipIf(m is None, "fastapi not installed")
class MilesRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        self.pro = True
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=self.pro)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_add_trip_and_free_limit(self):
        with mock.patch.object(m, "count_since", return_value=0), mock.patch.object(tolls, "count_since", return_value=0), \
                mock.patch.object(m, "create_row", side_effect=lambda s, u, t, row: {**row, "id": 9}) as create:
            r = self.client.post("/v1/miles/trips", json={"trip_date": "2026-11-30", "miles": 18.2, "purpose": "Knocking San Mateo"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(create.call_args.args[2], "miles_trips")
        self.pro = False
        with mock.patch.object(m, "count_since", return_value=m.FREE_ENTRIES_PER_MONTH - 1), mock.patch.object(tolls, "count_since", return_value=1):
            r = self.client.post("/v1/miles/expenses", json={"amount": 20, "category": "gas"})
        self.assertEqual(r.status_code, 402)

    def test_summary_route(self):
        with mock.patch.object(m, "list_rows", side_effect=lambda s, u, t, y=None: TRIPS if t == "miles_trips" else EXPENSES), \
                mock.patch.object(m, "get_rate", return_value=0.70), mock.patch.object(tolls, "list_tolls", return_value=[]):
            r = self.client.get("/v1/miles-summary", params={"year": 2026, "today": "2026-11-30"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["total_deduction"], 106.45)

    def test_receipt_reader_is_pro_and_needs_ai(self):
        img = base64.b64encode(b"\xff\xd8x").decode()
        self.pro = False
        self.assertEqual(self.client.post("/v1/miles-read-receipt", json={"image": img}).status_code, 402)
        self.pro = True
        with mock.patch.object(spots, "ai_available", return_value=True), \
                mock.patch.object(m, "read_receipt", return_value={"vendor": "Shell", "amount": 54.2, "spent_on": "2026-11-29", "category": "gas"}):
            r = self.client.post("/v1/miles-read-receipt", json={"image": img})
        self.assertEqual(r.json()["vendor"], "Shell")


if __name__ == "__main__":
    unittest.main()
