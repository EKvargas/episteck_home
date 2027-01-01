"""The names of the blood tests a record can hold."""
from __future__ import annotations

LAB_TESTS = (
    "POTASSIUM", "CREATININE", "PHOSPHORUS", "UREA", "HEMOGLOBIN", "SODIUM", "CALCIUM",
    "OTHER",
)
# A call limit or a chart is for one named test.
CALL_TESTS = tuple(test for test in LAB_TESTS if test != "OTHER")
