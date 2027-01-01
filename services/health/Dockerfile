FROM python:3.11-slim
# Dependencies come only from requirements.lock: exact versions with SHA-256 hashes, so a
# rebuild of the same commit installs the same code. The package itself is installed with
# --no-deps and --no-build-isolation (the base image's setuptools builds it), so pip
# downloads nothing that is not in the lock. `pip check` fails the build if the lock and
# pyproject.toml disagree.
#
# Refresh the lock deliberately, from services/health (Linux x86_64 target, like the node):
#   uv pip compile pyproject.toml --python-version 3.11 --python-platform x86_64-manylinux_2_40 \
#     --generate-hashes --no-annotate --upgrade \
#     --custom-compile-command "see the header of services/health/Dockerfile" -o requirements.lock
# Drop --upgrade to keep current pins and only add what pyproject.toml now needs. Then run
# the Health tests in a venv installed from the lock and rebuild the image.
# FASTMCP_CHECK_FOR_UPDATES: without it the MCP server asks PyPI for a newer version when it starts.
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1 FASTMCP_CHECK_FOR_UPDATES=off
WORKDIR /srv/services/health
COPY services/health/requirements.lock ./requirements.lock
RUN pip install --require-hashes --no-deps -r requirements.lock
COPY services/health/pyproject.toml ./pyproject.toml
COPY services/health/app ./app
RUN pip install --no-deps --no-build-isolation .
RUN pip check
# One image, two commands: the API (default) and the MCP server (python -m app.mcp.server).
# REST paths carry person ids, so uvicorn's access log stays off.
EXPOSE 9938 9939
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "9938", "--no-access-log"]
