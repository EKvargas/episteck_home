"""Which pill plan counts for a day, from every PLAN version in order.

Pure code. A version is in force from the moment it was saved until the next one was, and
a day is a calendar date where the person lives.
"""
from __future__ import annotations

from datetime import date, datetime, time

from app.domain.validate import zone_info


def _saved_at(plan: dict, tz: str) -> datetime:
    """When it was saved, on the clock of the person's home (naive, to compare dates)."""
    saved_at = datetime.fromisoformat(plan["created_at"])
    return saved_at.astimezone(zone_info(tz, "timezone")).replace(tzinfo=None)


def plan_of(plans: list[dict], on: str, tz: str) -> dict | None:
    """The latest plan saved on or before ``on``; if there is none, the current plan."""
    day = date.fromisoformat(on)
    earlier = [plan for plan in plans if _saved_at(plan, tz).date() <= day]
    return (earlier or plans or [None])[-1]


def in_force(plans: list[dict], on: str, tz: str) -> list[dict]:
    """Every plan that counted at some time during ``on``."""
    day = date.fromisoformat(on)
    midnight = datetime.combine(day, time())
    return [
        plan
        for plan, following in zip(plans, [*plans[1:], None])
        if _saved_at(plan, tz).date() <= day
        and (following is None or _saved_at(following, tz) > midnight)
    ]


def changed_on(plans: list[dict], on: str, tz: str) -> bool:
    """Whether a plan replaced an earlier one on that date."""
    day = date.fromisoformat(on)
    return any(_saved_at(plan, tz).date() == day for plan in plans[1:])
