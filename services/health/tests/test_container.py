"""What the image sets for the two processes that run from it."""
from pathlib import Path

from fastmcp.settings import Settings

DOCKERFILE = Path(__file__).resolve().parents[1] / "Dockerfile"


def test_the_image_never_looks_for_a_newer_fastmcp(monkeypatch):
    # FastMCP asks PyPI for its latest version whenever a server starts, unless told not to.
    for line in DOCKERFILE.read_text(encoding="utf-8").splitlines():
        if line.startswith("ENV "):
            for pair in line.split()[1:]:
                monkeypatch.setenv(*pair.split("=", 1))
    assert Settings().check_for_updates == "off"
