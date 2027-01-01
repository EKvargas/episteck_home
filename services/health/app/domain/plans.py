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


def _medicine(name: str) -> str:
    """A name as compared: case and spacing do not make another medicine."""
    return " ".join(name.split()).casefold()


def ids_of_medicine(plans: list[dict], item_id: str, name: str) -> list[str]:
    """``item_id`` and every id that ever stood for the medicine called ``name``.

    An id means one name and dose, so a changed dose starts a new one. The dose and the
    moment are not compared: it is the same medicine in the person's body.
    """
    same = {
        item["id"]
        for plan in plans
        for item in plan["payload"]["items"]
        if _medicine(item["name"]) == _medicine(name)
    }
    return sorted(same | {item_id})


def changed_on(plans: list[dict], on: str, tz: str) -> bool:
    """Whether a plan replaced an earlier one on that date."""
    day = date.fromisoformat(on)
    return any(_saved_at(plan, tz).date() == day for plan in plans[1:])
