import unittest
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cache
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    main = None

from tests.test_permits import PERMIT_CSV
from tests.test_trigger_leads import CSV


@unittest.skipIf(main is None, "fastapi not installed")
class ApiTests(unittest.TestCase):
    def setUp(self):
        cache.clear()
        main.app.dependency_overrides[current_user] = lambda: User("u-1", "rep@example.com", pro=True)
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_health_is_public(self):
        main.app.dependency_overrides.clear()
        self.assertEqual(self.client.get("/healthz").json()["ok"], True)

    def test_pipeline_accepts_discover_ids_with_a_slash(self):
        with mock.patch.object(main.pipe, "has_entry", return_value=True), \
                mock.patch.object(main.pipe, "upsert_entry", side_effect=lambda s, u, pid, e: {"prospect_id": pid}) as up, \
                mock.patch.object(main.pipe, "delete_entry") as de:
            r = self.client.put("/v1/pipeline/node%2F123", json={"name": "KY's Auto Repair"})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(up.call_args.args[2], "node/123")
            self.assertEqual(self.client.delete("/v1/pipeline/way%2F45").json(), {"deleted": "way/45"})
        self.assertEqual(de.call_args.args[2], "way/45")

    def test_v1_requires_sign_in(self):
        main.app.dependency_overrides.pop(current_user)
        r = self.client.get("/v1/me")
        self.assertEqual(r.status_code, 401)

    def test_licenses_from_abc_file(self):
        with mock.patch.object(main, "abc_csv", return_value=CSV):
            r = self.client.get("/v1/leads/licenses", params={"cities": "Mountain View, Menlo Park", "days": 180})
        self.assertEqual(r.status_code, 200)
        names = [x["Business"] for x in r.json()["leads"]]
        self.assertEqual(names[0], "Little Sheep")
        self.assertIn("Tonys Pizza", names)
        self.assertNotIn("Safeway #2948", names)  # chains hidden by default

    def test_preset_territory_and_city_limits(self):
        with mock.patch.object(main, "abc_csv", return_value=CSV):
            r = self.client.get("/v1/leads/licenses", params={"cities": "Peninsula (Belmont → Mountain View)"})
        self.assertIn("Belmont", r.json()["cities"])
        r = self.client.get("/v1/leads/licenses", params={"cities": ",".join(f"City{i}" for i in range(30))})
        self.assertEqual(r.status_code, 422)

    def test_news_is_cached(self):
        fake = mock.Mock(return_value=[{"Headline": "Shop opens in Palo Alto", "Score": 90}])
        with mock.patch.object(main, "news", fake):
            self.client.get("/v1/leads/news", params={"cities": "Palo Alto"})
            r = self.client.get("/v1/leads/news", params={"cities": "Palo Alto"})
        self.assertEqual(r.json()["count"], 1)
        fake.assert_called_once()

    def test_new_on_map_hides_chains(self):
        els = [
            {"type": "node", "id": 1, "version": 1, "tags": {"name": "Tanya's Hair Design", "shop": "hairdresser"}},
            {"type": "node", "id": 2, "version": 1, "tags": {"name": "Panda Express", "amenity": "fast_food"}},
        ]
        with mock.patch.object(main, "territory_bbox", return_value=(37.3, -122.2, 37.5, -122.0)), \
                mock.patch.object(main, "overpass", return_value=els):
            r = self.client.get("/v1/leads/new-on-map", params={"cities": "Palo Alto"})
        self.assertEqual([x["Business"] for x in r.json()["leads"]], ["Tanya's Hair Design"])

    def test_new_on_map_keeps_the_territorys_own_cities(self):
        # The East Bay's search rectangle crosses the water: Peninsula listings come back and are dropped.
        rows = [{"Business": "Oakland Deli", "City": "Oakland", "lat": 37.80, "lon": -122.27},
                {"Business": "Redwood Salon", "City": "Redwood City", "lat": 37.48, "lon": -122.23},
                {"Business": "No City, In Berkeley", "City": "", "lat": 37.87, "lon": -122.27},
                {"Business": "No City, In San Mateo", "City": "", "lat": 37.56, "lon": -122.32}]
        kept = main.in_territory(rows, ("Oakland", "Berkeley", "Fremont"))
        self.assertEqual([r["Business"] for r in kept], ["Oakland Deli", "No City, In Berkeley"])

    def test_discover_scores_prospects(self):
        els = [{"type": "node", "id": 9, "lat": 37.4, "lon": -122.1,
                "tags": {"name": "Joe's Cafe", "amenity": "cafe", "phone": "650-555-0100",
                         "addr:housenumber": "1", "addr:street": "Main St"}}]
        with mock.patch.object(main, "discover_fetch", return_value=els):
            r = self.client.get("/v1/discover", params={"metro": "Peninsula, CA", "categories": "Restaurant & Café"})
        body = r.json()
        self.assertEqual(body["count"], 1)
        self.assertEqual(body["prospects"][0]["id"], "node/9")
        self.assertGreater(body["prospects"][0]["score"], 0)
        bad = self.client.get("/v1/discover", params={"metro": "Peninsula, CA", "categories": "Nope"})
        self.assertEqual(bad.status_code, 422)

    def test_permits_one_city_down_does_not_hide_others(self):
        def down(days):
            raise main.HTTPException(503, "SF down")

        with mock.patch.object(main, "palo_alto_csv", return_value=PERMIT_CSV), \
                mock.patch.dict(main.PERMIT_CITIES, {"San Francisco": (down, main.permits.parse_san_francisco)}), \
                mock.patch("permits.date") as d:
            d.today.return_value = __import__("datetime").date(2026, 11, 27)
            d.fromisoformat = __import__("datetime").date.fromisoformat
            r = self.client.get("/v1/leads/permits", params={"cities": "Palo Alto, San Francisco"})
        self.assertEqual(r.status_code, 200)
        self.assertGreater(r.json()["count"], 0)

    def test_permits_cover_palo_alto_only(self):
        with mock.patch.object(main, "palo_alto_csv", return_value=PERMIT_CSV), \
                mock.patch("permits.date") as d:
            d.today.return_value = __import__("datetime").date(2026, 11, 27)
            r = self.client.get("/v1/leads/permits", params={"cities": "Palo Alto, Menlo Park"})
        # (San Jose and San Francisco are covered too; Menlo Park isn't)
        body = r.json()
        self.assertEqual(body["covered"], ["Palo Alto"])
        self.assertEqual(body["not_covered"], ["Menlo Park"])
        names = [x["Business"] for x in body["leads"]]
        self.assertIn("Finnegan Law Office", names)
        self.assertNotIn("Sweetgreen", names)  # chains hidden by default
        none = self.client.get("/v1/leads/permits", params={"cities": "Belmont"}).json()
        self.assertEqual((none["count"], none["covered"]), (0, []))

    def test_trade_reranks_and_discover_profile_follows(self):
        with mock.patch.object(main, "abc_csv", return_value=CSV):
            r = self.client.get("/v1/leads/licenses", params={"cities": "Mountain View, Menlo Park", "trade": "pos"})
        self.assertTrue(all("Pitch" in x and "Fit" in x for x in r.json()["leads"]))
        self.assertIn("trades", self.client.get("/v1/options").json())
        els = [{"type": "node", "id": 9, "lat": 37.4, "lon": -122.1, "tags": {"name": "Joe's Cafe", "amenity": "cafe"}}]
        with mock.patch.object(main, "discover_fetch", return_value=els):
            r = self.client.get("/v1/discover", params={"metro": "Peninsula, CA", "categories": "Restaurant & Café",
                                                        "trade": "cleaning"})
        self.assertEqual(r.status_code, 200)
        self.assertIn("janitorial", r.json()["prospects"][0]["insight"])

    def test_pipeline_is_scoped_to_user(self):
        calls = {}

        def fake_post(url, headers=None, params=None, json=None, timeout=None):
            calls["row"] = json[0]
            return mock.Mock(status_code=201, json=lambda: [dict(json[0], updated_at="2026-11-28T00:00:00Z")])

        with mock.patch("api.pipeline.requests.post", fake_post):
            r = self.client.put("/v1/pipeline/abc-00670730",
                                json={"name": "Little Sheep", "stage": "Bogus", "note": "Pending license"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(calls["row"]["owner_user_id"], "u-1")
        self.assertEqual(calls["row"]["owner_key_hash"], "user:u-1")
        self.assertEqual(calls["row"]["stage"], "New lead")  # unknown stage normalized
        self.assertNotIn("call_attempts", calls["row"])  # untouched unless sent

        with mock.patch("api.pipeline.requests.post", fake_post):
            r = self.client.put("/v1/pipeline/abc-00670730", json={"name": "Little Sheep", "call_attempts": 3,
                                                                   "last_contacted": "2026-11-28"})
        self.assertEqual((calls["row"]["call_attempts"], calls["row"]["last_contacted"]), (3, "2026-11-28"))

        with mock.patch("api.pipeline.requests.get") as get:
            get.return_value = mock.Mock(status_code=200, json=lambda: [])
            self.client.get("/v1/pipeline")
        self.assertEqual(get.call_args.kwargs["params"]["owner_user_id"], "eq.u-1")

    def test_pipeline_location_fields_survive_a_missing_migration(self):
        from api import pipeline as pipe
        pipe._extra_ok.update(ok=True, checked=0.0)
        sent = []
        missing = mock.Mock(status_code=400, text='{"code":"PGRST204","message":"Could not find the \'lat\' column"}')

        def fake_post(url, headers=None, params=None, json=None, timeout=None):
            sent.append(dict(json[0]))
            if "lat" in json[0]:
                return missing
            return mock.Mock(status_code=201, json=lambda: [dict(json[0])])

        with mock.patch("api.pipeline.requests.post", fake_post):
            r = self.client.put("/v1/pipeline/osm-1", json={"name": "Joe's Cafe", "lat": 37.4, "lon": -122.1,
                                                            "address": "1 Main St", "won_at": "2026-11-28"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(sent), 2)  # retried without the new columns
        self.assertNotIn("lat", sent[1])
        self.assertEqual(sent[0]["won_at"], "2026-11-28")
        with mock.patch("api.pipeline.requests.post", fake_post):  # remembered: no failed first try now
            self.client.put("/v1/pipeline/osm-1", json={"name": "Joe's Cafe", "lat": 37.4, "lon": -122.1})
        self.assertEqual(len(sent), 3)
        pipe._extra_ok.update(ok=True, checked=0.0)

    def test_missing_email_column_never_stops_addresses_saving(self):
        from api import pipeline as pipe
        pipe._extra_ok.update(ok=True, checked=0.0)
        pipe._email_ok.update(ok=True, checked=0.0)
        sent = []
        missing = mock.Mock(status_code=400, text='{"code":"PGRST204","message":"Could not find the \'email\' column"}')

        def fake_post(url, headers=None, params=None, json=None, timeout=None):
            sent.append(dict(json[0]))
            return missing if "email" in json[0] else mock.Mock(status_code=201, json=lambda: [dict(json[0])])

        with mock.patch("api.pipeline.requests.post", fake_post):
            r = self.client.put("/v1/pipeline/osm-1", json={"name": "Joe's Cafe", "address": "1 Main St", "email": "joe@cafe.example"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(sent[1]["address"], "1 Main St")  # retried without only the email
        self.assertNotIn("email", sent[1])
        self.assertTrue(pipe._use_extra())
        with mock.patch("api.pipeline.requests.get") as get:
            get.return_value = mock.Mock(status_code=200, json=lambda: [])
            self.assertFalse(self.client.get("/v1/pipeline").json()["email_ok"])
        self.assertNotIn("email", get.call_args.kwargs["params"]["select"])
        pipe._email_ok.update(ok=True, checked=0.0)

    def test_merge_keeps_everything_both_cards_knew(self):
        from api import pipeline as pipe
        keep = {"prospect_id": "node/1", "name": "Deedee's", "category": "Restaurant", "stage": "Contacted", "note": "Owner: Dee",
                "next_follow_up": None, "outcome": "", "last_contacted": "2026-11-20", "call_attempts": 1, "address": None,
                "phone": "(650) 555-0101", "lat": None, "lon": None, "won_at": None, "email": None, "updated_at": "2026-11-20T00:00:00Z"}
        drop = {"prospect_id": "osm-node-1", "name": "deedee's", "category": "", "stage": "Qualified", "note": "2026-11-30 · Visit: Talked to owner",
                "next_follow_up": "2026-12-20", "outcome": "Talked to owner", "last_contacted": "2026-11-30", "call_attempts": 2,
                "address": "341 Lafayette St, Santa Clara", "phone": None, "lat": 37.35, "lon": -121.95, "won_at": None,
                "email": "dee@example.com", "updated_at": "2026-11-30T00:00:00Z"}
        m = pipe.merge_entries(keep, drop)
        self.assertEqual((m["name"], m["category"], m["phone"]), ("Deedee's", "Restaurant", "(650) 555-0101"))
        self.assertEqual((m["stage"], m["outcome"], m["next_follow_up"]), ("Qualified", "Talked to owner", "2026-12-20"))  # the newer card
        self.assertEqual(m["note"], "Owner: Dee\n2026-11-30 · Visit: Talked to owner")
        self.assertEqual((m["last_contacted"], m["call_attempts"]), ("2026-11-30", 3))
        self.assertEqual((m["address"], m["lat"], m["email"]), ("341 Lafayette St, Santa Clara", 37.35, "dee@example.com"))
        self.assertNotIn("prospect_id", m)
        self.assertEqual(pipe.merge_entries({**keep, "stage": "Won", "won_at": "2026-11-21"}, drop)["stage"], "Won")
        self.assertEqual(pipe.merge_entries(keep, {**drop, "note": "Owner: Dee"})["note"], "Owner: Dee")  # same note: not doubled

        saved, deleted, moved = {}, [], []
        with mock.patch.object(main.pipe, "list_entries", return_value=[keep, drop]), \
             mock.patch.object(main.pipe, "upsert_entry", side_effect=lambda s, u, pid, e: saved.update(pid=pid, **e) or dict(e)), \
             mock.patch.object(main.pipe, "delete_entry", side_effect=lambda s, u, pid: deleted.append(pid)), \
             mock.patch.object(main.visits, "move_visits", side_effect=lambda s, u, a, b: moved.append((a, b)) or True):
            r = self.client.post("/v1/pipeline-merge", json={"keep": "node/1", "drop": ["osm-node-1"]})
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json()["removed"], ["osm-node-1"])
            self.assertEqual(r.json()["entry"]["prospect_id"], "node/1")
            self.assertEqual((saved["pid"], saved["call_attempts"]), ("node/1", 3))
            self.assertEqual((deleted, moved), (["osm-node-1"], [("osm-node-1", "node/1")]))
            self.assertEqual(self.client.post("/v1/pipeline-merge", json={"keep": "node/1", "drop": ["gone"]}).status_code, 404)
            self.assertEqual(self.client.post("/v1/pipeline-merge", json={"keep": "node/1", "drop": ["node/1"]}).status_code, 422)
        self.assertEqual(deleted, ["osm-node-1"])  # nothing removed by the refused merges

    def test_openers_follow_the_trade(self):
        rows = [{"prospect_id": "abc-1", "name": "Little Sheep", "category": "Pending license"},
                {"prospect_id": "node/9", "name": "Joe's Cafe", "category": "cafe"}]
        with mock.patch("api.pipeline.requests.get") as get:
            get.return_value = mock.Mock(status_code=200, json=lambda: [dict(r) for r in rows])
            entries = self.client.get("/v1/pipeline", params={"trade": "pos"}).json()["entries"]
        self.assertIn("congrats on the opening", entries[0]["opener"])
        self.assertIn("POS", entries[0]["opener"])
        self.assertNotIn("congrats", entries[1]["opener"])  # a Discover business isn't new
        els = [{"type": "node", "id": 9, "lat": 37.4, "lon": -122.1, "tags": {"name": "Joe's Cafe", "amenity": "cafe"}}]
        with mock.patch.object(main, "discover_fetch", return_value=els):
            p = self.client.get("/v1/discover", params={"metro": "Peninsula, CA", "categories": "Restaurant & Café",
                                                        "trade": "security"}).json()["prospects"][0]
        self.assertEqual(p["pitch"], "CCTV, burglar alarm, after-hours monitoring")
        self.assertIn("restaurants", p["opener"])


if __name__ == "__main__":
    unittest.main()
