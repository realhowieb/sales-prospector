import unittest
from datetime import date
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import limits, spots
    from api import miles as m
    from api import tolls as t
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    t = None

TODAY = date(2026, 11, 30)


def toll(**over):
    row = {"id": 1, "kind": "toll", "occurred_on": "2026-11-20", "agency": "FasTrak", "plate": "8ABC123", "notice_no": "T-1",
           "amount": 25.0, "penalty": 0.0, "due_on": "2026-12-02", "status": "unpaid", "paid_on": None, "business": True, "note": None}
    row.update(over)
    return row


@unittest.skipIf(t is None, "fastapi not installed")
class TollLogicTests(unittest.TestCase):
    def test_clean(self):
        row = t.clean_toll({"kind": "violation", "amount": 32.5, "penalty": 25, "plate": " 8abc123 ", "status": "paid"}, TODAY)
        self.assertEqual((row["plate"], row["paid_on"], row["occurred_on"]), ("8ABC123", "2026-11-30", "2026-11-30"))
        for bad in ({"amount": 0}, {"amount": 10, "penalty": 20}):
            with self.assertRaises(HTTPException):
                t.clean_toll(bad, TODAY)
        self.assertIsNone(t.clean_toll({"amount": 5, "status": "unpaid", "paid_on": "2026-11-01"}, TODAY)["paid_on"])

    def test_deductible_leaves_out_fines(self):
        self.assertEqual(t.deductible(toll(status="paid")), 25.0)
        self.assertEqual(t.deductible(toll(status="paid", kind="violation", amount=32.5, penalty=25)), 7.5)   # the toll, not the penalty
        self.assertEqual(t.deductible(toll(status="paid", kind="ticket", amount=60, penalty=60)), 0)          # tickets are fines
        self.assertEqual(t.deductible(toll(status="paid", business=False)), 0)
        self.assertEqual(t.deductible(toll()), 0)                                                            # not paid yet
        yt = t.year_totals([toll(status="paid", paid_on="2026-11-21", kind="violation", amount=32.5, penalty=25),
                            toll(status="paid", paid_on="2026-10-01", kind="ticket", amount=60, penalty=60)], 2026)
        self.assertEqual(yt, {"deductible": 7.5, "fines": 85.0, "paid": 92.5})

    def test_stages_and_overview(self):
        self.assertEqual(t.stage(toll(due_on="2026-12-02"), TODAY), "soon")
        self.assertEqual(t.stage(toll(due_on="2026-11-29"), TODAY), "overdue")
        self.assertIsNone(t.stage(toll(due_on="2026-12-20"), TODAY))
        self.assertIsNone(t.stage(toll(due_on="2026-11-29", status="disputed"), TODAY))
        o = t.overview([toll(), toll(id=2, due_on="2026-11-01", amount=10), toll(id=3, due_on=None, amount=5)], TODAY)
        self.assertEqual((o["unpaid"], o["unpaid_count"], o["due_soon"], o["overdue"]), (40.0, 3, 1, 1))

    def test_summary_counts_paid_business_tolls(self):
        s = m.summary([], [], 2026, 0.7, TODAY, [toll(status="paid", paid_on="2026-11-21"), toll(id=2, status="paid", paid_on="2026-11-22", kind="ticket", amount=60, penalty=60)])
        self.assertEqual(s["expenses"], 25.0)
        self.assertEqual(s["by_category"], [{"category": "tolls", "label": "Tolls & parking", "amount": 25.0}])
        self.assertEqual(s["tolls"], {"deductible": 25.0, "fines": 60.0})

    def test_reminders_once_per_stage(self):
        rows = [{**toll(), "owner_user_id": "u-1", "owner_email": "rep@example.com", "reminded_stage": None},
                {**toll(id=2, due_on="2026-11-25"), "owner_user_id": "u-1", "owner_email": "rep@example.com", "reminded_stage": "soon"},
                {**toll(id=3, due_on="2026-11-25"), "owner_user_id": "u-1", "owner_email": "rep@example.com", "reminded_stage": "overdue"}]
        got = mock.Mock(status_code=200, json=lambda: rows, text="")
        from api import digest
        with mock.patch.object(t.requests, "get", return_value=got), mock.patch.object(t.requests, "patch") as patch, \
                mock.patch.object(digest, "send_email") as send:
            report = t.send_reminders(SETTINGS, TODAY)
        self.assertEqual((report["emailed"], report["tolls"]), (1, 2))      # id 3 was already told it's overdue
        subject = send.call_args.args[2]
        self.assertIn("1 toll overdue", subject)
        self.assertEqual(sorted(c.kwargs["json"]["reminded_stage"] for c in patch.call_args_list), ["overdue", "soon"])


@unittest.skipIf(t is None, "fastapi not installed")
class TollRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        self.pro = True
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=self.pro)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_list_add_and_free_limit(self):
        # Pin the server's date too: it ignores a sent date more than a day from its own clock.
        with mock.patch.object(t, "list_tolls", return_value=[toll()]), mock.patch.object(main, "local_today", return_value=TODAY):
            r = self.client.get("/v1/miles/tolls", params={"today": "2026-11-30"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["overview"]["due_soon"], 1)
        with mock.patch.object(m, "count_since", return_value=0), mock.patch.object(t, "count_since", return_value=0), \
                mock.patch.object(t, "create_toll", side_effect=lambda s, u, row: {**row, "id": 4}) as create:
            r = self.client.post("/v1/miles/tolls", json={"kind": "violation", "amount": 32.5, "penalty": 25, "due_on": "2026-12-10"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(create.call_args.args[2]["kind"], "violation")
        self.pro = False
        with mock.patch.object(m, "count_since", return_value=20), mock.patch.object(t, "count_since", return_value=10):
            self.assertEqual(self.client.post("/v1/miles/tolls", json={"amount": 5}).status_code, 402)

    def test_trips_and_expenses_routes_still_work(self):
        with mock.patch.object(m, "list_rows", return_value=[]):
            self.assertEqual(self.client.get("/v1/miles/trips").status_code, 200)
        self.assertEqual(self.client.get("/v1/miles/nope").status_code, 422)

    def test_notice_reader_is_pro_and_needs_ai(self):
        self.pro = False
        self.assertEqual(self.client.post("/v1/miles-read-toll", json={"image": "eA=="}).status_code, 402)
        self.pro = True
        with mock.patch.object(spots, "ai_available", return_value=False):
            self.assertEqual(self.client.post("/v1/miles-read-toll", json={"image": "eA=="}).status_code, 503)
        with mock.patch.object(spots, "ai_available", return_value=True), \
                mock.patch.object(t, "read_notice", return_value={"kind": "violation", "amount": 32.5}):
            r = self.client.post("/v1/miles-read-toll", json={"image": "eA=="})
        self.assertEqual(r.json()["kind"], "violation")


if __name__ == "__main__":
    unittest.main()
