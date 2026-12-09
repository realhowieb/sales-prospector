import unittest
from unittest import mock

try:
    from fastapi.testclient import TestClient

    import api.main as main
    from api import cache, limits, sales_demo, spots
except ImportError:  # API deps are optional for the Streamlit app's CI
    sales_demo = None


def node(i, name, lat, lon, city="Palo Alto"):
    return {"type": "node", "id": i, "lat": lat, "lon": lon,
            "tags": {"name": name, "amenity": "restaurant", "addr:housenumber": str(i), "addr:street": "University Ave", "addr:city": city}}


@unittest.skipIf(sales_demo is None, "fastapi not installed")
class DemoTests(unittest.TestCase):
    def setUp(self):
        limits.reset()
        cache.clear()
        self.client = TestClient(main.app)

    def test_categories_follow_the_trade(self):
        self.assertEqual(sales_demo.categories_for("pos")[:2], ["Restaurant & Café", "Retail Boutique"])
        self.assertEqual(sales_demo.categories_for("cleaning")[0], "Professional Svcs")
        self.assertEqual(sales_demo.categories_for("nope"), sales_demo.categories_for(main.trades.DEFAULT_TRADE))

    def test_walking_route_goes_nearest_next(self):
        rows = [{"id": "a", "lat": 37.0, "lon": -122.0}, {"id": "far", "lat": 37.1, "lon": -122.0},
                {"id": "b", "lat": 37.001, "lon": -122.0}, {"id": "none", "lat": None, "lon": None}]
        route, miles = sales_demo.walking_route(rows)
        self.assertEqual([r["id"] for r in route], ["a", "b", "far"])
        self.assertGreater(miles, 6)

    def test_demo_route(self):
        els = [node(i, f"Cafe {i}", 37.44 + i * 0.001, -122.16) for i in range(1, 15)] + [node(99, "Elsewhere", 37.39, -122.08, "Mountain View")]
        with mock.patch.object(main, "geocode_area", return_value=(37.36, -122.19, 37.47, -122.09)), \
                mock.patch.object(main, "discover_fetch", return_value=els):
            with self.assertLogs("uvicorn.error", "INFO") as logs:
                r = self.client.post("/v1/public/demo", json={"trade": "pos", "area": "Palo Alto, CA"})
        self.assertIn("Demo search: trade=pos area=Palo Alto, CA found=14", logs.output[-1])
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual((body["count"], len(body["leads"]), len(body["route"])), (14, 10, 5))   # Mountain View dropped
        self.assertTrue(all(l["opener"] and l["address"] for l in body["leads"]))
        self.assertEqual(body["trade_label"], "POS & payments")
        with mock.patch.object(main, "geocode_area", return_value=None):
            self.assertEqual(self.client.post("/v1/public/demo", json={"trade": "pos", "area": "Nowhere"}).status_code, 422)

    def test_demo_is_rate_limited(self):
        with mock.patch.object(main, "geocode_area", return_value=None):
            codes = [self.client.post("/v1/public/demo", json={"area": f"x{i}"}).status_code for i in range(9)]
        self.assertEqual(codes[-1], 429)

    def test_chat_route(self):
        body = {"messages": [{"role": "user", "content": "Does it work for pest control?"}], "context": "Solar in Palo Alto"}
        with mock.patch.object(spots, "ai_available", return_value=False):
            self.assertEqual(self.client.post("/v1/public/sales-chat", json=body).status_code, 503)
        with mock.patch.object(spots, "ai_available", return_value=True), mock.patch.object(sales_demo, "chat", return_value="It can.") as c:
            r = self.client.post("/v1/public/sales-chat", json=body)
        self.assertEqual(r.json(), {"reply": "It can."})
        self.assertEqual(c.call_args.args[1], "Solar in Palo Alto")
        with mock.patch.object(spots, "ai_available", return_value=True), mock.patch.object(sales_demo, "chat", return_value=None):
            self.assertEqual(self.client.post("/v1/public/sales-chat", json=body).status_code, 502)
        self.assertEqual(self.client.post("/v1/public/sales-chat", json={"messages": [{"role": "system", "content": "x"}]}).status_code, 422)

    def test_chat_trims_history_to_start_with_the_visitor(self):
        with mock.patch.object(sales_demo, "ai_available", return_value=True), mock.patch("anthropic.Anthropic") as A:
            A.return_value.beta.messages.create.return_value = mock.Mock(stop_reason="end_turn", content=[mock.Mock(type="text", text=" Yes. ")])
            msgs = [{"role": "assistant", "content": "Hi"}] + [{"role": "user" if i % 2 == 0 else "assistant", "content": str(i)} for i in range(13)]
            self.assertEqual(sales_demo.chat(msgs, "ctx"), "Yes.")
            sent = A.return_value.beta.messages.create.call_args.kwargs
        self.assertEqual(sent["messages"][0]["role"], "user")
        self.assertLessEqual(len(sent["messages"]), sales_demo.MAX_TURNS)
        self.assertIn("ctx", sent["system"])
