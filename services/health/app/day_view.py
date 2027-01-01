"""The view of one day: what was saved, over the pill plan that counts for that day.

It reads only, and asks nobody for permission: ``HealthService`` authorizes first.
"""
from __future__ import annotations

from .domain.alerts import day_alerts
from .domain.day import dose_view, urine_total, water_total
from .domain.plans import changed_on, ids_of_medicine, in_force, plan_of
from .domain.records import NOT_DAILY
from .domain.validate import HealthInvalid
from .store.repo import HealthRepository

CURRENT = "current"  # the one key of a managed record


def version_of(record: dict | None) -> int | None:
    return record["version"] if record else None


def payload_of(record: dict | None) -> dict | None:
    return record["payload"] if record else None


def names_of(settings: dict | None) -> dict[str, str]:
    """What the family calls each person, by person id. Settings may predate the list."""
    people = (payload_of(settings) or {}).get("people") or []
    return {person["person_id"]: person["name"] for person in people}


def totals_of(day: dict, bottles: dict) -> dict:
    """What the day's water and urine add up to; None for one that was not recorded."""
    water, urine = day.get("water"), day.get("urine")
    return {
        "water": None if water is None else water_total(water, bottles.get("water_bottle_ml")),
        "urine": None if urine is None else urine_total(urine, bottles.get("urine_bottle_ml")),
    }


class DayViews:
    """The days of a person, and the pill plan and time zone each one is read with."""

    def __init__(self, repo: HealthRepository) -> None:
        self._repo = repo

    def zone(self, person_id: str) -> str:
        settings = self._repo.latest(person_id, "SETTINGS", CURRENT)
        if settings is None:
            raise HealthInvalid("settings.timezone", "MISSING")
        return settings["payload"]["timezone"]

    def plans(self, person_id: str) -> list[dict]:
        return self._repo.history(person_id, "PLAN", CURRENT)

    def plan(
        self, person_id: str, on: str, saved: dict | None, today: str
    ) -> dict | None:
        """The PLAN version a day is read and saved with.

        Today follows the current plan. A past day keeps the one it was last saved with;
        never saved, it takes the one that person had that day.
        """
        if on == today:
            return self._repo.latest(person_id, "PLAN", CURRENT)
        if saved is None:
            return plan_of(self.plans(person_id), on, self.zone(person_id))
        if saved["plan_version"] is None:
            return None
        return self._repo.version(person_id, "PLAN", CURRENT, saved["plan_version"])

    def pills(self, person_id: str, on: str) -> dict[str, dict]:
        """Every pill a mark of that day can name, as the latest plan of that day had it.

        The person's other plans come last. They matter only if the time zone was
        corrected after the mark: a pill that was taken must never lose its name.
        """
        plans = self.plans(person_id)
        of_the_day = {plan["version"] for plan in in_force(plans, on, self.zone(person_id))}
        of_the_day.update(
            version["plan_version"] for version in self._repo.history(person_id, "DAY", on)
        )
        pills: dict[str, dict] = {}
        for plan in sorted(
            plans, key=lambda p: (p["version"] in of_the_day, p["version"]), reverse=True
        ):
            for item in plan["payload"]["items"]:
                pills.setdefault(item["id"], item)
        return pills

    def _dose_rows(
        self, person_id: str, on: str, day: dict, plan: dict | None, plans: list[dict]
    ) -> list[dict]:
        """The pills marked that day that are not in ``plan``, then the plan's.

        ``stopped`` is about the plan of that day, and a later one can have the pill: see
        ``view``. Stopped ones lead, so that nobody reads a replacement as pending before
        seeing that the pill it replaces was already marked. ``plans`` is every plan the person
        has had: a medicine keeps its last date when its dose, and so its id, changes.
        """
        items = {item["id"]: item for item in (plan or {}).get("items") or []}
        rows = [
            {**row, "missed_instruction": items[row["item_id"]].get("missed_instruction"),
             "stopped": False}
            for row in dose_view(day, plan)
        ]
        left = [item_id for item_id in day.get("doses") or {} if item_id not in items]
        if left:
            pills = self.pills(person_id, on)
            # No instruction: what to do about a missed stopped pill is not ours to quote.
            rows = [
                {**row, "missed_instruction": None, "stopped": True}
                for row in dose_view(day, {"items": [pills[item_id] for item_id in left]})
            ] + rows
        return [
            {**row, "last_taken_on": (
                self._repo.last_taken(
                    person_id, ids_of_medicine(plans, row["item_id"], row["name"]), on)
                if row["moment"] == NOT_DAILY else None
            )}
            for row in rows
        ]

    @staticmethod
    def _other_pills(plans: list[dict], day: dict, plan: dict | None) -> list[dict]:
        """The pills nobody marked that only the other ``plans`` of that day have, as the
        latest of them had each one."""
        known = {item["id"] for item in (plan or {}).get("items") or []}
        known.update(day.get("doses") or {})
        others: dict[str, dict] = {}
        for version in reversed(plans):
            for item in version["payload"]["items"]:
                if item["id"] not in known:
                    others.setdefault(item["id"], item)
        return [
            {"item_id": item_id, **{name: item[name] for name in ("name", "dose", "moment")}}
            for item_id, item in others.items()
        ]

    def _totals_settings(self, person_id: str, saved: dict) -> dict:
        """The settings in force when this version of the day was saved."""
        in_force = [
            version["payload"]
            for version in self._repo.history(person_id, "SETTINGS", CURRENT)
            if version["created_at"] <= saved["created_at"]
        ]
        return in_force[-1] if in_force else {}

    def view(self, person_id: str, on: str, today: str) -> dict:
        saved = self._repo.latest(person_id, "DAY", on)
        day = saved["payload"] if saved else {}
        plan = self.plan(person_id, on, saved, today)
        plan_version = version_of(plan)
        plans, zone = self.plans(person_id), self.zone(person_id)
        plan_changed = (
            saved is not None
            and self._repo.version(person_id, "DAY", on, 1)["plan_version"] != plan_version
        ) or changed_on(plans, on, zone)
        names = names_of(self._repo.latest(person_id, "SETTINGS", CURRENT))
        targets = self._repo.latest(person_id, "TARGETS", CURRENT)
        # A past day keeps its plan, so a pill outside it may have left the list or may have
        # come later. Each row says whether the person's list of now has it.
        now = {item["id"] for item in plans[-1]["payload"]["items"]} if plans else set()

        def with_now(rows: list[dict]) -> list[dict]:
            return [{**row, "in_current_plan": row["item_id"] in now} for row in rows]

        # Only a saved day has water or urine to total.
        bottles = self._totals_settings(person_id, saved) if saved else {}
        water, urine = (
            {**day[name], "total": total} if total else None
            for name, total in totals_of(day, bottles).items()
        )
        return {
            "date": on,
            "version": saved["version"] if saved else 0,
            "saved_by": saved["actor"] if saved else None,
            "saved_by_name": names.get(saved["actor"]) if saved else None,
            "saved_at": saved["created_at"] if saved else None,
            "payload": day,
            "doses": with_now(self._dose_rows(person_id, on, day, payload_of(plan), plans)),
            "other_pills": with_now(
                self._other_pills(in_force(plans, on, zone), day, payload_of(plan))),
            "bp": day.get("bp"),
            "weight_g": day.get("weight_g"),
            "water": water,
            "urine": urine,
            "meals": day.get("meals"),
            "symptoms": day.get("symptoms"),
            "alerts": day_alerts(day, payload_of(targets)),
            "plan_version": plan_version if saved else None,
            "plan_changed": plan_changed,
        }
