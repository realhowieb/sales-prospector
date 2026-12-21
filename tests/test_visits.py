import unittest
from datetime import date
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cache, crew, visits
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    visits = None

TODAY = date(2026, 11, 18)  # a Wednesday
KNOCKS = [
    {"owner_user_id": "a", "prospect_id": "p1", "outcome": "Not home", "local_date": "2026-11-18"},
    {"owner_user_id": "a", "prospect_id": "p2", "outcome": "Talked to owner", "local_date": "2026-11-18"},
    {"owner_user_id": "a", "prospect_id": "p3", "outcome": "Come back", "local_date": "2026-11-16"},
    {"owner_user_id": "a", "prospect_id": "p4", "outcome": "Not interested", "local_date": "2026-11-10"},
    {"owner_user_id": "b", "prospect_id": "p5", "outcome": "Not home", "local_date": "2026-11-17"},
]


@unittest.skipIf(visits is None, "fastapi not installed")
class VisitStatsTests(unittest.TestCase):
    def test_stats(self):
        mine = [k for k in KNOCKS if k["owner_user_id"] == "a"]
        s = visits.stats(mine, [{"won_at": "2026-11-17"}, {"won_at": "2026-09-01"}], TODAY, days=28)
        self.assertEqual(s["today"]["doors"], 2)
        self.assertEqual(s["today"]["answered"], 1)
        self.assertEqual(s["today"]["answer_rate"], 50)
        self.assertEqual(s["week"]["doors"], 3)            # Monday the 16th onward
        self.assertEqual(s["week"]["wins"], 1)
        self.assertEqual(s["period"]["doors"], 4)
        self.assertEqual(s["period"]["close_rate"], 33)    # 1 win out of 3 who answered
        self.assertEqual(len(s["by_day"]), 28)
        self.assertEqual(s["outcomes"]["Not home"], 1)

    def test_no_knocks_no_rates(self):
        s = visits.stats([], [], TODAY)
        self.assertIsNone(s["week"]["answer_rate"])
        self.assertIsNone(s["week"]["close_rate"])

    def test_crew_counts_doors(self):
        s = crew.score(["a", "b"], [], [], date(2026, 11, 16), TODAY, KNOCKS)
        self.assertEqual(s["a"]["doors"], 3)
        self.assertEqual(s["b"]["doors"], 1)

    def test_log_visit_works_without_a_usable_duplicate_rule(self):
        """Before migration 028 the database rejects ON CONFLICT (42P10): fall back to check-then-insert."""
        user = User("a", "a@x.com")
        rejected = mock.Mock(status_code=400, text='{"code":"42P10","message":"there is no unique or exclusion constraint matching the ON CONFLICT specification"}')
        ok = mock.Mock(status_code=201, text="")
        none_yet = mock.Mock(status_code=200)
        none_yet.json.return_value = []
        with mock.patch.object(visits.requests, "post", side_effect=[rejected, ok]) as post, \
                mock.patch.object(visits.requests, "get", return_value=none_yet):
            self.assertTrue(visits.log_visit(SETTINGS, user, "node/1", "Not home", TODAY, "pipeline", "v-1"))
        self.assertEqual(post.call_count, 2)
        self.assertNotIn("params", {k: v for k, v in post.call_args.kwargs.items() if v})  # plain insert
        already = mock.Mock(status_code=200)
        already.json.return_value = [{"id": 5}]
        with mock.patch.object(visits.requests, "post", return_value=rejected) as post, \
                mock.patch.object(visits.requests, "get", return_value=already):
            self.assertTrue(visits.log_visit(SETTINGS, user, "node/1", "Not home", TODAY, "pipeline", "v-1"))
        self.assertEqual(post.call_count, 1)  # same knock id already saved: not inserted twice

    def test_failed_knock_is_reported(self):
        user = User("a", "a@x.com")
        with mock.patch.object(visits.requests, "post", return_value=mock.Mock(status_code=500, text="boom")), \
                mock.patch.object(visits, "_report") as rep:
            self.assertFalse(visits.log_visit(SETTINGS, user, "node/1", "Not home", TODAY, "pipeline", None))
        rep.assert_called_once()

    def test_log_visit_dedupes_on_client_id(self):
        user = User("a", "a@x.com")
        with mock.patch.object(visits.requests, "post", return_value=mock.Mock(status_code=201)) as post:
            self.assertTrue(visits.log_visit(SETTINGS, user, "node/1", "Not home", TODAY, "route", "abc-123"))
        self.assertEqual(post.call_args.kwargs["params"], {"on_conflict": "owner_user_id,client_id"})
        self.assertIn("ignore-duplicates", post.call_args.kwargs["headers"]["Prefer"])
        self.assertEqual(post.call_args.kwargs["json"][0]["source"], "route")
        with mock.patch.object(visits.requests, "post") as post:
            self.assertFalse(visits.log_visit(SETTINGS, user, "node/1", "Asleep", TODAY, "route", None))
        post.assert_not_called()  # only the four door outcomes count


@unittest.skipIf(visits is None, "fastapi not installed")
class VisitRouteTests(unittest.TestCase):
    def setUp(self):
        cache.clear()
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        main.app.dependency_overrides[current_user] = lambda: User("a", "a@x.com", pro=True)
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_pipeline_visit_records_a_knock(self):
        with mock.patch.object(main.pipe, "has_entry", return_value=True), \
                mock.patch.object(main.pipe, "upsert_entry", return_value={"prospect_id": "node/1"}) as up, \
                mock.patch.object(visits, "log_visit", return_value=True) as log:
            # The API only trusts a visit date within a day of its own, so use today rather than a fixed date.
            r = self.client.put("/v1/pipeline/node%2F1", json={"name": "KY", "stage": "Contacted", "visit": "Talked to owner",
                                                               "visit_id": "v-1", "visit_date": date.today().isoformat(),
                                                               "visit_source": "route"})
        self.assertEqual(r.status_code, 200)
        self.assertNotIn("visit", up.call_args.args[3])  # visit fields aren't pipeline columns
        log.assert_called_once()
        self.assertEqual(log.call_args.args[2:], ("node/1", "Talked to owner", date.today(), "route", "v-1"))

    def test_plain_edit_records_nothing(self):
        with mock.patch.object(main.pipe, "has_entry", return_value=True), \
                mock.patch.object(main.pipe, "upsert_entry", return_value={}), \
                mock.patch.object(visits, "log_visit") as log:
            self.client.put("/v1/pipeline/abc-1", json={"name": "KY", "note": "called"})
        log.assert_not_called()

    def test_stats_use_the_reps_own_date(self):
        from datetime import timedelta
        server = date.today()
        self.assertEqual(main.local_today(server + timedelta(days=1)), server + timedelta(days=1))  # rep ahead of UTC
        self.assertEqual(main.local_today(server - timedelta(days=1)), server - timedelta(days=1))  # 4 PM+ Pacific
        self.assertEqual(main.local_today(server + timedelta(days=9)), server)                      # nonsense: ignored
        self.assertEqual(main.local_today(None), server)
        yesterday = (server - timedelta(days=1)).isoformat()
        with mock.patch.object(visits, "list_visits", return_value=[{"outcome": "Not home", "local_date": yesterday}]), \
                mock.patch.object(main.pipe, "list_entries", return_value=[]):
            r = self.client.get("/v1/stats", params={"days": 7, "today": yesterday})
        self.assertEqual(r.json()["today"]["doors"], 1)

    def test_free_rep_at_the_limit_still_gets_the_knock(self):
        main.app.dependency_overrides[current_user] = lambda: User("a", "a@x.com")
        with mock.patch.object(main.pipe, "has_entry", return_value=False), \
                mock.patch.object(main.pipe, "count_entries", return_value=25), \
                mock.patch.object(visits, "log_visit", return_value=True) as log:
            r = self.client.put("/v1/pipeline/node%2F9", json={"name": "X", "visit": "Not home", "visit_id": "v-9"})
        self.assertEqual(r.status_code, 402)
        log.assert_called_once()

    def test_stats_route(self):
        with mock.patch.object(visits, "list_visits", return_value=KNOCKS[:4]), \
                mock.patch.object(main.pipe, "list_entries", return_value=[{"stage": "Won", "won_at": date.today().isoformat()}]):
            r = self.client.get("/v1/stats", params={"days": 7})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["days"], 7)
        self.assertEqual(r.json()["today"]["wins"], 1)


if __name__ == "__main__":
    unittest.main()
