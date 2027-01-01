"""Mode DOCTOR: the person's doctor sets the goals, so no answer carries, asks for or offers one."""
from __future__ import annotations

import asyncio
import re
from datetime import datetime, timezone
from decimal import Decimal

import pytest
from nutrition_domain.nutrient_totals import DAY_NUTRIENTS
from nutrition_domain.profile import ProfileInvalid

from app.deps import targets_today_from
from app.diary.service import DiaryService
from app.profile.service import ProfileService
from app.providers.synthetic import SyntheticFoodProvider
from app.service import NutritionService
from app.store.diary_sqlite import SqliteDiaryStore
from app.store.profile_sqlite import SqliteProfileStore
from tests.support import AllowAllAuthorizer
from tests.test_diary_api import COLA as API_COLA, H, PERSON, _tool, api  # noqa: F401
from tests.test_profile_api import _Session

S = "delegation-token"
P = "PSN-00001"
CHICKEN = {"label": "Pollo", "food_id": "syn-chicken-breast", "amount": 200, "unit": "g", "stated": True}
COLA = {"label": "Cola", "food_id": "syn-cola", "amount": 200, "unit": "g", "stated": True}
BODY = {"birth_date": "1980-01-01", "sex": "FEMALE", "height_cm": "165", "weight_kg": "60",
        "activity_pal": "1.4", "training_sessions_per_week": 3, "training_note": "caminar",
        "preferences": "fruta", "dislikes": "pescado", "intolerances": "lactosa"}
WITH_GOAL = {**BODY, "goal": "LOSE_FAT"}
MENU = [{"label": "cena", "foods": [{"food_id": "syn-chicken-breast", "grams": 200}]}]
NO_TARGETS = {"items": [], "missing": []}


class Clock:
    now = datetime(2026, 11, 23, 10, 0, tzinfo=timezone.utc)

    def __call__(self):
        return self.now

    def go_to(self, day):
        self.now = datetime.fromisoformat(f"{day}T10:00:00+00:00")


class Env:
    def __init__(self, db):
        self.clock, auth = Clock(), AllowAllAuthorizer()
        self.store = SqliteProfileStore(db)
        self.profiles = ProfileService(self.store, authorizer=auth, clock=self.clock)
        self.diary = DiaryService(SqliteDiaryStore(db), SyntheticFoodProvider(), self.profiles,
                                  authorizer=auth, clock=self.clock)
        self.menus = NutritionService(SyntheticFoodProvider(), None, authorizer=auth,
                                      targets_today=targets_today_from(self.profiles))

    def onboard(self, wire):
        draft = self.profiles.propose_profile(S, P, wire)
        return self.profiles.confirm_profile(S, P, draft["draft_id"])["profile"]

    def mode(self, mode, due=None):
        return self.diary.set_mode(S, P, mode, due)

    def eat(self, day, *items, close=False):
        draft = self.diary.propose_intake(S, P, list(items), f"{day}T08:00")
        self.diary.confirm_intake(S, P, draft["draft_id"])
        if close:
            self.diary.close_day(S, P, day)

    def day(self, day):
        return self.diary.get_day_summary(S, P, day)

    def period(self, start, end):
        return self.diary.get_period_summary(S, P, start, end)

    def view(self):
        return self.profiles.get_profile_view(S, P)


@pytest.fixture
def env(tmp_path):
    return Env(str(tmp_path / "n.sqlite"))


def assert_no_goal(day):
    """A day as get_day_summary or a period gives it."""
    assert day["mode"] == "DOCTOR" and day["trimester"] is None
    assert set(day["nutrients"]) == set(DAY_NUTRIENTS)
    assert all(n["target"] is None and n["percent"] is None for n in day["nutrients"].values())
    if "limit" in day:
        assert day["limit"] is None
    if "free_sugars" in day:
        assert day["free_sugars"]["limit_g"] is None and day["free_sugars"]["percent"] is None


# ---- the profile -----------------------------------------------------------
@pytest.mark.parametrize("wire", [None, {"weight_kg": "60"}, BODY, WITH_GOAL],
                         ids=["no profile", "some", "all", "all with a goal"])
def test_profile_view_has_no_target_and_misses_nothing(env, wire):
    if wire:
        env.onboard(wire)
    env.mode("DOCTOR")
    view = env.view()
    assert view["mode"] == view["context"] == "DOCTOR"
    assert {k: view["targets"][k] for k in NO_TARGETS} == NO_TARGETS and view["targets_flat"] == {}
    assert view["target_source"] == "PROFESSIONAL_PROVIDED"
    stored = env.store.latest(P)["doc"]["targets_at_confirmation"]
    assert {k: stored[k] for k in NO_TARGETS} == NO_TARGETS


def test_the_other_modes_keep_their_target_source(env):
    env.mode("PREGNANCY")
    assert env.view()["target_source"] == "REFERENCE_TARGET"
    env.mode("GENERAL")
    assert env.view()["target_source"] == "REFERENCE_TARGET"


def test_the_change_clears_the_goal_and_keeps_the_rest(env):
    before = env.onboard(WITH_GOAL)
    assert env.mode("DOCTOR") == {"mode": "DOCTOR", "due_date": None, "trimester": None, "version": 2}
    after = env.view()
    assert after["inputs"] == {**before["inputs"], "goal": None} and after["food"] == before["food"]
    assert after["onboarded"] is True
    assert after["history"][-1]["changed"] == ["mode", "due_date", "goal"]


def test_the_change_clears_what_belongs_to_a_pregnancy(env):
    env.mode("PREGNANCY", "2027-05-15")
    env.onboard({"birth_date": "1992-06-01", "height_cm": "165", "pre_pregnancy_weight_kg": "58"})
    env.mode("DOCTOR")
    view = env.view()
    assert view["due_date"] is None and view["trimester"] is None
    assert view["inputs"]["pre_pregnancy_weight_kg"] is None and view["inputs"]["height_cm"] == "165"
    assert view["history"][-1]["changed"] == ["mode", "due_date", "pre_pregnancy_weight_kg"]


@pytest.mark.parametrize("wire", [{"goal": "MAINTAIN"}, {"pre_pregnancy_weight_kg": "58"}])
def test_a_goal_or_a_pregnancy_weight_is_refused(env, wire):
    env.mode("DOCTOR")
    with pytest.raises(ProfileInvalid) as e:
        env.profiles.propose_profile(S, P, wire)
    assert (e.value.field, e.value.reason) == (next(iter(wire)), "NOT_ALLOWED_IN_MODE")
    assert len(env.store.list_versions(P)) == 1


def test_a_due_date_is_refused_and_nothing_changes(env):
    env.mode("GENERAL")
    with pytest.raises(ProfileInvalid) as e:
        env.mode("DOCTOR", "2027-05-15")
    assert (e.value.field, e.value.reason) == ("due_date", "NOT_ALLOWED_IN_MODE")
    assert env.view()["mode"] == "GENERAL" and len(env.store.list_versions(P)) == 1


def test_a_goal_drafted_before_the_change_cannot_be_confirmed_after_it(env):
    env.onboard(BODY)
    draft = env.profiles.propose_profile(S, P, {"goal": "LOSE_FAT"})
    env.mode("DOCTOR")
    with pytest.raises(ProfileInvalid) as e:
        env.profiles.confirm_profile(S, P, draft["draft_id"])
    assert (e.value.field, e.value.reason) == ("goal", "NOT_ALLOWED_IN_MODE")
    assert env.view()["version"] == 2


def test_other_profile_changes_are_saved_without_targets(env):
    env.onboard(BODY)
    env.mode("DOCTOR")
    draft = env.profiles.propose_profile(S, P, {"weight_kg": "61", "dislikes": "ajo"})
    for key in ("targets_before", "targets_after"):
        assert {k: draft[key][k] for k in NO_TARGETS} == NO_TARGETS, key
    assert draft["profile"]["targets_flat"] == {}
    saved = env.profiles.confirm_profile(S, P, draft["draft_id"])["profile"]
    assert saved["mode"] == "DOCTOR" and saved["targets_flat"] == {}
    assert saved["inputs"]["weight_kg"] == "61" and saved["food"]["dislikes"] == "ajo"


# ---- the day, the period and the menu ---------------------------------------
@pytest.mark.parametrize("wire", [None, WITH_GOAL], ids=["no profile", "all with a goal"])
def test_the_day_counts_what_was_eaten_and_compares_it_with_nothing(env, wire):
    if wire:
        env.onboard(wire)
    env.mode("DOCTOR")
    env.eat("2026-11-23", CHICKEN, COLA)
    day = env.day("2026-11-23")
    assert_no_goal(day)
    assert day["nutrients"]["protein_g"]["known"] == "62.0"
    assert (day["free_sugars_known_g"], day["items_uncounted"]) == ("21.2", 1)
    assert_no_goal(env.diary.close_day(S, P))


def _every_answer_with_a_day(env, day):
    """The day as each operation that returns one gives it."""
    draft = env.diary.propose_intake(S, P, [CHICKEN], f"{day}T08:00")
    saved = env.diary.confirm_intake(S, P, draft["draft_id"])
    entry = saved["entry"]["id"]
    return {"propose": draft["day"], "confirm": saved["day"], "get": env.day(day),
            "correct": env.diary.correct_intake(S, P, entry, [CHICKEN, COLA])["day"],
            "close": env.diary.close_day(S, P, day),
            "void": env.diary.void_intake(S, P, entry)["day"]}


def test_every_answer_with_a_day_in_doctor_has_no_goal_and_says_the_mode_of_today(env):
    env.onboard(WITH_GOAL)
    env.clock.go_to("2026-11-24")
    env.mode("DOCTOR")
    env.clock.go_to("2026-11-25")
    for day in ("2026-11-24", "2026-11-25"):
        for name, answer in _every_answer_with_a_day(env, day).items():
            assert_no_goal(answer)
            assert answer["mode_now"] == "DOCTOR", (day, name)
    draft = env.diary.propose_intake(S, P, [COLA])
    assert env.diary.confirm_intake(S, P, draft["draft_id"])["entry"]["mode"] == "DOCTOR"


def test_every_answer_with_an_earlier_day_says_the_mode_of_today_and_keeps_its_goals(env):
    env.onboard(WITH_GOAL)
    env.clock.go_to("2026-11-25")
    env.mode("DOCTOR")
    for name, day in _every_answer_with_a_day(env, "2026-11-23").items():
        protein = day["nutrients"]["protein_g"]
        assert (day["mode"], day["mode_now"]) == ("GENERAL", "DOCTOR"), name
        assert protein["target"]["value"] == "96.0" and day["limit"]["value_g"] == "50", name
        assert protein["percent"] == (None if name in ("propose", "void") else "65"), name


def test_no_answer_names_the_mode_of_today_for_anybody_else(env):
    env.onboard(BODY)
    for name, day in _every_answer_with_a_day(env, "2026-11-23").items():
        assert "mode_now" not in day, name
    env.mode("DOCTOR")
    env.clock.go_to("2026-11-24")
    env.mode("GENERAL")
    for day in ("2026-11-23", "2026-11-24"):  # also on a past day in DOCTOR
        for name, answer in _every_answer_with_a_day(env, day).items():
            assert "mode_now" not in answer, (day, name)
    assert_no_goal(env.day("2026-11-23"))
    env.mode("PREGNANCY")
    assert "mode_now" not in env.day("2026-11-24")


def test_a_person_without_a_profile_has_no_goal_before_or_after_the_first_mode(env):
    env.eat("2026-11-22", COLA, close=True)
    env.mode("DOCTOR")
    env.clock.go_to("2026-11-25")
    period = env.period("2026-11-20", "2026-11-25")
    for day in period["days"]:
        assert_no_goal(day)
    assert period["days"][2]["free_sugars"]["known"] == "21.2"
    assert_no_goal(env.day("2026-11-20"))


def test_averages_are_amounts_only(env):
    env.onboard(WITH_GOAL)
    env.clock.go_to("2026-11-24")
    env.mode("DOCTOR")
    env.eat("2026-11-24", CHICKEN, close=True)
    averages = env.period("2026-11-24", "2026-11-24")["averages"]
    assert averages["protein_g"]["average_known"] == "62.0" and averages["protein_g"]["days_used"] == 1
    assert {a["average_percent"] for a in averages.values()} == {None}


def _without_percents(averages):
    return {n: {**a, "average_percent": None} for n, a in averages.items()}


def test_a_period_that_contains_the_change_has_no_average_percent(env):
    env.onboard(WITH_GOAL)
    env.eat("2026-11-23", CHICKEN, close=True)
    env.clock.go_to("2026-11-24")
    before = env.period("2026-11-23", "2026-11-24")
    assert before["averages"]["protein_g"]["average_percent"] == "65" and "mode_now" not in before
    env.mode("DOCTOR")
    period = env.period("2026-11-23", "2026-11-24")
    assert period["mode_now"] == "DOCTOR"
    assert period["averages"] == _without_percents(before["averages"])
    assert period["days"][0] == before["days"][0]  # that day keeps its goals
    assert_no_goal(period["days"][1])


@pytest.mark.parametrize("onboarded", [True, False])
def test_a_period_before_the_change_says_the_mode_of_today_and_keeps_its_days(env, onboarded):
    if onboarded:
        env.onboard(WITH_GOAL)
    else:
        env.mode("GENERAL")
    env.eat("2026-11-23", CHICKEN, close=True)
    env.clock.go_to("2026-11-24")
    env.eat("2026-11-24", COLA)
    before = env.period("2026-11-20", "2026-11-24")
    env.clock.go_to("2026-11-26")
    env.mode("DOCTOR")
    assert env.period("2026-11-20", "2026-11-24") == {
        **before, "averages": _without_percents(before["averages"]), "mode_now": "DOCTOR"}
    assert before["has_profile"] is onboarded
    assert {d["mode"] for d in before["days"]} == {"GENERAL"}


def test_after_going_back_the_average_compares_the_days_that_have_a_goal(env):
    env.onboard(BODY)
    env.eat("2026-11-23", CHICKEN, close=True)
    env.clock.go_to("2026-11-24")
    env.mode("DOCTOR")
    env.eat("2026-11-24", {**CHICKEN, "amount": 100}, close=True)
    env.clock.go_to("2026-11-25")
    env.mode("GENERAL")
    period = env.period("2026-11-23", "2026-11-25")
    protein = period["averages"]["protein_g"]
    assert (protein["average_known"], protein["average_percent"], protein["days_used"]) == ("46.5", "65", 2)
    assert "mode_now" not in period
    assert_no_goal(period["days"][1])


def test_the_mode_of_today_follows_the_local_date(env):
    env.mode("GENERAL")
    env.clock.now = datetime(2026, 11, 25, 23, 30, tzinfo=timezone.utc)  # already the 26th in Berlin
    env.mode("DOCTOR")
    assert env.period("2026-11-23", "2026-11-25")["mode_now"] == "DOCTOR"


def test_a_menu_is_not_compared_and_says_why(env):
    general = env.menus.plan_menu(S, P, MENU)  # a person without a profile
    env.onboard(WITH_GOAL)
    assert env.menus.plan_menu(S, P, MENU)["disclaimer"] == general["disclaimer"]
    env.mode("DOCTOR")
    menu = env.menus.plan_menu(S, P, MENU)
    assert menu["day_total"] == general["day_total"] and Decimal(menu["day_total"]["protein_g"]) == 62
    assert menu["gap_vs_reference"] == {} and menu["unknown_in_menu"] == []
    assert menu["disclaimer"] == "Las metas las pone tu médico. Este menú no se compara con ninguna meta."


# ---- history ----------------------------------------------------------------
def test_days_before_the_change_keep_their_mode_and_goals(env):
    env.onboard(WITH_GOAL)
    env.eat("2026-11-23", CHICKEN, COLA, close=True)
    env.clock.go_to("2026-11-24")
    env.eat("2026-11-24", CHICKEN)
    days = ("2026-11-20", "2026-11-23", "2026-11-24")
    before = [env.day(d) for d in days]
    env.clock.go_to("2026-11-26")
    env.mode("DOCTOR")
    assert [env.day(d) for d in days] == [{**day, "mode_now": "DOCTOR"} for day in before]
    assert env.day("2026-11-25")["mode"] == "GENERAL"
    assert_no_goal(env.day("2026-11-26"))
    env.clock.go_to("2026-12-01")
    assert_no_goal(env.day("2026-12-01"))


def test_a_change_on_the_onboarding_day_leaves_the_earlier_days_alone(env):
    env.eat("2026-11-22", CHICKEN, COLA, close=True)
    env.onboard(WITH_GOAL)
    before = env.day("2026-11-22")
    assert before["nutrients"]["protein_g"]["target"] and before["limit"]
    env.mode("DOCTOR")
    assert env.day("2026-11-22") == {**before, "mode_now": "DOCTOR"}
    assert_no_goal(env.day("2026-11-23"))


def test_a_doctor_undone_on_the_first_day_leaves_the_earlier_days_alone(env):
    """A wrong tap: the person never had a mode, and does not have this one."""
    days = ("2026-11-20", "2026-11-21", "2026-11-22")
    for d in days[1:]:
        env.clock.go_to(d)
        env.eat(d, CHICKEN, COLA, close=True)
    env.clock.go_to("2026-11-23")
    before = [env.day(d) for d in days]
    assert before[1]["mode"] == "GENERAL" and before[1]["limit"]["value_g"] == "50"
    env.mode("DOCTOR")
    env.mode("GENERAL")
    assert [env.day(d) for d in days] == before
    env.onboard(WITH_GOAL)  # reaches back, as any onboarding does
    assert env.day("2026-11-21")["nutrients"]["protein_g"]["target"]["value"] == "96.0"


def test_back_to_general_starts_goals_again_from_that_day_only(env):
    env.onboard(BODY)
    env.clock.go_to("2026-11-25")
    env.mode("DOCTOR")
    env.eat("2026-11-25", CHICKEN, COLA, close=True)
    env.clock.go_to("2026-11-28")
    env.mode("GENERAL")
    env.clock.go_to("2026-11-30")
    env.onboard({"weight_kg": "62"})
    for d in ("2026-11-25", "2026-11-27"):
        assert_no_goal(env.day(d))
    protein = lambda d: env.day(d)["nutrients"]["protein_g"]["target"]["value"]  # noqa: E731
    assert [protein(d) for d in ("2026-11-24", "2026-11-28", "2026-11-30")] == ["96.0", "96.0", "99.2"]
    assert env.day("2026-11-28")["limit"]["value_g"] == "50"


def test_onboarding_after_the_doctor_puts_no_goal_on_the_doctors_days(env):
    env.mode("DOCTOR")
    env.clock.go_to("2026-11-25")
    env.mode("GENERAL")
    env.clock.go_to("2026-11-27")
    env.onboard(WITH_GOAL)
    for d in ("2026-11-20", "2026-11-23", "2026-11-24"):
        assert_no_goal(env.day(d))
    assert env.day("2026-11-25")["nutrients"]["protein_g"]["target"] is not None


# ---- what the Hub and the agent see ------------------------------------------
def test_rest_sets_the_mode_and_serves_it(api):  # noqa: F811
    _, _, client = api
    url = f"/profile/{PERSON}/mode"
    r = client.put(url, json={"mode": "DOCTOR", "due_date": "2027-05-15"}, headers=H)
    assert (r.status_code, r.json()["detail"]) == (
        400, {"error": "INVALID_FIELD", "field": "due_date", "reason": "NOT_ALLOWED_IN_MODE"})
    r = client.put(url, json={"mode": "DOCTOR"}, headers=H)
    assert (r.status_code, r.json()) == (
        200, {"mode": "DOCTOR", "due_date": None, "trimester": None, "version": 1})
    body = client.get(f"/profile/{PERSON}", headers=H).json()
    assert body["mode"] == "DOCTOR" and body["targets"] == {}
    assert body["target_set"]["items"] == [] and body["target_set"]["missing"] == []
    assert_no_goal(client.get(f"/diary/{PERSON}/days/today", headers=H).json())


def test_mcp_answers_carry_no_goal(api):  # noqa: F811
    _, server, _ = api
    server._svc.authorizer = AllowAllAuthorizer()
    with _Session():
        assert _tool(server, "set_nutrition_mode")(PERSON, "DOCTOR")["mode"] == "DOCTOR"
        for name in ("get_nutrition_profile", "get_pregnancy_profile"):
            view = _tool(server, name)(PERSON)
            assert view["targets"]["items"] == [] and view["targets"]["missing"] == [], name
        draft = _tool(server, "propose_intake")(PERSON, [API_COLA])
        assert_no_goal(_tool(server, "confirm_intake")(PERSON, draft["draft_id"])["day"])
        assert_no_goal(_tool(server, "get_day_summary")(PERSON))
        closed = _tool(server, "close_day")(PERSON)
        assert_no_goal(closed)
        assert closed["mode_now"] == "DOCTOR"
        period = _tool(server, "get_period_summary")(PERSON)
        for day in period["days"]:
            assert_no_goal(day)
        assert {a["average_percent"] for a in period["averages"].values()} == {None}
        assert period["mode_now"] == "DOCTOR"
        assert _tool(server, "plan_menu")(PERSON, MENU)["gap_vs_reference"] == {}
        assert _tool(server, "propose_profile")(PERSON, {"goal": "MAINTAIN"}) == {
            "error": "INVALID_FIELD", "field": "goal", "reason": "NOT_ALLOWED_IN_MODE"}


def _descriptions(server):
    return {t.name: " ".join((t.description or "").split()) for t in asyncio.run(server.mcp.list_tools())}


RETURN_THE_DAY = ("propose_intake", "confirm_intake", "correct_intake", "void_intake", "close_day")


def test_every_tool_that_speaks_of_modes_or_goals_says_whose_goals_they_are(api):  # noqa: F811
    tools = _descriptions(api[1])
    speaks = {name for name, text in tools.items()
              if re.search(r"\b(modes?|goals?|targets?|limits?)\b", text, re.IGNORECASE)}
    assert speaks >= {"get_nutrition_profile", "get_pregnancy_profile", "set_nutrition_mode",
                      "propose_profile", "confirm_profile", "get_day_summary", "get_period_summary",
                      "plan_menu", *RETURN_THE_DAY}
    for name in speaks:
        assert ("In mode DOCTOR the goals are the doctor's: no goal, target or limit is calculated, "
                "and you must not offer or estimate one.") in tools[name], name


def test_set_mode_names_the_three_modes_and_the_agent_never_offers_onboarding_for_goals(api):  # noqa: F811
    tools = _descriptions(api[1])
    for mode in ("GENERAL", "PREGNANCY", "DOCTOR"):
        assert mode in tools["set_nutrition_mode"], mode
    for name in ("get_nutrition_profile", "get_pregnancy_profile", "get_period_summary"):
        assert "Do not offer onboarding in mode DOCTOR" in tools[name], name
    assert "a first version in DOCTOR also covers the earlier days" in tools["set_nutrition_mode"]


def test_the_tools_that_return_a_day_say_only_grams_without_a_limit(api):  # noqa: F811
    tools = _descriptions(api[1])
    for name in RETURN_THE_DAY:
        assert ("With a null limit say only the grams, and quote no general reference in its "
                "place.") in tools[name], name


def test_the_tools_that_return_a_day_tell_what_the_mode_of_today_means(api):  # noqa: F811
    tools = _descriptions(api[1])
    for name in (*RETURN_THE_DAY, "get_day_summary"):
        assert ("With mode_now DOCTOR, the goals of an earlier day are not the person's goals now; "
                "do not compare with them.") in tools[name], name


def test_the_period_tells_the_agent_what_the_mode_of_today_means(api):  # noqa: F811
    text = _descriptions(api[1])["get_period_summary"]
    assert "mode_now is there only for a person in mode DOCTOR today" in text
    assert "whatever has_profile says" in text
    assert "not the person's goals now" in text
