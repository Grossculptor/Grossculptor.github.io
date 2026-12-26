#!/usr/bin/env python3
"""Collect commit activity from every repository an account owns.

The result is one small JSON snapshot that `commit_sculpture.html` turns into
a living sculpture. It needs only the Python standard library.

What gets published
-------------------
Public repositories: name, language, link, commits per day, latest commits.
Private repositories depend on SCULPTURE_PRIVATE:

  hidden     (default) nothing about them is written
  anonymous  commits per day only, under an opaque id. No name, language,
             message, hash or time of day. All private entries change
             together, at fixed steps of two hours (UTC), and count only
             commits made before the step. Someone who watches the file can
             tell when private work happens to within about two hours, and
             no closer

Workflow logs of a public repository are public as well, so nothing here
prints the name of a private repository, and failures are reported by status
code only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import hmac
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

API = "https://api.github.com"
EPOCH = dt.date(1970, 1, 1)
AUTOMATION = {"github-actions", "github-actions[bot]", "dependabot[bot]"}
RECENT = 40
KNOWN_SHAS = 300
KNOWN_DAYS = 4
PRIVATE_STEP = dt.timedelta(hours=2)


class ApiError(Exception):
    def __init__(self, status: int):
        super().__init__(f"GitHub answered {status}")
        self.status = status


class GitHub:
    def __init__(self, token: str | None):
        self.token = token

    def get(self, path: str, **params):
        url = f"{API}/{path}?{urllib.parse.urlencode(params)}"
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "commit-sculpture",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        try:
            with urllib.request.urlopen(
                urllib.request.Request(url, headers=headers), timeout=30
            ) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            raise ApiError(error.code) from None
        except urllib.error.URLError:
            raise ApiError(0) from None

    def pages(self, path: str, **params):
        page = 1
        while True:
            batch = self.get(path, per_page=100, page=page, **params)
            yield from batch
            if len(batch) < 100:
                return
            page += 1


def day_number(timestamp: str) -> int:
    return (dt.date.fromisoformat(timestamp[:10]) - EPOCH).days


def is_automation(commit: dict) -> bool:
    login = (commit.get("author") or {}).get("login")
    return login in AUTOMATION or commit["commit"]["author"]["name"] in AUTOMATION


def repo_commits(api, repo: dict, owner: str) -> list[dict]:
    """Commits that belong to this account's work in `repo`.

    Always the owner's own commits. In repositories that are not forks, also
    everything committed after the repository was created, which includes
    collaborators and coding agents and leaves out the older history of
    projects that were imported from elsewhere.
    """
    path = f"repos/{repo['full_name']}/commits"
    found: dict[str, dict] = {}
    queries = [{"author": owner}]
    if not repo["fork"]:
        queries.append({"since": repo["created_at"]})
    for query in queries:
        try:
            for commit in api.pages(path, **query):
                if not is_automation(commit):
                    found[commit["sha"]] = commit
        except ApiError as error:
            if error.status == 409:  # empty repository
                return []
            raise
    return list(found.values())


def opaque(key: bytes, *parts) -> str:
    text = "|".join(str(part) for part in parts)
    return hmac.new(key, text.encode(), hashlib.sha256).hexdigest()[:12]


def describe(repo: dict, commits: list[dict], today: int) -> dict:
    """Snapshot entry for a public repository."""
    ordered = sorted(
        commits, key=lambda c: c["commit"]["author"]["date"], reverse=True
    )
    known = [
        c["sha"][:10]
        for c in ordered
        if day_number(c["commit"]["committer"]["date"]) >= today - KNOWN_DAYS
    ]
    return {
        "id": str(repo["id"]),
        "name": repo["name"],
        "full": repo["full_name"],
        "url": repo["html_url"],
        "lang": repo.get("language"),
        "branch": repo["default_branch"],
        "created": repo["created_at"],
        "fork": repo["fork"],
        "days": per_day(commits),
        "known": known[:KNOWN_SHAS],
        "recent": [
            {
                "sha": c["sha"][:10],
                "at": c["commit"]["author"]["date"],
                "msg": c["commit"]["message"].split("\n", 1)[0][:120],
            }
            for c in ordered[:RECENT]
        ],
    }


def per_day(commits: list[dict]) -> list[list[int]]:
    counts = Counter(day_number(c["commit"]["author"]["date"]) for c in commits)
    return [[day, counts[day]] for day in sorted(counts)]


def list_repos(api, owner: str, include_private: bool) -> list[dict]:
    if include_private:
        repos = api.pages("user/repos", affiliation="owner", visibility="all")
    else:
        repos = api.pages(f"users/{owner}/repos", type="owner")
    return [
        r
        for r in repos
        if r["owner"]["login"].lower() == owner.lower()
        and (include_private or not r["private"])
    ]


def step_start(now: dt.datetime) -> dt.datetime:
    """Start of the current two-hour step, counted from midnight UTC."""
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return midnight + (now - midnight) // PRIVATE_STEP * PRIVATE_STEP


def moment(timestamp: str) -> dt.datetime:
    return dt.datetime.fromisoformat(timestamp.replace("Z", "+00:00"))


def iso(when: dt.datetime) -> str:
    return when.strftime("%Y-%m-%dT%H:%M:%SZ")


def collect(api, owner, mode, key, previous=None, now=None) -> dict:
    now = now or dt.datetime.now(dt.timezone.utc)
    today = (now.date() - EPOCH).days
    before = {r["id"]: r for r in (previous or {}).get("repos", [])}
    entries = []
    repos = list_repos(api, owner, mode == "anonymous")
    step = step_start(now)
    as_of = iso(step)
    if mode == "anonymous" and (previous or {}).get("privateAsOf") == as_of:
        # Between two steps nothing private may change, not even the number of
        # repositories. Only one that has become public leaves the group.
        public = {opaque(key, "repo", r["id"]) for r in repos if not r["private"]}
        entries = [
            r for r in previous["repos"] if r.get("private") and r["id"] not in public
        ]
        repos = [r for r in repos if not r["private"]]
    for repo in repos:
        private = repo["private"]
        rid = opaque(key, "repo", repo["id"]) if private else str(repo["id"])
        version = None if private else opaque(
            key, "version", repo["id"], repo["pushed_at"],
            repo["default_branch"], repo["full_name"],
        )
        old = before.get(rid)
        # Trust only an entry of the same visibility, so that a repository
        # that turned private loses its published name at once.
        if old and bool(old.get("private")) != private:
            old = None
        if old and version and old.get("v") == version:
            entries.append(old)
            continue
        try:
            commits = repo_commits(api, repo, owner)
        except ApiError as error:
            label = "a private repository" if private else repo["name"]
            print(f"::warning::Skipped {label}: status {error.status}")
            if old:
                entries.append(old)
            continue
        if private:
            commits = [
                c for c in commits
                if moment(c["commit"]["author"]["date"]) < step
            ]
        if not commits:
            continue
        if private:
            entry = {"id": rid, "private": True, "days": per_day(commits)}
        else:
            entry = describe(repo, commits, today)
            entry["v"] = version
        entries.append(entry)
    entries.sort(key=lambda r: (r["days"][0][0], r["id"]))
    snapshot = {"owner": owner, "generated": iso(now), "private": mode}
    if mode == "anonymous":
        snapshot["privateAsOf"] = as_of
    return {**snapshot, "repos": entries}


def same_content(a: dict | None, b: dict) -> bool:
    if not a:
        return False
    return {**a, "generated": 0} == {**b, "generated": 0}


def load(path: str | None) -> dict | None:
    try:
        return json.loads(Path(path).read_text()) if path else None
    except (OSError, ValueError):
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--owner", required=True)
    parser.add_argument("--previous", help="last published snapshot")
    parser.add_argument("--output", required=True)
    parser.add_argument("--heartbeat-hours", type=float, default=6)
    args = parser.parse_args()

    mode = os.environ.get("SCULPTURE_PRIVATE") or "hidden"
    if mode not in ("hidden", "anonymous"):
        parser.error("SCULPTURE_PRIVATE must be 'hidden' or 'anonymous'")
    personal = os.environ.get("GH_TOKEN")
    fallback = os.environ.get("GITHUB_TOKEN")
    previous = load(args.previous)
    key = hashlib.sha256((personal or "public").encode()).digest()

    try:
        if mode == "anonymous" and not personal:
            raise ApiError(401)
        snapshot = collect(
            GitHub(personal or fallback), args.owner, mode, key, previous
        )
    except ApiError as error:
        if error.status not in (401, 403) or not (personal or mode == "anonymous"):
            raise
        print(
            f"::warning::The GH_TOKEN secret was refused (status {error.status}). "
            "Collecting public repositories only. Renew the secret to resume."
        )
        snapshot = collect(GitHub(fallback), args.owner, "hidden", key, previous)
        if mode == "anonymous":
            kept = [r for r in (previous or {}).get("repos", []) if r.get("private")]
            snapshot["repos"] = sorted(
                snapshot["repos"] + kept, key=lambda r: (r["days"][0][0], r["id"])
            )
            snapshot["private"] = mode
            snapshot["privateStale"] = True

    if same_content(previous, snapshot):
        age = moment(snapshot["generated"]) - moment(previous["generated"])
        if age < dt.timedelta(hours=args.heartbeat_hours):
            print("No new commits.")
            return 0
    Path(args.output).write_text(json.dumps(snapshot, separators=(",", ":")))
    total = sum(n for r in snapshot["repos"] for _, n in r["days"])
    print(f"Collected {total} commits in {len(snapshot['repos'])} repositories.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
