"""REST boundary for the app's forms. No actor, token or source parameter exists here.

Person ids are part of the paths, so the server runs with its access log off.
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StrictInt
from starlette.exceptions import HTTPException

from .service import HealthService, invalid, refusal

logger = logging.getLogger("health.api")

SOURCE = "APP_FORM"
_REASONS = {
    "extra_forbidden": "UNKNOWN_FIELD", "missing": "REQUIRED", "literal_error": "INVALID_CHOICE",
}

# What the app writes; every other kind comes through MCP. A second net behind the Hub's own
# list, not a permission: Home still decides who may write these.
AppKind = Literal["DAY", "QUESTION", "SETTINGS"]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Proposal(_Body):
    kind: AppKind
    key: str | None = None
    base_version: StrictInt
    payload: dict


class Confirmation(_Body):
    kind: AppKind


def human_session(x_episteck_delegation: str | None = Header(default=None)) -> str | None:
    """Trusted human session from transport, never a query or body parameter."""
    value = (x_episteck_delegation or "").strip()
    return value or None


def _refused(status: int, code: str, details: dict) -> JSONResponse:
    return JSONResponse({"detail": code, **details}, status_code=status)


def _run(operation: Callable[[], Any]):
    try:
        return operation()
    except Exception as error:  # every failure is a static refusal, never a traceback
        return _refused(*refusal(error, logger))


def create_app(service: HealthService) -> FastAPI:
    app = FastAPI(title="Episteck Health", version="0.1.0")

    @app.exception_handler(RequestValidationError)
    def rejected_request(request: Request, error: RequestValidationError):
        """Say which field, never what was in it."""
        first = error.errors()[0]
        path = [] if first["type"] == "json_invalid" else first["loc"][1:]
        field = ".".join(str(part) for part in path) or "body"
        return _refused(
            422, "INVALID_FIELD", invalid(field, _REASONS.get(first["type"], "INVALID"))
        )

    @app.exception_handler(HTTPException)
    async def unparsable_body(request: Request, error: HTTPException):
        """FastAPI answers 400 to a body it cannot decode or that nests too deep."""
        if error.status_code == 400:
            return _refused(422, "INVALID_FIELD", invalid("body", "INVALID"))
        return await http_exception_handler(request, error)

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/people/{person_id}/summary")
    def summary(person_id: str, delegation: str | None = Depends(human_session)):
        return _run(lambda: service.get_summary(delegation, person_id))

    @app.get("/people/{person_id}/days")
    def days(person_id: str, start: str | None = None, end: str | None = None,
             delegation: str | None = Depends(human_session)):
        return _run(lambda: {"days": service.get_days(delegation, person_id, start, end)})

    @app.get("/people/{person_id}/days/{day}")
    def day_view(person_id: str, day: str, delegation: str | None = Depends(human_session)):
        return _run(lambda: service.get_day(delegation, person_id, None if day == "today" else day))

    @app.get("/people/{person_id}/records/{kind}")
    def records(person_id: str, kind: str, start: str | None = None, end: str | None = None,
                delegation: str | None = Depends(human_session)):
        return _run(lambda: {
            "records": service.list_records(delegation, person_id, kind, start, end)
        })

    @app.post("/people/{person_id}/drafts")
    def propose(person_id: str, body: Proposal,
                delegation: str | None = Depends(human_session)):
        return _run(lambda: service.propose(
            delegation, person_id, body.kind, body.key, body.base_version, body.payload, SOURCE
        ))

    @app.post("/people/{person_id}/drafts/{draft_id}/confirm")
    def confirm(person_id: str, draft_id: str, body: Confirmation,
                delegation: str | None = Depends(human_session)):
        return _run(lambda: service.confirm(delegation, person_id, body.kind, draft_id))

    return app
