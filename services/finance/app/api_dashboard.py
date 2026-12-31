"""REST route of the Hub page's one read. Not an MCP tool."""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse

from .dashboard.service import DashboardService

logger = logging.getLogger("finance.api")

_NO_STORE = {"Cache-Control": "no-store"}  # the household's figures, and also a refusal


def create_dashboard_router(service: DashboardService) -> APIRouter:
    from .api import _authorized, human_session  # late: api includes this router

    router = APIRouter()

    @router.get("/dashboard")
    def dashboard(delegation: str | None = Depends(human_session)):
        try:
            result = _authorized(lambda: service.dashboard(delegation))
            return JSONResponse(result, headers=_NO_STORE)  # serialises here
        except HTTPException as refusal:
            raise HTTPException(refusal.status_code, refusal.detail, _NO_STORE) from None
        except Exception as error:  # never str(error)
            logger.error("dashboard route failed: %s", type(error).__name__)
            return JSONResponse({"ok": False, "error": "internal_error"}, 500, _NO_STORE)

    return router
