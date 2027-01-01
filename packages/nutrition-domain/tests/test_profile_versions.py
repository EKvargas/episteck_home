from datetime import date

import pytest

from nutrition_domain.profile_versions import VersionRef, version_in_force


def V(n, d, origin, mode="GENERAL"):
    return VersionRef(n, date.fromisoformat(d), origin, mode)


def test_first_profile_version_reaches_back_over_mode_only_versions():
    vs = [V(1, "2026-11-25", "MODE"), V(2, "2026-12-10", "PROFILE")]
    assert version_in_force(vs, date(2026, 11, 20)) == 2
    assert version_in_force(vs, date(2026, 12, 1)) == 2
    assert version_in_force(vs, date(2026, 12, 11)) == 2


def test_same_day_correction_reaches_back():
    vs = [V(1, "2026-11-23", "PROFILE"), V(2, "2026-11-23", "PROFILE")]
    assert version_in_force(vs, date(2026, 11, 21)) == 2


def test_same_day_mode_switch_reaches_back():
    vs = [V(1, "2026-11-23", "PROFILE"), V(2, "2026-11-23", "MODE")]
    assert version_in_force(vs, date(2026, 11, 22)) == 2
    assert version_in_force(vs, date(2026, 11, 23)) == 2


def test_next_day_correction_starts_that_day():
    vs = [V(1, "2026-11-23", "PROFILE"), V(2, "2026-11-24", "PROFILE")]
    assert version_in_force(vs, date(2026, 11, 21)) == 1
    assert version_in_force(vs, date(2026, 11, 23)) == 1
    assert version_in_force(vs, date(2026, 11, 24)) == 2


def test_mode_switch_after_onboarding_applies_from_its_day():
    vs = [V(1, "2026-11-23", "PROFILE"), V(2, "2027-06-01", "MODE")]
    assert version_in_force(vs, date(2027, 5, 31)) == 1 and version_in_force(vs, date(2027, 6, 1)) == 2


def test_migrated_never_reaches_back():
    vs = [V(1, "2026-11-30", "MIGRATED")]
    assert version_in_force(vs, date(2026, 11, 29)) is None and version_in_force(vs, date(2026, 11, 30)) == 1


def test_order_of_input_does_not_matter():
    vs = [V(2, "2026-11-23", "PROFILE"), V(1, "2026-11-23", "PROFILE")]
    assert version_in_force(vs, date(2026, 11, 1)) == 2
    assert version_in_force(vs, date(2026, 11, 23)) == 2


def test_no_versions():
    assert version_in_force([], date(2026, 11, 23)) is None


def _in_force(versions, *days):
    return [version_in_force(versions, date.fromisoformat(d)) for d in days]


def test_doctor_on_the_onboarding_day_does_not_reach_back():
    vs = [V(1, "2026-11-23", "PROFILE"), V(2, "2026-11-23", "MODE", "DOCTOR")]
    assert _in_force(vs, "2026-11-20", "2026-11-22", "2026-11-23", "2026-12-01") == [1, 1, 2, 2]


def test_onboarding_with_a_doctor_does_not_reach_over_the_days_before_the_change():
    vs = [V(1, "2026-11-20", "MODE"), V(2, "2026-11-23", "MODE", "DOCTOR"), V(3, "2026-11-25", "PROFILE", "DOCTOR")]
    assert _in_force(vs, "2026-11-19", "2026-11-22", "2026-11-23", "2026-11-25") == [None, 1, 3, 3]


def test_onboarding_after_the_doctor_reaches_back_to_the_change_only():
    vs = [V(1, "2026-11-20", "MODE", "DOCTOR"), V(2, "2026-11-23", "MODE"), V(3, "2026-11-26", "PROFILE")]
    assert _in_force(vs, "2026-11-22", "2026-11-23", "2026-11-25", "2026-11-26") == [1, 3, 3, 3]


def test_a_later_profile_change_does_not_reach_back_after_the_doctor():
    vs = [V(1, "2026-11-20", "PROFILE"), V(2, "2026-11-22", "MODE", "DOCTOR"), V(3, "2026-11-24", "MODE"),
          V(4, "2026-11-28", "PROFILE")]
    assert _in_force(vs, "2026-11-01", "2026-11-21", "2026-11-23", "2026-11-26", "2026-11-28") == [
        1, 1, 2, 3, 4]


def test_a_person_who_starts_with_a_doctor_has_that_mode_on_every_earlier_day():
    assert _in_force([V(1, "2026-11-23", "MODE", "DOCTOR")], "2026-11-01", "2026-11-23") == [1, 1]
    onboarded = [V(1, "2026-11-23", "MODE", "DOCTOR"), V(2, "2026-11-25", "PROFILE", "DOCTOR")]
    assert _in_force(onboarded, "2026-11-01", "2026-11-24", "2026-11-25") == [2, 2, 2]


def test_a_version_says_its_mode():
    with pytest.raises(TypeError):
        VersionRef(1, date(2026, 11, 23), "MODE")


def test_a_doctor_undone_on_the_same_day_was_never_in_force():
    first = [V(1, "2026-11-23", "MODE", "DOCTOR"), V(2, "2026-11-23", "MODE")]
    assert _in_force(first, "2026-11-01", "2026-11-22", "2026-11-23") == [None, None, 2]
    onboarded = first + [V(3, "2026-11-23", "PROFILE")]
    assert _in_force(onboarded, "2026-11-01", "2026-11-23") == [3, 3]
    chosen_again = first + [V(3, "2026-11-23", "MODE", "DOCTOR")]
    assert _in_force(chosen_again, "2026-11-01", "2026-11-23") == [1, 3]


def test_a_correction_after_an_undone_doctor_still_reaches_back():
    vs = [V(1, "2026-11-23", "PROFILE"), V(2, "2026-11-23", "MODE", "DOCTOR"),
          V(3, "2026-11-23", "MODE"), V(4, "2026-11-23", "PROFILE")]
    assert _in_force(vs, "2026-11-22", "2026-11-23") == [4, 4]


def test_an_undone_doctor_that_held_the_onboarding_moves_no_later_change_back():
    vs = [V(1, "2026-11-23", "MODE", "DOCTOR"), V(2, "2026-11-23", "PROFILE", "DOCTOR"),
          V(3, "2026-11-23", "MODE"), V(4, "2026-11-30", "PROFILE")]
    assert _in_force(vs, "2026-11-22", "2026-11-23", "2026-11-29", "2026-11-30") == [3, 3, 3, 4]
