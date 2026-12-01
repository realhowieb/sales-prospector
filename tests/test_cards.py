import unittest
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cards, limits, spots
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    cards = None


@unittest.skipIf(cards is None, "fastapi not installed")
class CardTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=False)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_clean(self):
        out = cards.clean({"business": " deedee's ", "website": "https://www.deedees-restaurant.com/", "phone": "(408) 261-0568", "address": "x" * 400})
        self.assertEqual((out["business"], out["website"], out["person"]), ("deedee's", "www.deedees-restaurant.com", ""))
        self.assertEqual(len(out["address"]), 300)

    def test_route(self):
        with mock.patch.object(spots, "ai_available", return_value=False):
            self.assertEqual(self.client.post("/v1/pipeline-read-card", json={"image": "eA=="}).status_code, 503)
        with mock.patch.object(spots, "ai_available", return_value=True), mock.patch.object(cards, "read_card", return_value=None):
            self.assertEqual(self.client.post("/v1/pipeline-read-card", json={"image": "eA=="}).status_code, 422)
        card = {"business": "deedee's Homestyle Restaurant", "phone": "(408) 261-0568", "address": "341 Lafayette St Suite 101, Santa Clara, CA 95050"}
        with mock.patch.object(spots, "ai_available", return_value=True), mock.patch.object(cards, "read_card", return_value=card):
            r = self.client.post("/v1/pipeline-read-card", json={"image": "eA=="})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["phone"], "(408) 261-0568")
        with mock.patch.object(spots, "ai_available", return_value=True):
            self.assertEqual(self.client.post("/v1/pipeline-read-card", json={"image": "not base64!"}).status_code, 422)


@unittest.skipIf(cards is None, "fastapi not installed")
class ListTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_read_list_route(self):
        with mock.patch.object(spots, "ai_available", return_value=False):
            self.assertEqual(self.client.post("/v1/pipeline-read-list", json={"image": "eA=="}).status_code, 503)
        rows = [{"name": "Fumi Kitchen LLC", "address": "2395 Greer Rd", "city": "Palo Alto", "zip": "94303", "phone": "",
                 "category": "Restaurants", "contact": "", "email": "", "website": ""}]
        with mock.patch.object(spots, "ai_available", return_value=True), mock.patch.object(cards, "read_list", return_value=rows):
            r = self.client.post("/v1/pipeline-read-list", json={"image": "eA=="})
        self.assertEqual(r.json()["rows"][0]["name"], "Fumi Kitchen LLC")
        with mock.patch.object(spots, "ai_available", return_value=True), mock.patch.object(cards, "read_list", return_value=None):
            self.assertEqual(self.client.post("/v1/pipeline-read-list", json={"image": "eA=="}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
