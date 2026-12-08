import unittest
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cache, limits
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    cache = None


@unittest.skipIf(cache is None, "fastapi not installed")
class StaleTests(unittest.TestCase):
    def setUp(self):
        cache.clear()

    def test_busy_server_gets_the_last_good_answer(self):
        busy = HTTPException(503, "the free map-data servers are busy")
        with mock.patch.object(cache.time, "time", return_value=1000):
            self.assertEqual(cache.cached_or_stale("k", 60, lambda: [1, 2]), ([1, 2], None))
        calls = []
        def down():
            calls.append(1)
            raise busy
        with mock.patch.object(cache.time, "time", return_value=5000):           # expired; the server is busy
            self.assertEqual(cache.cached_or_stale("k", 60, down), ([1, 2], 1000))
            self.assertEqual(cache.cached_or_stale("k", 60, down), ([1, 2], 1000))  # not asked again right away
        self.assertEqual(len(calls), 1)
        with mock.patch.object(cache.time, "time", return_value=6000):           # back up: fresh again
            self.assertEqual(cache.cached_or_stale("k", 60, lambda: [3]), ([3], None))

    def test_nothing_to_fall_back_on_raises(self):
        with self.assertRaises(HTTPException):
            cache.cached_or_stale("new", 60, lambda: (_ for _ in ()).throw(HTTPException(503, "busy")))
        with mock.patch.object(cache.time, "time", return_value=0):
            cache.cached_or_stale("old", 60, lambda: [1])
        with mock.patch.object(cache.time, "time", return_value=8 * 86400), self.assertRaises(HTTPException):
            cache.cached_or_stale("old", 60, lambda: (_ for _ in ()).throw(HTTPException(503, "busy")))   # a week is too old


@unittest.skipIf(cache is None, "fastapi not installed")
class DiscoverStaleTests(unittest.TestCase):
    def setUp(self):
        cache.clear()
        limits.reset()
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_discover_says_when_results_are_older(self):
        el = [{"type": "node", "id": 1, "lat": 37.44, "lon": -122.16, "tags": {"name": "Palo Alto Sol", "amenity": "restaurant"}}]
        params = {"metro": "Peninsula, CA", "categories": "Restaurant & Café"}
        with mock.patch.object(main, "discover_fetch", return_value=el):
            r = self.client.get("/v1/discover", params=params)
        self.assertIsNone(r.json()["stale_since"])
        cache._store.clear()   # the hour is up
        with mock.patch.object(main, "discover_fetch", side_effect=HTTPException(503, "busy")):
            r = self.client.get("/v1/discover", params=params)
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["stale_since"])
        self.assertEqual(r.json()["prospects"][0]["name"], "Palo Alto Sol")


if __name__ == "__main__":
    unittest.main()
