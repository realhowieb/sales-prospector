import unittest
from datetime import date
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import limits, notes, spots
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    notes = None


@unittest.skipIf(notes is None, "fastapi not installed")
class NoteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=False)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_clean_keeps_only_sensible_dates(self):
        today = date(2026, 12, 8)
        out = notes.clean({"ask_for": "  Maria,   owner ", "follow_up": "2026-12-15", "note": "x" * 900}, today)
        self.assertEqual((out["ask_for"], out["follow_up"], out["using_now"]), ("Maria, owner", "2026-12-15", ""))
        self.assertEqual(len(out["note"]), 500)
        for bad in ("2026-12-01", "2028-01-01", "next Tuesday", "2026-13-40"):
            self.assertEqual(notes.clean({"follow_up": bad}, today)["follow_up"], "", bad)

    def test_route(self):
        body = {"text": "talked to Maria the owner, uses Square, come back Tuesday with pricing", "business": "Palo Alto Sol",
                "known": {"best_time": "mornings"}}
        with mock.patch.object(spots, "ai_available", return_value=False):
            self.assertEqual(self.client.post("/v1/notes/tidy", json=body).status_code, 503)
        with mock.patch.object(spots, "ai_available", return_value=True), mock.patch.object(notes, "tidy", return_value=None):
            self.assertEqual(self.client.post("/v1/notes/tidy", json=body).status_code, 422)
        got = {"ask_for": "Maria, owner", "best_time": "mornings", "using_now": "Square", "next_step": "Bring pricing",
               "follow_up": "2026-12-15", "note": "Met Maria; open to switching from Square."}
        with mock.patch.object(spots, "ai_available", return_value=True), mock.patch.object(notes, "tidy", return_value=got) as t:
            r = self.client.post("/v1/notes/tidy", json=body)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["using_now"], "Square")
        self.assertEqual(t.call_args.args[1], "Palo Alto Sol")
        self.assertEqual(t.call_args.args[3], {"best_time": "mornings"})
        self.assertEqual(self.client.post("/v1/notes/tidy", json={"text": ""}).status_code, 422)
