import unittest
from unittest import mock

try:
    from fastapi import HTTPException

    from api import auth
    from api.settings import Settings

    SETTINGS = Settings("https://sb.example", "anon", "service", ("http://localhost:3000",))
except ImportError:  # API deps are optional for the Streamlit app's CI
    auth = None


def reply(status, body=None, text=""):
    return mock.Mock(status_code=status, json=lambda: body or {}, text=text)


@unittest.skipIf(auth is None, "fastapi not installed")
class AuthHiccupTests(unittest.TestCase):
    def setUp(self):
        auth._users.clear()

    def test_supabase_down_is_not_signed_out(self):
        with mock.patch.object(auth.requests, "get", return_value=reply(502)):
            with self.assertRaises(HTTPException) as e:
                auth.current_user("Bearer t1", SETTINGS)
        self.assertEqual(e.exception.status_code, 503)                     # "try again", not "sign in again"
        with mock.patch.object(auth.requests, "get", side_effect=auth.requests.Timeout("slow")):
            with self.assertRaises(HTTPException) as e:
                auth.current_user("Bearer t1", SETTINGS)
        self.assertEqual(e.exception.status_code, 503)

    def test_a_hiccup_is_not_remembered(self):
        ok = reply(200, {"id": "u1", "email": "r@x.com", "app_metadata": {}})
        with mock.patch.object(auth.requests, "get", side_effect=[reply(500), ok]), mock.patch.object(auth.billing, "team_pro_for_user", return_value=False):
            with self.assertRaises(HTTPException):
                auth.current_user("Bearer t2", SETTINGS)
            self.assertEqual(auth.current_user("Bearer t2", SETTINGS).id, "u1")   # the very next request works

    def test_token_from_the_future_is_retried(self):
        future = reply(401, text='{"msg":"invalid JWT: token is not valid yet (iat in the future)"}')
        ok = reply(200, {"id": "u1", "email": "r@x.com", "app_metadata": {}})
        with mock.patch.object(auth.requests, "get", side_effect=[future, ok]) as get, mock.patch.object(auth.time, "sleep") as sleep, \
                mock.patch.object(auth.billing, "team_pro_for_user", return_value=False):
            self.assertEqual(auth.current_user("Bearer t3", SETTINGS).id, "u1")
        self.assertEqual(get.call_count, 2)
        sleep.assert_called_once()

    def test_really_expired_is_401(self):
        with mock.patch.object(auth.requests, "get", return_value=reply(401, text='{"msg":"token is expired"}')):
            with self.assertRaises(HTTPException) as e:
                auth.current_user("Bearer t4", SETTINGS)
        self.assertEqual(e.exception.status_code, 401)


if __name__ == "__main__":
    unittest.main()
