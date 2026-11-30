import unittest
from datetime import date
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import today as t
    from api.auth import User, current_user, get_settings
    from api.settings import Settings
except ImportError:  # API deps are optional for the Streamlit app's CI
    t = None

TODAY = date(2026, 11, 30)


def permit(**kw):
    return {"Score": 90, "Opened": "2026-11-10", "Signal": "Build-out (TI)", "Business": "Verve Coffee", "Address": "101 University Ave",
            "City": "Palo Alto", "Value": 250000, "Status": "Plan Check", "Contractor": "Acme Builders",
            "Description": "TI for Verve Coffee, 2,400 sq ft cafe", "Permit #": "24-1001", "Chain": False,
            "Map": "https://maps.example/1", "Pitch": "Alarm", "Opener": "Hi!", **kw}


@unittest.skipIf(t is None, "fastapi not installed")
class TodayTests(unittest.TestCase):
    def test_build_out_permit(self):
        i = t.classify("permits", permit(), TODAY)
        self.assertEqual((i["id"], i["group"], i["step"], i["stage"]), ("permit-24-1001", "building", 1, "Permit filed"))
        self.assertEqual(i["opens"], "Opens ~Feb–May 2027")   # 3-6 months after Nov 10
        self.assertEqual(i["sqft"], 2400)
        self.assertEqual(i["contractor"], "Acme Builders")
        self.assertEqual(i["address"], "101 University Ave, Palo Alto")

    def test_permit_stages(self):
        self.assertEqual(t.classify("permits", permit(Status="Issued"), TODAY)["stage"], "Under construction")
        self.assertEqual(t.classify("permits", permit(Status="Final Inspection"), TODAY)["step"], 3)
        moving_in = t.classify("permits", permit(Signal="Move-in (U&O)", Opened="2026-11-20"), TODAY)
        self.assertEqual((moving_in["group"], moving_in["step"], moving_in["opens"]), ("opening", 4, "Opening any day now"))
        old = t.classify("permits", permit(Status="", Opened="2026-05-01"), TODAY)   # no status: go by age
        self.assertEqual(old["stage"], "Inspections (likely)")
        self.assertIsNone(t.classify("permits", permit(Chain=True), TODAY))

    def test_window_label(self):
        self.assertEqual(t.window_label(date(2027, 2, 1), date(2027, 2, 20), TODAY), "Opens ~Feb 2027")
        self.assertEqual(t.window_label(date(2026, 12, 1), date(2027, 3, 1), TODAY), "Opens ~Dec 2026–Mar 2027")
        self.assertEqual(t.window_label(date(2026, 10, 1), date(2026, 11, 1), TODAY), "Should be open by now")

    def test_licenses_news_map(self):
        lic = t.classify("licenses", {"Business": "Tacos Uno", "Trigger": "Pending license — opening soon or new owner",
                                      "Person to ask for": "Maria Lopez", "Type": "Restaurant", "ABC file #": "777",
                                      "Address": "5 Main St", "City": "San Mateo", "Licensed": None}, TODAY)
        self.assertEqual((lic["id"], lic["group"], lic["stage"], lic["ask_for"]), ("abc-777", "opening", "Liquor license pending", "Maria Lopez"))
        move = t.classify("news", {"Signal": "Moving / HQ", "Headline": "Acme moves HQ to 40,000 square feet in Menlo Park",
                                   "City": "Menlo Park", "Date": "2026-11-28", "Link": "https://news.example/a"}, TODAY)
        self.assertEqual((move["group"], move["sqft"]), ("moving", 40000))
        self.assertEqual(t.classify("news", {"Signal": "Opening", "Headline": "x", "Link": "l"}, TODAY)["group"], "opening")
        osm = t.classify("map", {"Business": "Glow Salon", "Kind": "Salon", "Added": "2026-11-25", "OSM id": "node/5",
                                 "lat": 37.4, "lon": -122.1}, TODAY)
        self.assertEqual((osm["id"], osm["group"], osm["lat"]), ("osm-node/5", "opening", 37.4))
        self.assertIsNone(t.classify("map", {"Business": "Starbucks", "Note": "Chain"}, TODAY))

    def test_news_id_matches_the_website(self):
        # djb2 of the link in base 36, the same as hash() in web/src/app/page.tsx
        h = 5381
        for ch in "https://news.example/a":
            h = ((h << 5) + h + ord(ch)) & 0xFFFFFFFF
        digits, out = "0123456789abcdefghijklmnopqrstuvwxyz", ""
        while True:
            h, r = divmod(h, 36)
            out = digits[r] + out
            if not h:
                break
        self.assertEqual(t.news_id("https://news.example/a"), f"news-{out}")

    def test_feed_sorts_newest_first_and_keys_change_with_stage(self):
        items = t.feed("permits", [permit(**{"Permit #": "a", "Opened": "2026-10-01"}), permit(**{"Permit #": "b"})], TODAY)
        self.assertEqual([i["id"] for i in items], ["permit-b", "permit-a"])
        self.assertNotEqual(t.fingerprint({**items[0], "step": 1}), t.fingerprint({**items[0], "step": 2}))


@unittest.skipIf(t is None, "fastapi not installed")
class TodayRouteTests(unittest.TestCase):
    def setUp(self):
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_route(self):
        with mock.patch.dict(main.TODAY_LOADERS, {"permits": lambda c: [permit(), permit(**{"Permit #": "old", "Status": "Finaled", "Opened": "2026-01-05"})]}):
            r = self.client.get("/v1/today", params={"source": "permits", "cities": "Palo Alto", "today": "2026-11-30"})
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual([i["id"] for i in body["items"]], ["permit-24-1001"])   # the finished job is dropped
        self.assertEqual(body["covered"], ["Palo Alto"])
        self.assertTrue(body["items"][0]["key"])
        self.assertEqual(self.client.get("/v1/today", params={"source": "nope", "cities": "Palo Alto"}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
