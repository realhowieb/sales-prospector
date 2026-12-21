import unittest

from api import cache


class CacheMemoryTests(unittest.TestCase):
    def setUp(self):
        cache.clear()

    def tearDown(self):
        cache.clear()

    def test_expired_entries_are_swept(self):
        cache.cached("a", 0.001, lambda: "x" * 1000)
        cache.cached("b", 3600, lambda: "keep")
        dropped = cache.sweep(now=10**12, force=True)  # far future: everything but fallbacks expired
        self.assertGreaterEqual(dropped, 2)
        self.assertEqual(cache.stats()["entries"], 0)

    def test_entries_are_capped(self):
        for i in range(cache.MAX_ENTRIES + 50):
            cache.cached(("k", i), 3600 + i, lambda: i)
        cache.sweep(force=True)
        self.assertEqual(cache.stats()["entries"], cache.MAX_ENTRIES)
        self.assertEqual(cache.cached(("k", cache.MAX_ENTRIES + 49), 1, lambda: "recomputed"), cache.MAX_ENTRIES + 49)

    def test_fallbacks_survive_expiry_but_not_forever(self):
        cache.cached_or_stale("feed", 0.001, lambda: "good")
        cache.sweep(force=True)

        def boom():
            raise RuntimeError("map servers busy")

        import time
        time.sleep(0.01)
        value, stale = cache.cached_or_stale("feed", 60, boom)
        self.assertEqual(value, "good")  # still served from the last good copy
        self.assertIsNotNone(stale)
        cache.sweep(now=time.time() + cache.KEEP_MAX + 10, force=True)
        self.assertEqual(cache.stats()["fallbacks"], 0)

    def test_fallbacks_are_capped(self):
        for i in range(cache.MAX_GOOD + 20):
            cache.cached_or_stale(("g", i), 3600, lambda: i)
        cache.sweep(force=True)
        self.assertEqual(cache.stats()["fallbacks"], cache.MAX_GOOD)


if __name__ == "__main__":
    unittest.main()
