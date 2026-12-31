"""HealthService: authorize first, then apply the record rules. REST and MCP both use it.

* The caller supplies only an opaque delegation (from transport). The actor is whatever
  Home resolves from it, never an argument.
* ONE Home request per operation, with every action it needs in one batch. Anything but
  a complete, positive answer reads and writes nothing and is not retried.
* A write is proposed, shown, then confirmed. A draft is shown to its proposer only.
* The only log line here is a static one with an error's type name: no payload, no id.
"""
from __future__ import annotations

import logging
import uuid
from collections.abc import Callable
from datetime import date, datetime, timedelta, timezone

from .authz import ANSWERED, SELF, SESSION_INVALID, Authorizer, Requirement
from .domain.alerts import day_alerts, lab_alerts, lab_checked
from .domain.day import dose_view, local_today, urine_total, water_total
from .domain.plans import changed_on, in_force, plan_of
from .domain.records import KINDS, MANAGED_KINDS, parse_record
from .domain.validate import HealthInvalid, choice, iso_date, zone_info
from .store.repo import DraftExpired, DraftNotFound, HealthRepository, VersionConflict

READ = ("VIEW",)
WRITE = ("VIEW", "CREATE", "UPDATE")
MANAGE = ("VIEW", "MANAGE")

CURRENT = "current"  # the one key of a managed record
LATEST = 3  # how many labs and notes the summary carries

# The date field of a record of something that already happened.
_PAST_DATE = {"LAB": "taken_on", "NOTE": "on"}
_FIRST_ZONE = timezone(timedelta(hours=14))  # where every date begins


class SessionInvalid(Exception):
    """No usable human session (missing or rejected delegation)."""


class AccessDenied(Exception):
    """Home answered and the actor may not do this."""


class PolicyUnavailable(Exception):
    """Home could not give a complete, trustworthy answer."""


_REFUSALS = (
    (SessionInvalid, 401, "SESSION_INVALID"),
    (AccessDenied, 403, "ACCESS_DENIED"),
    (DraftNotFound, 404, "NOT_FOUND"),
    (VersionConflict, 409, "VERSION_CONFLICT"),
    (DraftExpired, 409, "DRAFT_EXPIRED"),
    (PolicyUnavailable, 503, "SERVICE_UNAVAILABLE"),
)


def invalid(field: str, reason: str) -> dict:
    """The details of an INVALID_FIELD. ``field`` may hold typed text: never log it."""
    safe = field.encode("utf-8", "replace").decode("utf-8")  # a lone surrogate cannot be sent
    return {"field": safe, "reason": reason}


def refusal(error: Exception, logger: logging.Logger) -> tuple[int, str, dict]:
    """(HTTP status, code, details) of a failed operation, for both adapters."""
    if isinstance(error, HealthInvalid):
        return 422, "INVALID_FIELD", invalid(error.field, error.reason)
    for kind, status, code in _REFUSALS:
        if isinstance(error, kind):
            return status, code, {}
    # The type name only: a message or traceback may carry a payload.
    logger.error("health request failed: %s", type(error).__name__)
    return 503, "SERVICE_UNAVAILABLE", {}


def _storable(value: object) -> bool:
    """False for text with a lone surrogate, which the store cannot even look up."""
    try:
        str(value).encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def _version(record: dict | None) -> int | None:
    return record["version"] if record else None


def _payload(record: dict | None) -> dict | None:
    return record["payload"] if record else None


def _checked(kind: str, payload: dict, targets: dict | None) -> dict:
    """A copy for a view: each lab result carries ``checked`` (see ``lab_checked``)."""
    if kind != "LAB" or "results" not in payload:
        return payload
    return {**payload, "results": [
        {**result, "checked": lab_checked(result, targets)}
        for result in payload["results"]
    ]}


def _record(row: dict, targets: dict | None = None) -> dict:
    """A stored version as callers see it. A lab's alerts follow today's limits."""
    alerts = {"alerts": lab_alerts(row["payload"], targets)} if row["kind"] == "LAB" else {}
    return {
        "key": row["key"],
        "version": row["version"],
        "plan_version": row["plan_version"],
        "saved_by": row["actor"],
        "saved_at": row["created_at"],
        "source": row["source"],
        **alerts,
        "payload": _checked(row["kind"], row["payload"], targets),
    }


def _nothing(value: object) -> bool:
    """Nothing recorded, or a flag nobody set. 0 is a value."""
    return value is None or value is False or value == [] or value == "" or value == {}


def _pill(item: dict) -> tuple[str, str, str]:
    """What makes a plan item the same pill to the person who takes it."""
    return item["name"], item["dose"], item["moment"]


def _changes(before: object, after: object, field: str = "") -> list[dict]:
    """Field by field through objects; a list is one field."""
    if isinstance(before, dict) or isinstance(after, dict):
        old, new = before or {}, after or {}
        return [
            change
            for name in dict.fromkeys([*old, *new])
            for change in _changes(
                old.get(name), new.get(name), f"{field}.{name}" if field else name
            )
        ]
    if before == after or (_nothing(before) and _nothing(after)):
        return []
    return [{"field": field, "before": before, "after": after}]


def _totals(day: dict, bottles: dict) -> dict:
    """What the day's water and urine add up to; None for one that was not recorded."""
    water, urine = day.get("water"), day.get("urine")
    return {
        "water": None if water is None else water_total(water, bottles.get("water_bottle_ml")),
        "urine": None if urine is None else urine_total(urine, bottles.get("urine_bottle_ml")),
    }


def _missing_limits(targets: dict | None) -> list[str]:
    """What the doctor has not recorded, so that silence is not read as "all fine"."""
    targets = targets or {}
    missing = []
    # A lower limit alone says nothing about a pressure that is too high.
    if not targets.get("bp_call_above"):
        missing.append("BP")
    if targets.get("water_ml") is None:
        missing.append("WATER")
    # The same goes for potassium.
    if not any(
        call["test"] == "POTASSIUM" and call.get("above") is not None
        for call in targets.get("lab_call") or []
    ):
        missing.append("POTASSIUM")
    return missing


class HealthService:
    def __init__(
        self,
        repo: HealthRepository,
        authorizer: Authorizer,
        clock: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
    ) -> None:
        self._repo = repo
        self._authorizer = authorizer
        self._clock = clock

    # --- access ------------------------------------------------------------------
    def _authorize(
        self, delegation: str | None, person_id: str, actions: tuple[str, ...]
    ) -> str:
        """One Home request. Returns the actor Home resolved, or raises."""
        if not delegation:
            raise SessionInvalid()
        # Home resolves "SELF" to the actor; stored as written it would be shared by all.
        if not person_id or person_id != person_id.strip() or person_id == SELF:
            raise HealthInvalid("person_id", "INVALID_ID")
        try:
            batch = self._authorizer.authorize(
                delegation, [Requirement(person_id, action) for action in actions]
            )
        except Exception:
            raise PolicyUnavailable() from None
        if batch.outcome == SESSION_INVALID:
            raise SessionInvalid()
        if batch.outcome != ANSWERED:
            raise PolicyUnavailable()
        if not all(batch.is_allowed(person_id, action) for action in actions):
            raise AccessDenied()
        if not batch.actor_person_id:
            raise PolicyUnavailable()
        return batch.actor_person_id

    def _authorize_write(self, delegation: str | None, person_id: str, kind: str) -> str:
        if not delegation:
            raise SessionInvalid()
        choice(kind, "kind", KINDS)
        return self._authorize(
            delegation, person_id, MANAGE if kind in MANAGED_KINDS else WRITE
        )

    # --- writing -----------------------------------------------------------------
    def propose(
        self,
        delegation: str | None,
        person_id: str,
        kind: str,
        key: str | None,
        base_version: int,
        payload: dict,
        source: str,
    ) -> dict:
        actor = self._authorize_write(delegation, person_id, kind)
        now = self._clock()
        key = self._key(person_id, kind, key, now)
        if type(base_version) is not int:
            raise HealthInvalid("base_version", "INVALID_TYPE")
        saved = self._repo.latest(person_id, kind, key)
        # save_draft checks this again inside its transaction, so ``saved`` is what it saw.
        if base_version != (saved["version"] if saved else 0):
            raise VersionConflict()
        record = parse_record(kind, payload)
        self._check_date(person_id, kind, record, now)
        plan_version = None
        if kind == "PLAN":
            self._check_pill_ids(person_id, record)
        elif kind == "DAY":
            plan = self._plan_to_save(person_id, key, saved, now)
            self._check_doses(person_id, key, saved, record, plan)
            plan_version = _version(plan)
        draft_id = self._repo.save_draft(
            person_id, kind, key, base_version, record, actor, source, now,
            plan_version=plan_version,
        )
        if kind == "DAY" and (
            _version(self._plan_to_save(person_id, key, saved, now)) != plan_version
        ):
            raise VersionConflict()  # the plan changed under us; the id is never handed out
        targets = _payload(self._current(person_id, "TARGETS"))
        shown = _checked(kind, record, targets)
        before = _checked(kind, saved["payload"], targets) if saved else {}
        proposal = {
            "draft_id": draft_id,
            "key": key,
            "payload": shown,
            "changes": _changes(before, shown),
            "alerts": self._alerts(person_id, kind, record),
        }
        if kind == "PLAN":
            proposal["marked_today"] = self._marked_today(person_id, record, now)
        elif kind == "DAY":
            bottles = self._current(person_id, "SETTINGS")["payload"]
            proposal["totals"] = _totals(record, bottles)
        return proposal

    def confirm(
        self, delegation: str | None, person_id: str, kind: str, draft_id: str
    ) -> dict:
        actor = self._authorize_write(delegation, person_id, kind)
        # Someone else's draft, or another person's or kind's, looks like no draft at all.
        if not _storable(draft_id) or self._repo.draft_scope(draft_id) != (
            actor, person_id, kind
        ):
            raise DraftNotFound()
        written = self._repo.confirm(draft_id, actor, self._clock())
        return {"key": written["key"], "version": written["version"]}

    def _key(self, person_id: str, kind: str, key: str | None, now: datetime) -> str:
        if not _storable(key):
            raise HealthInvalid("key", "UNKNOWN_KEY")
        if kind == "DAY":
            return self._day_until(iso_date(key, "key"), self._today_required(person_id, now))
        if kind in MANAGED_KINDS:
            if key not in (None, CURRENT):
                raise HealthInvalid("key", "INVALID_KEY")
            return CURRENT
        if key is None:
            return str(uuid.uuid4())
        if not isinstance(key, str) or self._repo.latest(person_id, kind, key) is None:
            raise HealthInvalid("key", "UNKNOWN_KEY")
        return key

    @staticmethod
    def _day_until(day: str, today: date) -> str:
        """``day``, unless it has not come yet where the person lives."""
        if date.fromisoformat(day) > today:
            raise HealthInvalid("key", "IN_FUTURE")
        return day

    def _check_date(self, person_id: str, kind: str, record: dict, now: datetime) -> None:
        """Refuse a lab or a note dated after today. An appointment may be ahead."""
        field = _PAST_DATE.get(kind)
        if field is None:
            return
        settings = self._current(person_id, "SETTINGS")
        # Without a time zone, only a date that has begun nowhere is surely wrong.
        today = (
            local_today(now, settings["payload"]["timezone"])
            if settings else now.astimezone(_FIRST_ZONE).date()
        )
        if date.fromisoformat(record[field]) > today:
            raise HealthInvalid(field, "IN_FUTURE")

    def _check_pill_ids(self, person_id: str, plan: dict) -> None:
        """A pill id means one name and dose for ever: saved days point at it."""
        plans = self._plans(person_id)
        used: dict[str, set] = {}
        for version in plans:
            for item in version["payload"]["items"]:
                used.setdefault(item["id"], set()).add((item["name"], item["dose"]))
        for index, item in enumerate(plan["items"]):
            if used.get(item["id"], set()) - {(item["name"], item["dose"])}:
                raise HealthInvalid(f"items.{index}.id", "REUSED")
        self._check_unchanged_pills(plans[-1]["payload"]["items"] if plans else [], plan)

    @staticmethod
    def _check_unchanged_pills(current: list[dict], plan: dict) -> None:
        """An unchanged pill keeps its id: under a new one, a pill already taken today
        would look pending."""
        kept = {item["id"] for item in plan["items"]}
        known = {item["id"] for item in current}
        dropped = {_pill(item) for item in current if item["id"] not in kept}
        for index, item in enumerate(plan["items"]):
            if item["id"] not in known and _pill(item) in dropped:
                raise HealthInvalid(f"items.{index}.id", "SAME_PILL")

    def _marked_today(self, person_id: str, plan: dict, now: datetime) -> list[dict]:
        """Pills already marked today that ``plan`` no longer has: a replacement of one
        of them would look pending."""
        if self._current(person_id, "SETTINGS") is None:
            return []
        today = self._today_required(person_id, now).isoformat()
        saved = self._repo.latest(person_id, "DAY", today)
        kept = {item["id"] for item in plan["items"]}
        doses = (_payload(saved) or {}).get("doses") or {}
        dropped = [item_id for item_id in doses if item_id not in kept]
        if not dropped:
            return []
        pills = self._pills_of(person_id, today)
        return [
            {name: row[name] for name in ("item_id", "name", "dose", "state", "time")}
            for row in dose_view(
                saved["payload"], {"items": [pills[item_id] for item_id in dropped]}
            )
        ]

    def _check_doses(
        self, person_id: str, on: str, saved: dict | None, record: dict, plan: dict | None
    ) -> None:
        """Refuse a pill that is not in the day's plan, was in no plan in force at some
        time that day, and is not already marked that day."""
        plans = in_force(self._plans(person_id), on, self._zone(person_id))
        if plan:
            plans.append(plan)
        known = {item["id"] for version in plans for item in version["payload"]["items"]}
        if saved:
            known.update(saved["payload"].get("doses") or {})
        for item_id in record.get("doses") or {}:
            if item_id not in known:
                raise HealthInvalid(f"doses.{item_id}", "UNKNOWN_ITEM")

    # --- the plan of a day -------------------------------------------------------
    def _plans(self, person_id: str) -> list[dict]:
        return self._repo.history(person_id, "PLAN", CURRENT)

    def _day_plan(
        self, person_id: str, on: str, saved: dict | None, today: str
    ) -> dict | None:
        """The PLAN version a day is read and saved with.

        Today follows the current plan. A past day keeps the one it was last saved with;
        never saved, it takes the one that person had that day.
        """
        if on == today:
            return self._current(person_id, "PLAN")
        if saved is None:
            return plan_of(self._plans(person_id), on, self._zone(person_id))
        if saved["plan_version"] is None:
            return None
        return self._repo.version(person_id, "PLAN", CURRENT, saved["plan_version"])

    def _plan_to_save(
        self, person_id: str, on: str, saved: dict | None, now: datetime
    ) -> dict | None:
        """As ``_day_plan``, but correcting a day saved without a plan gives it one."""
        today = self._today_required(person_id, now).isoformat()
        plan = self._day_plan(person_id, on, saved, today)
        return plan or self._current(person_id, "PLAN")

    def _pills_of(self, person_id: str, on: str) -> dict[str, dict]:
        """Every pill a mark of that day can name, as the latest plan of that day had it.

        The person's other plans come last. They matter only if the time zone was
        corrected after the mark: a pill that was taken must never lose its name.
        """
        plans = self._plans(person_id)
        of_the_day = {plan["version"] for plan in in_force(plans, on, self._zone(person_id))}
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

    # --- reading -----------------------------------------------------------------
    def get_day(self, delegation: str | None, person_id: str, day: str | None) -> dict:
        self._authorize(delegation, person_id, READ)
        today = self._today_required(person_id, self._clock())
        on = today.isoformat() if day is None else self._day_until(iso_date(day, "day"), today)
        return self._day_view(person_id, on, today.isoformat())

    def get_summary(self, delegation: str | None, person_id: str) -> dict:
        self._authorize(delegation, person_id, READ)
        settings = self._current(person_id, "SETTINGS")
        targets = self._current(person_id, "TARGETS")
        today = next_appointment = None
        if settings:
            zone = settings["payload"]["timezone"]
            here = self._clock().astimezone(zone_info(zone, "timezone"))
            on, clock_now = here.date().isoformat(), here.strftime("%H:%M")
            today = self._day_view(person_id, on, on)
            upcoming = [
                row for row in self._repo.list_latest(person_id, "APPOINTMENT", on, None)
                # Today's one is over once its time has passed; without a time it stays.
                if not row["payload"].get("withdrawn") and (
                    row["payload"]["on"] != on
                    or not row["payload"]["time"]
                    or row["payload"]["time"] >= clock_now
                )
            ]
            if upcoming:
                next_appointment = _record(min(
                    upcoming, key=lambda r: (r["payload"]["on"], r["payload"]["time"] or "")
                ))
        return {
            "today": today,
            "latest_labs": self._newest(person_id, "LAB", _payload(targets)),
            "next_appointment": next_appointment,
            "latest_notes": self._newest(person_id, "NOTE"),
            "targets": _record(targets) if targets else None,
            "settings": _record(settings) if settings else None,
            "missing_limits": _missing_limits(_payload(targets)),
        }

    def list_records(
        self,
        delegation: str | None,
        person_id: str,
        kind: str,
        start: str | None,
        end: str | None,
    ) -> list[dict]:
        if not delegation:
            raise SessionInvalid()
        choice(kind, "kind", KINDS)
        self._authorize(delegation, person_id, READ)
        for name, bound in (("start", start), ("end", end)):
            if bound is not None:
                iso_date(bound, name)
        targets = _payload(self._current(person_id, "TARGETS"))
        rows = self._repo.list_latest(person_id, kind, start, end)
        return [_record(row, targets) for row in rows]

    def _current(self, person_id: str, kind: str) -> dict | None:
        return self._repo.latest(person_id, kind, CURRENT)

    def _newest(
        self, person_id: str, kind: str, targets: dict | None = None
    ) -> list[dict]:
        rows = [
            row for row in self._repo.list_latest(person_id, kind, None, None)
            if not row["payload"].get("withdrawn")
        ]
        return [_record(row, targets) for row in reversed(rows[-LATEST:])]

    def _zone(self, person_id: str) -> str:
        settings = self._current(person_id, "SETTINGS")
        if settings is None:
            raise HealthInvalid("settings.timezone", "MISSING")
        return settings["payload"]["timezone"]

    def _today_required(self, person_id: str, now: datetime) -> date:
        return local_today(now, self._zone(person_id))

    def _dose_rows(
        self, person_id: str, on: str, day: dict, plan: dict | None
    ) -> list[dict]:
        """The pills marked that day that are not in ``plan``, then the plan's.

        Stopped ones lead, so that nobody reads a replacement as pending before seeing
        that the pill it replaces was already marked.
        """
        items = {item["id"]: item for item in (plan or {}).get("items") or []}
        rows = [
            {**row, "missed_instruction": items[row["item_id"]].get("missed_instruction"),
             "stopped": False}
            for row in dose_view(day, plan)
        ]
        left = [item_id for item_id in day.get("doses") or {} if item_id not in items]
        if left:
            pills = self._pills_of(person_id, on)
            # No instruction: what to do about a missed stopped pill is not ours to quote.
            rows = [
                {**row, "missed_instruction": None, "stopped": True}
                for row in dose_view(day, {"items": [pills[item_id] for item_id in left]})
            ] + rows
        return rows

    def _totals_settings(self, person_id: str, saved: dict) -> dict:
        """The settings in force when this version of the day was saved."""
        in_force = [
            version["payload"]
            for version in self._repo.history(person_id, "SETTINGS", CURRENT)
            if version["created_at"] <= saved["created_at"]
        ]
        return in_force[-1] if in_force else {}

    def _alerts(self, person_id: str, kind: str, record: dict) -> list[dict]:
        rule = {"DAY": day_alerts, "LAB": lab_alerts}.get(kind)
        if rule is None:
            return []
        return rule(record, _payload(self._current(person_id, "TARGETS")))

    def _day_view(self, person_id: str, on: str, today: str) -> dict:
        saved = self._repo.latest(person_id, "DAY", on)
        day = saved["payload"] if saved else {}
        plan = self._day_plan(person_id, on, saved, today)
        plan_version = _version(plan)
        plan_changed = (
            saved is not None
            and self._repo.version(person_id, "DAY", on, 1)["plan_version"] != plan_version
        ) or changed_on(self._plans(person_id), on, self._zone(person_id))
        # Only a saved day has water or urine to total.
        bottles = self._totals_settings(person_id, saved) if saved else {}
        water, urine = (
            {**day[name], "total": total} if total else None
            for name, total in _totals(day, bottles).items()
        )
        return {
            "date": on,
            "version": saved["version"] if saved else 0,
            "saved_by": saved["actor"] if saved else None,
            "saved_at": saved["created_at"] if saved else None,
            "doses": self._dose_rows(person_id, on, day, _payload(plan)),
            "bp": day.get("bp"),
            "water": water,
            "urine": urine,
            "meals": day.get("meals"),
            "symptoms": day.get("symptoms"),
            "alerts": self._alerts(person_id, "DAY", day),
            "plan_version": plan_version if saved else None,
            "plan_changed": plan_changed,
        }
