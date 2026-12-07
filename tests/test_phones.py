import unittest
from types import SimpleNamespace
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import limits, phones as ph, spots
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    ph = None

SOL = {"id": "node/9", "name": "Palo Alto Sol", "address": "408 South California Avenue", "city": "Palo Alto", "lat": 37.4269, "lon": -122.1439}
GELATO = {"id": "import-gelato", "name": "Classico Gelato", "address": "241 Castro St, Mountain View 94041", "city": "Mountain View", "lat": None, "lon": None}
OSM = [
    {"type": "node", "id": 1, "lat": 37.42695, "lon": -122.14385, "tags": {"name": "Palo Alto Sol", "phone": "+1-650-328-8840",
                                                                       "addr:housenumber": "408", "addr:street": "South California Avenue",
                                                                       "opening_hours": "Mo-Sa 11:00-21:00"}},
    {"type": "node", "id": 2, "lat": 37.4271, "lon": -122.1441, "tags": {"name": "Sol Nail Spa", "phone": "+1 650 555 0100"}},
]


@unittest.skipIf(ph is None, "fastapi not installed")
class PhoneTests(unittest.TestCase):
    def test_tidy_phone(self):
        self.assertEqual(ph.tidy_phone("+1-650-328-8840"), "(650) 328-8840")
        self.assertEqual(ph.tidy_phone("650.969.2900; 650 555 0000"), "(650) 969-2900")
        for bad in ("", "Not Available", "12345", "+44 20 7946 0958", "(150) 328-8840"):
            self.assertEqual(ph.tidy_phone(bad), "", bad)

    def test_match_osm_needs_name_and_place(self):
        found = ph.match_osm([SOL, {**SOL, "id": "x", "name": "Sunrise Bakery"}], OSM)
        self.assertEqual(found, {"node/9": {"phone": "(650) 328-8840", "hours": "Mo-Sa 11:00-21:00", "source": "map"}})   # the nail spa nearby isn't Sol

    def test_web_lookup_checks_the_answer(self):
        text = 'Done. {"results": [{"id": "import-gelato", "phone": "+1 650 969 2900", "hours": "Daily 12:00-22:00", "source": "classicogelato.com"},' \
               ' {"id": "made-up", "phone": "650 555 0101", "source": "x"}, {"id": "node/9", "phone": "unknown", "source": ""}]}'
        reply = SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text=text)])
        fake = mock.Mock()
        fake.messages.create.return_value = reply
        with mock.patch.dict("os.environ", {"ANTHROPIC_API_KEY": "k"}), mock.patch("anthropic.Anthropic", return_value=fake):
            out = ph.web_lookup([GELATO, SOL])
        self.assertEqual(out, {"import-gelato": {"phone": "(650) 969-2900", "hours": "Daily 12:00-22:00", "source": "web", "where": "classicogelato.com"}})
        tools = fake.messages.create.call_args.kwargs["tools"]
        self.assertEqual(tools[0]["type"], "web_search_20260209")


@unittest.skipIf(ph is None, "fastapi not installed")
class PhoneRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        self.pro = True
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=self.pro)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_lookup(self):
        self.pro = False
        self.assertEqual(self.client.post("/v1/phones/lookup", json={"leads": [SOL]}).status_code, 402)
        self.pro = True
        with mock.patch.object(main, "overpass", return_value=OSM), mock.patch.object(spots, "ai_available", return_value=True), \
                mock.patch.object(ph, "web_lookup", return_value={"import-gelato": {"phone": "(650) 969-2900", "source": "web", "where": "x"}}) as web:
            r = self.client.post("/v1/phones/lookup", json={"leads": [SOL, GELATO]})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(set(r.json()["found"]), {"node/9", "import-gelato"})
        self.assertEqual([l["id"] for l in web.call_args.args[0]], ["import-gelato"])   # only what the map didn't have
        self.assertEqual(r.json()["not_found"], [])


if __name__ == "__main__":
    unittest.main()
