"""Which profile version is in force on a given day (pure, no I/O)."""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from itertools import groupby

ORIGINS = ("PROFILE", "MODE", "MIGRATED")


@dataclass(frozen=True)
class VersionRef:
    version: int
    valid_from: date
    origin: str
    mode: str  # no default: a caller that forgets it would give general goals to a DOCTOR person


def _stretch(ordered: list[VersionRef], day: date) -> list[VersionRef]:
    """The versions that may count on `day`: a change to or from DOCTOR divides the history.

    No version reaches over such a change, so a day keeps the goals it had, or had not.
    """
    stretches = [list(group) for _, group in groupby(ordered, key=lambda v: v.mode == "DOCTOR")]
    started = [s for s in stretches if s[0].valid_from <= day]
    return (started or stretches[:1])[-1]


def version_in_force(versions: Sequence[VersionRef], day: date) -> int | None:
    if not versions:
        return None
    ordered = sorted(versions, key=lambda v: (v.valid_from, v.version))
    onboarded_on = next((v.valid_from for v in ordered if v.origin == "PROFILE"), None)
    # A DOCTOR undone on the day it was chosen was never in force, on that day or any other.
    last_mode = {v.valid_from: v.mode for v in ordered}
    ordered = [v for v in ordered if v.mode != "DOCTOR" or last_mode[v.valid_from] == "DOCTOR"]
    stretch = _stretch(ordered, day)
    onboarding = [v for v in stretch if v.valid_from == onboarded_on]
    if onboarding and day < onboarded_on:
        # The onboarding day's last version reaches back, whatever its origin (spec 6.4).
        return onboarding[-1].version
    eligible = [v for v in stretch if v.valid_from <= day]
    if eligible:
        return eligible[-1].version
    # A person who starts in DOCTOR never chose the general goals: no earlier day gets them.
    return stretch[0].version if stretch[0].mode == "DOCTOR" else None
