import unittest
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import closer, limits, pipeline, spots, visits
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    main = None


@unittest.skipIf(main is None, "fastapi not installed")
class BusinessTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_likely_city(self):
        self.assertFalse(main.likely_city({"lat": 37.3943, "lon": -122.0787}, "palo alto"))   # downtown Mountain View
        self.assertTrue(main.likely_city({"lat": 37.4269, "lon": -122.1439}, "palo alto"))    # California Ave, Palo Alto
        self.assertTrue(main.likely_city({"lat": 37.4269, "lon": -122.1439}, "somewhere"))    # unknown city: keep

    def test_profile(self):
        entry = {"prospect_id": "node/9", "name": "Palo Alto Sol", "stage": "Contacted", "address": "408 South California Avenue",
                 "lat": 37.4269, "lon": -122.1439, "note": "", "next_follow_up": "2026-12-03"}
        permit = {"Permit #": "P1", "Address": "408 S California Ave", "City": "Palo Alto", "Business": "Palo Alto Sol",
                  "Signal": "Build-out (TI)", "Status": "Issued", "Description": "patio remodel", "Opened": "2026-11-20"}
        loaders = {"permits": lambda c: [permit], "licenses": lambda c: [], "map": lambda c: [], "news": lambda c: []}
        with mock.patch.object(pipeline, "list_entries", return_value=[entry]), \
                mock.patch.object(visits, "list_visits", return_value=[{"prospect_id": "node/9", "outcome": "Talked to owner", "local_date": "2026-11-30"},
                                                                      {"prospect_id": "node/1", "outcome": "Not home", "local_date": "2026-11-30"}]), \
                mock.patch.object(closer, "list_quotes", return_value=[{"id": 3, "prospect_id": "node/9", "title": "Cameras", "status": "open", "total": 2400}]), \
                mock.patch.object(spots, "list_spots", return_value=[]), mock.patch.dict(main.SPOT_LOADERS, loaders):
            r = self.client.get("/v1/business", params={"id": "node/9", "city": "Palo Alto"})
        self.assertEqual(r.status_code, 200, r.text)
        b = r.json()
        self.assertEqual(b["entry"]["name"], "Palo Alto Sol")
        self.assertEqual([v["outcome"] for v in b["visits"]], ["Talked to owner"])
        self.assertEqual(b["quotes"][0]["title"], "Cameras")
        self.assertEqual(b["activity"][0]["source"], "Building permit")      # 408 South California Avenue == 408 S California Ave
        self.assertTrue(b["watchable"])


if __name__ == "__main__":
    unittest.main()
