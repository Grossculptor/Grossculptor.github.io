import datetime as dt
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[1] / "scripts"))
import collect_commits as cc  # noqa: E402

NOW = dt.datetime(2026, 1, 10, tzinfo=dt.timezone.utc)


def repo(rid, name, private=False, fork=False, pushed="p1"):
    return {
        "id": rid, "name": name, "full_name": f"me/{name}", "private": private,
        "fork": fork, "created_at": "2026-01-01T00:00:00Z", "pushed_at": pushed,
        "language": "Python", "default_branch": "main",
        "html_url": f"https://github.com/me/{name}", "owner": {"login": "Me"},
    }


def commit(sha, day, login="me", name="Me"):
    when = f"2026-01-{day:02d}T10:20:30Z"
    return {
        "sha": sha * 10, "author": {"login": login},
        "commit": {"message": f"secret {sha}\nbody",
                   "author": {"name": name, "date": when},
                   "committer": {"date": when}},
    }


class FakeApi:
    def __init__(self, repos, mine, after=None):
        self.repos, self.mine, self.after = repos, mine, after or {}
        self.commit_calls = 0

    def pages(self, path, **params):
        if path.endswith("repos"):
            return iter(self.repos)
        self.commit_calls += 1
        name = path.split("/")[2]
        source = self.mine if "author" in params else self.after
        value = source.get(name, [])
        if isinstance(value, Exception):
            raise value
        return iter(value)


class CollectTest(unittest.TestCase):
    def test_private_is_hidden_by_default(self):
        api = FakeApi([repo(1, "open"), repo(2, "hushhush", True)],
                      {"open": [commit("a", 2)], "hushhush": [commit("b", 3)]})
        snap = cc.collect(api, "me", "hidden", b"k", now=NOW)
        self.assertEqual([r["name"] for r in snap["repos"]], ["open"])

    def test_anonymous_publishes_only_daily_counts(self):
        api = FakeApi([repo(22222, "hushhush", True)],
                      {"hushhush": [commit("b", 3), commit("c", 3)]})
        snap = cc.collect(api, "me", "anonymous", b"k", now=NOW)
        entry = snap["repos"][0]
        self.assertEqual(set(entry), {"id", "private", "days", "v"})
        self.assertEqual(entry["days"][0][1], 2)
        text = json.dumps(snap)
        for leak in ("hushhush", "secret", "22222", "10:20", "Python", "bbbb"):
            self.assertNotIn(leak, text)

    def test_private_activity_shows_only_after_the_day_has_ended(self):
        api = FakeApi([repo(1, "hushhush", True)],
                      {"hushhush": [commit("a", 9)]})
        first = cc.collect(api, "me", "anonymous", b"k", now=NOW)
        api.repos = [repo(1, "hushhush", True, pushed="p2")]
        api.mine = {"hushhush": [commit("a", 9), commit("b", 10)]}
        later = NOW + dt.timedelta(hours=23)
        second = cc.collect(api, "me", "anonymous", b"k", first, later)
        self.assertTrue(cc.same_content(first, second))
        fresh = cc.collect(api, "me", "anonymous", b"k", now=later)
        self.assertTrue(cc.same_content(first, fresh))
        tomorrow = NOW + dt.timedelta(days=1)
        third = cc.collect(api, "me", "anonymous", b"k", second, tomorrow)
        self.assertEqual(sum(n for _, n in third["repos"][0]["days"]), 2)

    def test_union_without_automation_or_duplicates(self):
        api = FakeApi([repo(1, "open")], {"open": [commit("a", 2)]},
                      {"open": [commit("a", 2), commit("b", 3, "claude"),
                                commit("c", 3, None, "github-actions")]})
        days = cc.collect(api, "me", "hidden", b"k", now=NOW)["repos"][0]["days"]
        self.assertEqual(sum(n for _, n in days), 2)

    def test_forks_count_only_own_commits(self):
        api = FakeApi([repo(1, "f", fork=True)], {"f": []}, {"f": [commit("a", 2)]})
        self.assertEqual(cc.collect(api, "me", "hidden", b"k", now=NOW)["repos"], [])

    def test_unchanged_repositories_are_not_read_again(self):
        api = FakeApi([repo(1, "open")], {"open": [commit("a", 2)]})
        first = cc.collect(api, "me", "hidden", b"k", now=NOW)
        calls = api.commit_calls
        second = cc.collect(api, "me", "hidden", b"k", first, NOW)
        self.assertEqual(api.commit_calls, calls)
        self.assertTrue(cc.same_content(first, second))

    def test_changed_default_branch_is_read_again(self):
        api = FakeApi([repo(1, "open")], {"open": [commit("a", 2)]})
        first = cc.collect(api, "me", "hidden", b"k", now=NOW)
        api.repos = [{**repo(1, "open"), "default_branch": "trunk"}]
        second = cc.collect(api, "me", "hidden", b"k", first, NOW)
        self.assertEqual(second["repos"][0]["branch"], "trunk")

    def test_repository_turned_private_loses_its_name(self):
        api = FakeApi([repo(1, "open")], {"open": [commit("a", 2)]})
        first = cc.collect(api, "me", "hidden", b"k", now=NOW)
        api.repos = [repo(1, "open", True)]
        self.assertNotIn("open", json.dumps(
            cc.collect(api, "me", "anonymous", b"k", first, NOW)["repos"]))
        self.assertEqual(cc.collect(api, "me", "hidden", b"k", first, NOW)["repos"], [])

    def test_empty_and_failing_repositories(self):
        api = FakeApi([repo(1, "empty"), repo(2, "broken"), repo(3, "ok")],
                      {"empty": cc.ApiError(409), "broken": cc.ApiError(500),
                       "ok": [commit("a", 2)]})
        snap = cc.collect(api, "me", "hidden", b"k", now=NOW)
        self.assertEqual([r["name"] for r in snap["repos"]], ["ok"])


if __name__ == "__main__":
    unittest.main()
