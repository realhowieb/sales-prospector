import unittest
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    import trigger_leads
    from api import near
    from api.auth import User, current_user, get_settings
    from api.settings import Settings
except ImportError:  # API deps are optional for the Streamlit app's CI
    near = None

PALO_ALTO_DOWNTOWN = (37.4443, -122.1598)


@unittest.skipIf(near is None, "fastapi not installed")
class NearTests(unittest.TestCase):
    def test_miles_and_box(self):
        self.assertAlmostEqual(near.miles(37.4443, -122.1598, 37.3861, -122.0839), 5.9, delta=0.2)  # Palo Alto -> Mountain View
        s, w, n, e = near.bbox_around(37.4443, -122.1598, 1)
        self.assertAlmostEqual(near.miles(37.4443, w, 37.4443, e), 2.0, delta=0.05)
        self.assertAlmostEqual(near.miles(s, -122.1598, n, -122.1598), 2.0, delta=0.05)

    def test_nearby_cities_from_the_table(self):
        out = near.nearby_cities(*PALO_ALTO_DOWNTOWN, 5, trigger_leads.CITY_BBOXES)
        names = [c["city"] for c in out]
        self.assertIn({"city": "Palo Alto", "miles": 0.0}, out[:3])  # downtown sits where the Palo Alto, Stanford and Menlo Park boxes overlap
        self.assertIn("Menlo Park", names)
        self.assertNotIn("San Francisco", names)

    def test_places_fill_in_outside_the_table(self):
        fresno = (36.7378, -119.7871)
        places = lambda la, lo, r: [{"name": "Fresno", "lat": 36.7378, "lon": -119.7871}, {"name": "Clovis", "lat": 36.8252, "lon": -119.7029}]
        out = near.nearby_cities(*fresno, 10, trigger_leads.CITY_BBOXES, places)
        self.assertEqual([c["city"] for c in out], ["Fresno", "Clovis"])
        self.assertEqual(near.parse_places([{"lat": 1, "lon": 2, "tags": {"name": "X"}}, {"tags": {}}]), [{"name": "X", "lat": 1, "lon": 2}])


@unittest.skipIf(near is None, "fastapi not installed")
class NearRouteTests(unittest.TestCase):
    def setUp(self):
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_near_route(self):
        r = self.client.get("/v1/near", params={"lat": PALO_ALTO_DOWNTOWN[0], "lon": PALO_ALTO_DOWNTOWN[1]})
        self.assertEqual(r.status_code, 200)
        self.assertIn("Palo Alto", [c["city"] for c in r.json()["cities"]])
        self.assertEqual(self.client.get("/v1/near", params={"lat": 47.6, "lon": -122.3}).status_code, 422)  # outside California

    def test_discover_near_me_sorts_by_distance(self):
        elements = [
            {"type": "node", "id": 1, "lat": 37.4500, "lon": -122.1598, "tags": {"name": "Far Cafe", "amenity": "cafe"}},
            {"type": "node", "id": 2, "lat": 37.4445, "lon": -122.1598, "tags": {"name": "Next Door Cafe", "amenity": "cafe"}},
        ]
        with mock.patch.object(main, "discover_fetch", return_value=elements):
            r = self.client.get("/v1/discover", params={"categories": "Restaurant & Café", "lat": PALO_ALTO_DOWNTOWN[0],
                                                        "lon": PALO_ALTO_DOWNTOWN[1], "radius_mi": 1})
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["area"], "1 mile of you")
        self.assertEqual([p["name"] for p in body["prospects"]], ["Next Door Cafe", "Far Cafe"])
        self.assertLess(body["prospects"][0]["miles"], 0.05)


if __name__ == "__main__":
    unittest.main()
