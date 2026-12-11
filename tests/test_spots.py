import base64
import unittest
from datetime import date
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import limits
    from api import spots as sp
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    sp = None

SPOT = {"id": 3, "owner_user_id": "u-1", "address": "101 University Avenue, Suite 2", "city": "Palo Alto", "lat": 37.4443,
        "lon": -122.1598, "status": "watching", "matches": [], "created_at": "2026-11-01T18:00:00Z",
        "broker_name": "Dana Kim", "broker_company": "Cornish & Carey", "broker_phone": "650-555-0100"}
ROWS = {
    "permits": [{"Address": "101 University Ave", "City": "Palo Alto", "Permit #": "24-9", "Business": "Verve Coffee",
                 "Signal": "Build-out (TI)", "Status": "Plan Check", "Description": "TI for cafe", "Opened": "2026-11-20", "Map": "m"},
                {"Address": "1010 University Ave", "City": "Palo Alto", "Permit #": "24-10"},            # different building
                {"Address": "101 University Ave", "City": "San Jose", "Permit #": "24-11"}],             # different city
    "licenses": [{"Address": "101 University Ave", "City": "Palo Alto", "ABC file #": "55", "Business": "Verve Coffee",
                  "Type": "Restaurant", "Trigger": "Pending license", "Person to ask for": "Ana Cruz"}],
    "map": [{"OSM id": "node/9", "Business": "Glow Salon", "Kind": "Salon", "Added": "2026-11-25", "lat": 37.4446, "lon": -122.1598},
            {"OSM id": "node/8", "Business": "Old Shop", "Added": "2026-10-01", "lat": 37.4443, "lon": -122.1598}],   # before the spot
    "news": [{"Headline": "Verve Coffee to open at 101 University in Palo Alto", "Link": "https://n/1", "Date": "2026-11-28", "Source": "PA Online"}],
}


@unittest.skipIf(sp is None, "fastapi not installed")
class SpotTests(unittest.TestCase):
    def test_address_key(self):
        self.assertEqual(sp.address_key("101 University Avenue, Suite 2, Palo Alto"), "101 university")
        self.assertEqual(sp.address_key("101 UNIVERSITY AVE #200"), "101 university")
        self.assertEqual(sp.address_key("2633 N. El Camino Real"), "2633 el")
        self.assertEqual(sp.address_key("University Ave"), "")
        self.assertEqual(sp.address_key(None), "")

    def test_find_matches(self):
        found = sp.find_matches(SPOT, ROWS)
        self.assertEqual([m["key"] for m in found], ["permit:24-9", "abc:55", "osm:node/9", "news:https://n/1"])
        self.assertIn("ask for Ana Cruz", found[1]["detail"])

    def test_merge_keeps_first_found_date(self):
        found = sp.find_matches(SPOT, ROWS)
        merged, new = sp.merge_matches([], found, date(2026, 11, 30))
        self.assertEqual(len(new), 4)
        merged2, new2 = sp.merge_matches(merged, found, date(2026, 12, 1))
        self.assertEqual((len(merged2), new2), (4, []))
        self.assertEqual(merged2[0]["found_on"], "2026-11-30")

    def test_check_saves_and_flips_status(self):
        load = {k: (lambda rows: (lambda cities: rows))(v) for k, v in ROWS.items()}
        with mock.patch.object(sp, "update_spot") as upd:
            out = sp.check(SETTINGS, [dict(SPOT), {**SPOT, "id": 4, "status": "closed"}], load, date(2026, 11, 30))
        self.assertEqual(len(out), 1)
        self.assertEqual(upd.call_args.args[3]["status"], "tenant_found")
        self.assertEqual(len(upd.call_args.args[3]["matches"]), 4)

    def test_clean_spot(self):
        self.assertEqual(sp.clean_spot({"address": " 5 Main St ", "kind": "weird", "lat": "37.1"}),
                         {"address": "5 Main St", "kind": "for_lease", "lat": 37.1})
        with self.assertRaises(Exception):
            sp.clean_spot({"address": ""})

    def test_email(self):
        subject, text, body = sp.email_for([{"spot": SPOT, "new": sp.find_matches(SPOT, ROWS)[:1]}])
        self.assertEqual(subject, "🔔 Something's moving into 101 University Avenue, Suite 2")
        self.assertIn("Building permit: Verve Coffee", text)
        self.assertIn("Leasing contact: Dana Kim · Cornish & Carey · 650-555-0100", text)
        self.assertIn("/spots/", body)


@unittest.skipIf(sp is None, "fastapi not installed")
class SpotRouteTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        main.app.dependency_overrides[current_user] = lambda: User(id="u-1", email="rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_create(self):
        with mock.patch.object(sp, "list_spots", return_value=[]), \
                mock.patch.object(sp, "create_spot", side_effect=lambda s, u, spot: {**spot, "id": 1}) as create:
            r = self.client.post("/v1/spots", json={"address": "101 University Ave", "city": "Palo Alto", "kind": "for_lease",
                                                    "broker_phone": "650-555-0100"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(create.call_args.args[2]["broker_phone"], "650-555-0100")

    def test_read_sign_off_without_a_key(self):
        img = base64.b64encode(b"\xff\xd8fakejpeg").decode()
        with mock.patch.dict("os.environ", {}, clear=False):
            with mock.patch.object(sp, "ai_available", return_value=False):
                r = self.client.post("/v1/spots/read-sign", json={"image": img})
        self.assertEqual(r.status_code, 503)

    def test_read_sign(self):
        img = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8fakejpeg").decode()
        reading = {"broker_name": "Dana Kim", "broker_company": "Cornish & Carey", "broker_phone": "650-555-0100",
                   "broker_email": "", "note": "2,400 sf", "kind": "for_lease"}
        with mock.patch.object(sp, "ai_available", return_value=True), \
                mock.patch.object(sp, "read_sign", return_value=reading) as rs:
            r = self.client.post("/v1/spots/read-sign", json={"image": img})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["broker_phone"], "650-555-0100")
        self.assertEqual(rs.call_args.args[0], b"\xff\xd8fakejpeg")   # the data: prefix is stripped

    def test_sign_fields_keep_long_notes(self):
        note = ("Coming soon: Auntea Jenny, first store in Palo Alto; globally 9,000+ stores. "
                "Contact email listed under contact us: franchise@example.com, call for hours. ") * 2
        out = sp.sign_fields({"is_sign": True, "kind": "coming_soon", "note": note, "broker_name": "x" * 200, "address": "a" * 400})
        self.assertGreater(len(note.strip()), 120)
        self.assertEqual(out["note"], note.strip()[:300])          # was cut at 120 characters
        self.assertEqual(len(out["address"]), 300)
        self.assertEqual(len(out["broker_name"]), 120)
        self.assertEqual(out["kind"], "coming_soon")
        self.assertIsNone(sp.sign_fields({"kind": "billboard"})["kind"])

    def test_check_route(self):
        with mock.patch.object(sp, "list_spots", return_value=[dict(SPOT)]), \
                mock.patch.dict(main.SPOT_LOADERS, {k: (lambda rows: (lambda c: rows))(v) for k, v in ROWS.items()}), \
                mock.patch.object(sp, "update_spot"):
            r = self.client.post("/v1/spots/check", params={"today": "2026-11-30"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.json()["new"][0]["matches"]), 4)


if __name__ == "__main__":
    unittest.main()
