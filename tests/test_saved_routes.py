import unittest
from unittest import mock

try:
    from fastapi import HTTPException
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cache
    from api import saved_routes as sroutes
    from api.auth import User, current_user, get_settings
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    sroutes = None

STOPS = [{"id": "node/1", "name": "Tony's Pizza", "address": "820 Willow Rd", "lat": 37.4612345678, "lon": -122.15},
         {"id": "abc-2", "name": "Classico Gelato", "address": "241 Castro St", "lat": 37.39, "lon": -122.08}]
ROUTE = {"id": 7, "name": "Tuesday", "stops": [{**STOPS[0], "lat": 37.461235}, STOPS[1]], "start": None,
         "visits": {"abc-2": {"outcome": "Not home", "at": "2026-11-29T10:00:00+00:00"}}}


@unittest.skipIf(sroutes is None, "fastapi not installed")
class SavedRouteUnitTests(unittest.TestCase):
    def test_clean_stops(self):
        out = sroutes.clean_stops(STOPS + [STOPS[0], {"id": "x", "lat": None, "lon": 1}, {"id": "y", "lat": 95, "lon": 1}])
        self.assertEqual([s["id"] for s in out], ["node/1", "abc-2"])  # duplicate and unplaced stops dropped, order kept
        self.assertEqual(out[0]["lat"], 37.461235)
        with self.assertRaises(HTTPException):
            sroutes.clean_stops([{"id": "x"}])

    def test_mark_visit(self):
        ids = {"node/1", "abc-2"}
        v = sroutes.mark_visit({"gone": {}}, ids, "node/1", "Talked to owner")
        self.assertEqual(set(v), {"node/1"})  # stale ids are cleaned out
        self.assertEqual(v["node/1"]["outcome"], "Talked to owner")
        self.assertEqual(sroutes.mark_visit(v, ids, "node/1", None), {})
        with self.assertRaises(HTTPException):
            sroutes.mark_visit({}, ids, "nope", "Not home")

    def test_summary_counts_only_current_stops(self):
        row = {**ROUTE, "visits": {"abc-2": {}, "removed": {}}, "updated_at": "x"}
        self.assertEqual(sroutes.summary(row)["visited"], 1)
        self.assertEqual(sroutes.summary(row)["stops"], 2)


@unittest.skipIf(sroutes is None, "fastapi not installed")
class SavedRouteApiTests(unittest.TestCase):
    def setUp(self):
        cache.clear()
        main.app.dependency_overrides[get_settings] = lambda: SETTINGS
        main.app.dependency_overrides[current_user] = lambda: User("u-1", "rep@example.com")
        self.client = TestClient(main.app)

    def tearDown(self):
        main.app.dependency_overrides.clear()

    def test_free_limit(self):
        with mock.patch.object(sroutes, "count_routes", return_value=3), mock.patch.object(sroutes, "create_route") as cr:
            r = self.client.post("/v1/routes", json={"name": "Mon", "stops": STOPS})
        self.assertEqual(r.status_code, 402)
        cr.assert_not_called()

    def test_create_scoped_and_cleaned(self):
        resp = mock.Mock(status_code=201)
        resp.json.return_value = [{"id": 9}]
        with mock.patch.object(sroutes, "count_routes", return_value=0), \
                mock.patch.object(sroutes.requests, "post", return_value=resp) as post:
            r = self.client.post("/v1/routes", json={"name": " Mon ", "stops": STOPS, "start": {"lat": 37.4, "lon": -122.1}})
        self.assertEqual(r.status_code, 200)
        row = post.call_args.kwargs["json"][0]
        self.assertEqual(row["owner_user_id"], "u-1")
        self.assertEqual(row["name"], "Mon")
        self.assertEqual(row["start"], {"lat": 37.4, "lon": -122.1})

    def test_pro_has_no_limit(self):
        main.app.dependency_overrides[current_user] = lambda: User("u-1", "rep@example.com", pro=True)
        with mock.patch.object(sroutes, "count_routes", return_value=99) as cnt, \
                mock.patch.object(sroutes, "create_route", return_value={"id": 1}):
            self.assertEqual(self.client.post("/v1/routes", json={"name": "Mon", "stops": STOPS}).status_code, 200)
        cnt.assert_not_called()

    def test_visit_slash_ids(self):
        with mock.patch.object(sroutes, "get_route", return_value=ROUTE), \
                mock.patch.object(sroutes, "update_route", side_effect=lambda s, u, i, f: {**ROUTE, **f}) as upd:
            r = self.client.post("/v1/routes/7/visit", json={"stop_id": "node/1", "outcome": "Come back"})
        self.assertEqual(r.status_code, 200)
        visits = upd.call_args.args[3]["visits"]
        self.assertEqual(set(visits), {"node/1", "abc-2"})

    def test_edit_keeps_visits_for_remaining_stops(self):
        with mock.patch.object(sroutes, "get_route", return_value=ROUTE), \
                mock.patch.object(sroutes, "update_route", side_effect=lambda s, u, i, f: {**ROUTE, **f}) as upd:
            self.client.put("/v1/routes/7", json={"stops": [STOPS[0]]})
        self.assertEqual(upd.call_args.args[3]["visits"], {})  # abc-2 left the route, so its check-off goes too
        with mock.patch.object(sroutes, "get_route", return_value=ROUTE), \
                mock.patch.object(sroutes, "update_route", side_effect=lambda s, u, i, f: {**ROUTE, **f}) as upd:
            self.client.put("/v1/routes/7", json={"name": "Wed", "reset_visits": True})
        self.assertEqual(upd.call_args.args[3], {"name": "Wed", "visits": {}})

    def test_get_is_scoped(self):
        resp = mock.Mock(status_code=200)
        resp.json.return_value = []
        with mock.patch.object(sroutes.requests, "get", return_value=resp) as get:
            r = self.client.get("/v1/routes/7")
        self.assertEqual(r.status_code, 404)
        self.assertEqual(get.call_args.kwargs["params"]["owner_user_id"], "eq.u-1")


if __name__ == "__main__":
    unittest.main()
