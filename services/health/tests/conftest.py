from __future__ import annotations

import pytest

from app.service import HealthService
from app.store.repo import HealthRepository
from tests.support import NOW, PLAN, SETTINGS, FakeAuthorizer, SpyRepo, seed


class Clock:
    def __init__(self) -> None:
        self.now = NOW

    def __call__(self):
        return self.now


@pytest.fixture
def clock():
    return Clock()


@pytest.fixture
def repo(tmp_path):
    return HealthRepository(str(tmp_path / "health.db"))


@pytest.fixture
def seeded(repo):
    seed(repo, "SETTINGS", SETTINGS)
    seed(repo, "PLAN", PLAN)
    return repo


@pytest.fixture
def repo_spy(seeded):
    return SpyRepo(seeded)


@pytest.fixture
def authorizer():
    return FakeAuthorizer()


@pytest.fixture
def service(repo_spy, authorizer, clock):
    return HealthService(repo_spy, authorizer, clock)


@pytest.fixture
def service_without_settings(repo, authorizer, clock):
    return HealthService(repo, authorizer, clock)
