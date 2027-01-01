"""Business-only Nutrition MCP for the unprivileged Home Agent.

G1.6: no tool accepts ``actor_person_id``. Nutrition resolves the acting Person
INDEPENDENTLY from the delegated human session carried in transport context, so the
Home Agent cannot assert an identity to this service.
"""
from __future__ import annotations

import os
from collections.abc import Callable
from typing import Any

from fastmcp import FastMCP

from nutrition_domain.profile import ProfileInvalid

from ..deps import build_diary_service, build_profile_service, build_service
from ..diary.service import BLS_ATTRIBUTION, DraftExpired, DraftNotFound, EntryNotFound, ProviderUnavailable
from ..session import NO_SESSION, current_delegation


mcp = FastMCP("episteck-nutrition")
_profile = build_profile_service()
_svc = build_service(_profile)
_diary = build_diary_service(_profile)


def _authorized(operation: Callable[[], Any]):
    try:
        return operation()
    except PermissionError as error:
        return {"allow": False, "error": "access_denied", "reason": str(error)}


def _session() -> str | None:
    """Trusted human session for this request. Never a tool parameter."""
    return current_delegation()


@mcp.tool
def get_nutrition_profile(
    subject_person_id: str
) -> dict:
    """Read the person's current profile: inputs, mode, targets with their sources and history.

    The profile is returned whenever anything was saved for the person, even only a mode.
    "onboarded": false means no profile has been confirmed yet (only the mode or older
    migrated data exists): offer onboarding. {"error": "no profile"} only when nothing
    exists for the person at all.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. The targets are empty and nothing is
    missing. Do not offer onboarding in mode DOCTOR: it exists to calculate goals.
    """
    return _authorized(
        lambda: _profile.get_profile_view(_session(), subject_person_id)
        or {"error": "no profile"}
    )


@mcp.tool
def evaluate_meal(foods: list[dict]) -> dict:
    """Deterministically compute nutrient totals for confirmed food amounts."""
    return _svc.evaluate_meal(foods)


@mcp.tool
def propose_meal_change(foods: list[dict]) -> dict:
    """Return a non-authoritative proposal that still requires user confirmation."""
    return _svc.propose_change(foods)


@mcp.tool
def search_recipes(query: str) -> list:
    """Search recipes through the credential-hiding Mealie adapter."""
    return _svc.mealie.search_recipes(query) if _svc.mealie else []


@mcp.tool
def get_meal_plan(
    subject_person_id: str,
    start_date: str,
    end_date: str,
) -> list | dict:
    """Read the provider meal plan only after Home authorizes Nutrition VIEW."""
    return _authorized(
        lambda: _svc.get_meal_plan(_session(), subject_person_id, start_date, end_date)
    )


@mcp.tool
def search_foods(query: str) -> list:
    """Search configured food databases without returning nutrient numbers."""
    hits = _svc.provider.search_food(query)
    return [
        {
            "food_id": hit.food_id,
            "name": hit.name,
            "provider": hit.food_id.split(":", 1)[0],
        }
        for hit in hits
    ]


@mcp.tool
def get_food_detail(food_id: str) -> dict:
    """Get source-labelled nutrients per 100g; absent nutrients remain unknown."""
    record = _svc.provider.get_food(food_id)
    return {
        "food_id": record.food_id,
        "name": record.name,
        "source": record.source,
        "nutrients_per_100g": {
            nutrient: str(value)
            for nutrient, value in record.nutrients_per_100g.items()
        },
        "known_nutrients": sorted(record.nutrients_per_100g),
        "attribution": [BLS_ATTRIBUTION] if record.source == "BLS" else [],
    }


@mcp.tool
def get_pregnancy_profile(
    subject_person_id: str
) -> dict:
    """Read the person's current profile, including pregnancy mode, trimester and targets.

    Same result as get_nutrition_profile. The profile is returned whenever anything was
    saved for the person, even only a mode. "onboarded": false means no profile has been
    confirmed yet (only the mode or older migrated data exists): offer onboarding.
    {"error": "no profile"} only when nothing exists for the person at all.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. The targets are empty and nothing is
    missing. Do not offer onboarding in mode DOCTOR: it exists to calculate goals.
    """
    return _authorized(
        lambda: _profile.get_profile_view(_session(), subject_person_id)
        or {"error": "no profile"}
    )


@mcp.tool
def plan_menu(
    subject_person_id: str, meals: list[dict]
) -> dict:
    """Evaluate a proposed menu after Home authorizes Nutrition VIEW.

    gap_vs_reference compares the menu with the person's targets in force today.
    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. gap_vs_reference is empty then: say only
    what the menu contains, never whether it is enough or too much.
    """
    return _authorized(
        lambda: _svc.plan_menu(_session(), subject_person_id, meals)
    )


def _diary_call(operation: Callable[[], Any]):
    """Access refusals keep the existing shape; diary errors become a bare code."""
    try:
        return _authorized(operation)
    except (DraftNotFound, EntryNotFound):
        return {"error": "NOT_FOUND"}
    except DraftExpired:
        return {"error": "DRAFT_EXPIRED"}
    except ProviderUnavailable:
        return {"error": "PROVIDER_UNAVAILABLE"}
    except ProfileInvalid as error:
        return {"error": "INVALID_FIELD", "field": getattr(error, "field", None),
                "reason": getattr(error, "reason", "INVALID")}
    except ValueError as error:
        return {"error": "INVALID_ITEM", "field": getattr(error, "field", None)}


_ITEM_GUIDE = """Each item is an object with these fields:
      label: what the person called it (text, 1 to 120 characters).
      food_id: the id from search_foods, or null for a food no source knows.
      amount: a number (or numeric text) of the unit.
      unit: one of these exact, case-sensitive tokens. Anything else (grams, G,
        Glass, ...) is rejected with INVALID_ITEM.
        g, ml, serving;
        serving uses the food's own serving size; when the food has none, the result is INVALID_ITEM and you must send grams_estimate instead.
        small_glass (150 ml), glass (200), large_glass (300), cup (250), can (330),
        tablespoon (15), teaspoon (5);
        piece, slice, plate, portion: these four REQUIRE grams_estimate.
      stated: a real boolean, true only when the person gave the exact amount.
      grams_estimate: your estimate of the TOTAL grams of the item (not per unit);
        required for piece, slice, plate and portion, optional otherwise."""


_PROPOSE_DOC = """Draft what the person says they ate or drank. Drafts never count in the day totals.

    Call this first whenever the person reports food. """ + _ITEM_GUIDE + """

    consumed_at is an ISO time and defaults to now (a time in the future is rejected).
    The returned ``day`` does NOT include this draft, because drafts never count: do
    not report the food as included in the day. Show the person the returned items and
    the free-sugars figure, then call confirm_intake only after they say yes. To change
    a draft before confirming, call propose_intake again with the corrected items (an
    unconfirmed draft never counts, so the old one is simply left behind). Unknown sugar
    is null, never 0: free_sugars_known_g is the known sum and items_uncounted says how
    many items could not be counted. Show the returned attribution text.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. With a null limit say only the grams, and
    quote no general reference in its place. With mode_now DOCTOR, the goals of an earlier
    day are not the person's goals now; do not compare with them.
    """


@mcp.tool(description=_PROPOSE_DOC)
def propose_intake(
    subject_person_id: str, items: list[dict], consumed_at: str | None = None
) -> dict:
    return _diary_call(
        lambda: _diary.propose_intake(_session(), subject_person_id, items, consumed_at)
    )


@mcp.tool
def confirm_intake(subject_person_id: str, draft_id: str) -> dict:
    """Turn a draft into a real diary entry so it counts toward the day.

    Call this only after the person has clearly said yes to the draft. Repeating it
    for the same draft is safe. Drafts expire after 24 hours (error DRAFT_EXPIRED);
    propose again in that case. The result may show entry.voided == true if the entry
    was voided since; then do not say "guardado" (saved), tell the person it was removed.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. With a null limit say only the grams, and
    quote no general reference in its place. With mode_now DOCTOR, the goals of an earlier
    day are not the person's goals now; do not compare with them.
    """
    return _diary_call(lambda: _diary.confirm_intake(_session(), subject_person_id, draft_id))


_CORRECT_DOC = """Replace the items of a confirmed entry when the person corrects what they ate.

    Send the full corrected item list. """ + _ITEM_GUIDE + """

    The earlier version is kept in the history; the day totals use the new one. Cannot
    correct an entry that was voided. The returned ``day`` is the day after the
    correction. Drafts never count; this change applies to the confirmed entry at once.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. With a null limit say only the grams, and
    quote no general reference in its place. With mode_now DOCTOR, the goals of an earlier
    day are not the person's goals now; do not compare with them.
    """


@mcp.tool(description=_CORRECT_DOC)
def correct_intake(subject_person_id: str, entry_id: str, items: list[dict]) -> dict:
    return _diary_call(
        lambda: _diary.correct_intake(_session(), subject_person_id, entry_id, items)
    )


@mcp.tool
def void_intake(subject_person_id: str, entry_id: str) -> dict:
    """Remove a confirmed entry from the day because it was a mistake.

    The entry stays in the history as voided and stops counting in the totals.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. With a null limit say only the grams, and
    quote no general reference in its place. With mode_now DOCTOR, the goals of an earlier
    day are not the person's goals now; do not compare with them.
    """
    return _diary_call(lambda: _diary.void_intake(_session(), subject_person_id, entry_id))


@mcp.tool
def get_diary_entry(subject_person_id: str, entry_id: str) -> dict:
    """Read one confirmed diary entry with its items and frozen nutrient facts."""
    return _diary_call(lambda: _diary.get_entry(_session(), subject_person_id, entry_id))


@mcp.tool
def get_day_summary(subject_person_id: str, date: str | None = None) -> dict:
    """Read one day with the confirmed entries, free sugars and nutrient totals.

    date is YYYY-MM-DD (local date); leave it out for today in the diary's own timezone,
    so you never have to work out the date yourself.

    Only confirmed entries count; drafts never do. free_sugars_known_g is the known
    sum against the daily limit; items_uncounted says how many items could not be
    counted. Unknown sugar is null, never 0.

    profile_version is the profile version in force that day (null without one).
    nutrients has one entry per nutrient (energy_kcal, protein_g, fat_g, carb_g,
    fiber_g and the micronutrients) with: known, the known total (null = unknown,
    never 0); items_uncounted, the items that could not be counted for it; status
    (NONE, KNOWN or PARTIAL); target, that day's target (null without a profile,
    when an input is missing, or for carb_g, which has no target); and percent of
    the target (null when either is unknown). Never add up nutrients yourself.

    mode is the mode in force that day. In mode DOCTOR the goals are the doctor's: no
    goal, target or limit is calculated, and you must not offer or estimate one. The
    limit and every target and percent are null then: say only the amounts, never whether
    they are enough or too much, and quote no general reference in their place. mode_now
    is there only for a person in mode DOCTOR today. With mode_now DOCTOR, the goals of an
    earlier day are not the person's goals now; do not compare with them.
    """
    return _diary_call(lambda: _diary.get_day_summary(_session(), subject_person_id, date))


@mcp.tool
def close_day(subject_person_id: str, date: str | None = None) -> dict:
    """Mark a day as finished and return its final summary.

    date is YYYY-MM-DD; leave it out for today in the diary's own timezone.

    Call it only when the person says the day is done. A day that has not started
    yet cannot be closed.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. With a null limit say only the grams, and
    quote no general reference in its place. With mode_now DOCTOR, the goals of an earlier
    day are not the person's goals now; do not compare with them.
    """
    return _diary_call(lambda: _diary.close_day(_session(), subject_person_id, date))


@mcp.tool
def set_nutrition_mode(
    subject_person_id: str, mode: str, due_date: str | None = None
) -> dict:
    """Set the person's mode: GENERAL, PREGNANCY or DOCTOR.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. The change applies from today; a first
    version in DOCTOR also covers the earlier days. It clears the goal, the due date and
    the weight before a pregnancy, and keeps the rest.

    due_date (YYYY-MM-DD) is allowed only with PREGNANCY and gives the trimester.
    Call it only when the person tells you; never infer a pregnancy or that a doctor
    sets the goals, and never propose leaving DOCTOR to get goals.
    """
    return _diary_call(
        lambda: _diary.set_mode(_session(), subject_person_id, mode, due_date)
    )


_PROPOSE_PROFILE_DOC = """Draft a change to the person's profile (body data, activity, goal, food notes). Nothing is saved yet.

    Send only the fields the person gave in this conversation; never guess or fill in
    a field they did not mention. Numbers may use a decimal comma (82,5). ``changes``
    is an object with any of these keys:
      birth_date: YYYY-MM-DD.
      sex: MALE or FEMALE.
      height_cm, weight_kg: numbers.
      weight_measured_on: YYYY-MM-DD, the day the weight was measured.
      activity_pal: one of 1.4, 1.6, 1.8, 2.0. Choose the value from what the person
        describes and always show the chosen value to the person.
      training_sessions_per_week: whole number 0 to 14.
      training_note: short free text about the training.
      goal: MAINTAIN, LOSE_FAT, BUILD_MUSCLE or PERFORMANCE (only in GENERAL mode).
      pre_pregnancy_weight_kg: number, only in pregnancy mode.
      preferences, dislikes, intolerances: free text.
    Sending null for a field clears it. Mode and due date are not changed here; they
    change only through set_nutrition_mode.

    The result has draft_id, ``changed`` and the targets before and after. Show the
    person targets_after with their sources, then ask "¿Lo guardo? (sí / corrige)".
    Call confirm_profile only after a yes; on a correction call propose_profile again.
    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. targets_after is empty then: show the changed
    fields instead, and never ask for body data to calculate a goal.
    A draft saves nothing. Unknown or invalid input is returned as INVALID_FIELD with
    the field name and a reason code (for example UNDER_19: a profile is only for
    adults from 19; MEASUREMENT_TOO_OLD: ask for a weight from the last 90 days;
    NOT_ALLOWED_IN_MODE: the field does not apply in the current mode). Explain the
    reason to the person in plain words.
    """


@mcp.tool(description=_PROPOSE_PROFILE_DOC)
def propose_profile(subject_person_id: str, changes: dict) -> dict:
    return _diary_call(lambda: _profile.propose_profile(_session(), subject_person_id, changes))


@mcp.tool
def confirm_profile(subject_person_id: str, draft_id: str) -> dict:
    """Save a profile draft as the person's new profile version.

    Call this only after the person has clearly said yes to the proposed targets.
    Repeating it for the same draft is safe. Drafts expire after 24 hours (error
    DRAFT_EXPIRED); propose again in that case. The result is {"profile": ..., "created":
    true or false}; created is false when this draft was already saved.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. The yes is to the changed fields then.
    """
    return _diary_call(lambda: _profile.confirm_profile(_session(), subject_person_id, draft_id))


@mcp.tool
def get_period_summary(
    subject_person_id: str, start: str | None = None, end: str | None = None
) -> dict:
    """Read nutrient totals and averages over several days (at most 31).

    start and end are YYYY-MM-DD local dates; leave both out for the last 7 days
    ending today. Never add up nutrients yourself: use these totals and averages.
    Only confirmed entries count; unknown values are null, never 0, and
    items_uncounted says how many items could not be counted. Each day's free_sugars
    gives the known grams, status and percent of that day's limit; averages include
    free_sugars_g. has_profile means the
    person is onboarded (a profile has been confirmed); when it is false, energy and
    protein have no targets yet and the person can be offered onboarding.

    In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated,
    and you must not offer or estimate one. mode_now is there only for a person in mode
    DOCTOR today, also when the period ends before the change. Do not offer onboarding in
    mode DOCTOR, whatever has_profile says. Every average_percent is null then: say only
    the amounts. A day before the change keeps the targets and percents it had; they are
    not the person's goals now, so never quote them as such.
    """
    return _diary_call(lambda: _diary.get_period_summary(_session(), subject_person_id, start, end))


if __name__ == "__main__":
    mcp.run(
        transport="http",
        host="0.0.0.0",
        port=int(os.environ.get("MCP_PORT", "9931")),
    )
