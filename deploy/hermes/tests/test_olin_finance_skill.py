"""Static checks on the Hermes home-agent artifacts for Olin Finance (B9, I2). Nothing here
touches a node.

Run from the repo root:
    uv run --no-project --python 3.13 --with pytest --with pyyaml python -m pytest deploy/hermes/tests -q
"""
from __future__ import annotations

import importlib.util
import re
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
HERMES = ROOT / "deploy" / "hermes"
SKILL = HERMES / "home-agent" / "skills" / "olin-finance" / "SKILL.md"
MCP_SNIPPET = HERMES / "home-agent" / "config-finance.yaml"
INSTALL = HERMES / "install-olin-finance.sh"
SCANNER = HERMES / "memory_hygiene.py"
RUNBOOK = ROOT / "docs" / "runbooks" / "finance-i1-nuremberg-bringup.md"
RUNBOOK_I2 = ROOT / "docs" / "runbooks" / "finance-i2-exchanges.md"
FINANCE = ROOT / "services" / "finance" / "app"
MCP_SERVER = FINANCE / "mcp" / "server.py"
RECEIVABLES_TOOLS = FINANCE / "mcp" / "receivables_tools.py"
MOVEMENTS_TOOLS = FINANCE / "mcp" / "movements_tools.py"
RUNBOOK_MOVEMENTS = ROOT / "docs" / "runbooks" / "finance-movements.md"
GATEWAY_CONF = ROOT / "deploy" / "gateway" / "nginx-mcp-gateway.conf"

SKILLS_ROOT = "/etc/episteck/hermes/skills"
MCP_URL = "http://127.0.0.1:9934/gateway/finance/"
# The skill is hidden from the index unless every one of these is connected (spec §8.3).
REQUIRED_TOOLS = ("finance_overview", "finance_receivables", "finance_record_exchange",
                  "finance_record_receipt", "finance_resolve_pending", "finance_pending",
                  "finance_movements", "finance_summary", "finance_keep_in_pot",
                  "finance_pay_from_pot", "finance_set_pot_place", "finance_record_debt",
                  "finance_debt_entry", "finance_mark_trip", "finance_trips")
HOUSEHOLD_TOOLS, TRIP_TOOLS = REQUIRED_TOOLS[-7:-2], REQUIRED_TOOLS[-2:]
RUNBOOK_HOUSEHOLD = ROOT / "docs" / "runbooks" / "finance-household.md"
RUNBOOK_TRIPS = ROOT / "docs" / "runbooks" / "finance-trips.md"
RUNBOOK_HUB = ROOT / "docs" / "runbooks" / "finance-hub.md"
MONEY = re.compile(r"(?:[€$£]\s?\d|\d[\d.,]*\s?(?:€|EUR|USD|VES)\b)")


def _yaml():
    return pytest.importorskip("yaml")


def _split() -> tuple[str, str]:
    text = SKILL.read_text(encoding="utf-8")
    assert text.startswith("---\n")
    end = text.index("\n---\n", 4)
    return text[4:end], text[end + 5:]


def _body() -> str:
    return _split()[1]


def _frontmatter_and_body() -> tuple[dict, str]:
    front, body = _split()
    return _yaml().safe_load(front), body


def _hermes_mcp_name(server: str, tool: str) -> str:
    """Hermes 0.21.2 tools/mcp_tool_schema.mcp_prefixed_tool_name."""
    clean = lambda value: re.sub(r"[^A-Za-z0-9_]", "_", value)  # noqa: E731
    return f"mcp__{clean(server)}__{clean(tool)}"


def _mcp_tools(path: Path) -> list[str]:
    return re.findall(r"@mcp\.tool\s+def (\w+)\(", path.read_text(encoding="utf-8"))


def _all_tools() -> list[str]:
    return (_mcp_tools(MCP_SERVER) + _mcp_tools(RECEIVABLES_TOOLS)
            + _mcp_tools(MOVEMENTS_TOOLS))


def _receivables_source() -> str:
    files = sorted((FINANCE / "receivables").glob("*.py")) + [RECEIVABLES_TOOLS]
    return "".join(path.read_text(encoding="utf-8") for path in files)


def _flat(text: str) -> str:
    """Prose may wrap anywhere: compare phrases with whitespace collapsed."""
    return " ".join(text.split())


def _section(body: str, heading: str) -> str:
    start = body.index(heading)
    end = body.find("\n## ", start + len(heading))
    return body[start:] if end == -1 else body[start:end]


# --- the skill -----------------------------------------------------------------------------

def test_skill_frontmatter_names_the_skill():
    front, _ = _frontmatter_and_body()
    assert front["name"] == "olin-finance"
    # Hermes's skill index truncates past 60 characters, losing the routing signal.
    assert 20 <= len(front["description"]) <= 60
    assert front["license"]
    _, body = _frontmatter_and_body()
    assert body.index("## When to Use") < body.index("## The one source of figures")
    hermes = front["metadata"]["hermes"]
    assert hermes["requires_tools"] == [_hermes_mcp_name("finance", t) for t in REQUIRED_TOOLS]


def test_requires_tools_lists_the_overview_receivables_and_answer_tools():
    # Parsed without yaml so it runs with the plain pytest command too.
    front, _ = _split()
    listed = re.search(r"^\s*requires_tools: \[(.*)\]\s*$", front, re.M)
    assert listed, "requires_tools must be a one-line flow list"
    names = [name.strip() for name in listed.group(1).split(",")]
    assert names == [_hermes_mcp_name("finance", t) for t in REQUIRED_TOOLS]


def test_the_required_tools_exist_in_the_finance_mcp_server():
    server = MCP_SERVER.read_text(encoding="utf-8")
    assert re.search(r"@mcp\.tool\s+def finance_overview\(valuation_currency", server)
    tools = _all_tools()
    assert set(REQUIRED_TOOLS) <= set(tools)
    body = _body()
    for tool in tools:  # a new Finance tool must be taught to the skill before it ships
        assert _hermes_mcp_name("finance", tool) in body, tool


def test_skill_covers_every_refusal_code_the_mcp_server_returns():
    # The refusal table lives with the receivables tools since I2; server.py imports it.
    source = MCP_SERVER.read_text(encoding="utf-8") + RECEIVABLES_TOOLS.read_text(encoding="utf-8")
    codes = re.findall(r'\(\w+, "([a-z_]+)"\)', source)
    assert len(codes) >= 5
    body = _body()
    for code in codes:
        assert f"`{code}`" in body, code


def test_skill_covers_every_receivables_tool_and_error_code():
    tools = _mcp_tools(RECEIVABLES_TOOLS)
    assert len(tools) == 20
    body = _body()
    for tool in tools:
        assert _hermes_mcp_name("finance", tool) in body, tool
    source = _receivables_source()
    codes = ("validation_error", "clarification_needed", "possible_duplicate",
             "idempotency_conflict", "already_linked", "unknown_choice", "unknown_pending",
             "already_resolved", "internal_error", "options_changed", "changed", "stale",
             "not_resolved", "unknown_movement", "no_open_exchange", "unknown_counterparty",
             "superseded")
    statuses = ("confirmation_required", "needs_amount", "needs_counterparty",
                "needs_correction", "asked_again", "already_settled", "dismissed",
                "not_recorded", "cancelled", "linked", "not_exchange", "needs_exchange",
                "not_yet", "recorded", "confirmed", "snoozed", "reversed")
    for value in codes + statuses:
        assert f'"{value}"' in source, f"{value} is not something Finance returns"
        assert f"`{value}`" in body, value


def test_skill_covers_every_pending_kind_option_and_notice():
    model = (FINANCE / "receivables" / "model.py").read_text(encoding="utf-8")
    kinds = re.findall(r'"([A-Z_]+)"',
                       re.search(r"class PendingKind\(str, Enum\):(.*?)\n\n", model, re.S).group(1))
    assert len(kinds) == 6
    source = _receivables_source()
    notices = set(re.findall(r'notice\(conn, ws, f"([a-z_]+):', source))
    notices |= set(re.findall(r'_BOOKED_CHANGED = "([a-z_]+)"', source))
    assert notices == {"funding_closed", "rate_outlier", "receipt_applied",
                       "small_difference_closed", "booked_amount_changed", "fund_low"}
    options = ("ALL", "ADD_TO", "REGISTER", "NOT_EXCHANGE", "NOT_YET", "OTHER", "LATER")
    body = _body()
    for value in kinds + sorted(notices):
        assert f"`{value}`" in body, value
    for value in options:
        assert f'"{value}' in source, value
        assert f"`{value}" in body, value


def test_every_receivables_field_the_skill_relies_on_exists_in_finance():
    source = _receivables_source()
    fields = ("owed_to_you", "held_for_others", "owed_to_partner", "to_fix", "subtotals",
              "held_cash", "where", "opening", "since", "out_since", "in_since", "account",
              "lines", "outstanding", "exchange_ref", "entry_ref", "delivered_on", "items",
              "code", "options", "choice", "label", "requires_answer", "details", "suggested",
              "notice", "echo", "high_value", "duplicate_of", "eur_pending", "expected",
              "candidates", "field", "detail", "question", "resolution", "balance_after",
              "credit", "direction", "rate", "reference_rate", "funding_ref", "receipt_ref",
              "exchange_refs", "booking_date", "sender", "held", "alert", "new_funding_ref",
              "eur_before", "eur_after", "rules_revoked", "undo_ref", "shown", "created_at",
              "held_after", "questions", "forgets_partner_iban", "partner_ibans_forgotten")
    body = _body()
    for field in fields:
        assert f'"{field}"' in source, f"{field} is not a receivables result field"
        assert f"`{field}`" in body, f"the skill does not explain {field}"
    assert "eur_per_usd" in source and "`eur_per_usd`" in body


def test_skill_forbids_confirming_without_the_owner_tap():
    lowered = _flat(_body()).lower()
    for phrase in ("writes nothing until the owner says yes",
                   "[sí] [corregir] [cancelar]",
                   "[es otro] [es el mismo]",
                   "only with the owner's own answer",
                   "never send `yes` on the owner's behalf",
                   "a yes given before the echo is not a yes to it",
                   "buttons carry `choice`, never `n`"):
        assert phrase in lowered, phrase
    # for_delivery marks items as sent: it belongs to the scheduled job only.
    outside = _flat(_body().replace(_section(_body(), "## Scheduled delivery"), "")).lower()
    assert "for_delivery=true" not in outside.replace("never set `for_delivery=true`", "")


def test_skill_states_the_cron_contract():
    section = _flat(_section(_body(), "## Scheduled delivery"))
    for needle in ("06:35", "18:35", "UTC", "`mcp__finance__finance_pending`",
                   "`for_delivery=true`", "exactly `[SILENT]`", "one message",
                   "pendiente de tu confirmación", "P<n> sí"):
        assert needle in section, needle


def test_skill_covers_every_account_status_and_liquidity():
    overview = (FINANCE / "overview.py").read_text(encoding="utf-8")
    statuses = set(re.findall(r'"(FRESH|STALE|REAUTH_DUE|REAUTH_REQUIRED|NO_DATA)"', overview))
    assert statuses == {"FRESH", "STALE", "REAUTH_DUE", "REAUTH_REQUIRED", "NO_DATA"}
    domain = (FINANCE / "domain.py").read_text(encoding="utf-8")
    liquidity = re.search(r"class Liquidity\(str, Enum\):(.*?)\n\n", domain, re.S).group(1)
    body = _body()
    for value in statuses | set(re.findall(r'"([A-Z]+)"', liquidity)) | {"SIMPLEFIN", "ENABLE_BANKING"}:
        assert f"`{value}`" in body, value


def test_every_result_field_the_skill_relies_on_exists_in_finance():
    source = "".join((FINANCE / name).read_text(encoding="utf-8")
                     for name in ("overview.py", "service.py"))
    fields = ("as_of", "accounts", "subtotals", "valuation", "hidden_accounts", "institution",
              "currency", "liquidity", "amount", "source", "status", "stale", "includes_stale",
              "rate_date", "stale_rates", "unvalued", "basis")
    body = _body()
    for field in fields:
        assert f'"{field}"' in source, f"{field} is not a Finance result field"
        assert f"`{field}`" in body, f"the skill does not explain {field}"


def test_skill_states_the_non_negotiable_rules():
    lowered = _flat(_body()).lower()
    for phrase in ("this same turn", "never save", "spanish", "no actor", "valuation_currency",
                   "mcp__home__check_access", "never sum", "private chat",
                   # I2 (spec §8.3): amounts, VES, bank payments, "where is my money"
                   "plain decimal", "never convert ves", "bank sync", "de los cuales",
                   "names of family members with amounts"):
        assert phrase in lowered, phrase


def test_skill_contains_no_example_figures_the_model_could_repeat():
    body = _body()
    assert not MONEY.search(body), MONEY.search(body)
    assert not re.search(r"\b[A-Z]{2}\d{2}\s?\d{4}", body)  # no IBAN-shaped examples
    # Normalisation is taught with digit placeholders, never with a real-looking amount.
    assert not re.search(r"\d[.,]\d{3}[.,]\d{2}", body)


# --- the MCP entry -------------------------------------------------------------------------

def test_mcp_snippet_points_hermes_at_the_gateway_finance_route_only():
    config = _yaml().safe_load(MCP_SNIPPET.read_text(encoding="utf-8"))
    assert config["mcp_servers"] == {"finance": {"url": MCP_URL, "enabled": True}}
    assert config["skills"] == {"external_dirs": SKILLS_ROOT}
    gateway = GATEWAY_CONF.read_text(encoding="utf-8")
    assert "listen 127.0.0.1:9934;" in gateway
    assert "location /gateway/finance/ {" in gateway


def test_mcp_snippet_carries_no_credentials():
    text = MCP_SNIPPET.read_text(encoding="utf-8").lower()
    for word in ("header", "token", "authorization", "bearer", "secret", "api_key", "delegation:"):
        assert word not in text, word


# --- the install script ----------------------------------------------------------------------

@pytest.mark.skipif(shutil.which("bash") is None, reason="bash not available")
def test_install_script_is_syntactically_valid():
    result = subprocess.run(["bash", "-n", INSTALL.relative_to(ROOT).as_posix()], cwd=ROOT,
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_install_script_has_every_step_and_matches_the_snippet():
    text = INSTALL.read_text(encoding="utf-8")
    assert "set -euo pipefail" in text
    for step in ("preflight", "install", "cron", "verify", "memory-scan", "rollback-cron",
                 "rollback"):
        assert re.search(rf"^\s*{step}\)", text, re.M), step
    assert f'MCP_URL={MCP_URL}' in text
    assert f'SKILLS_ROOT={SKILLS_ROOT}' in text
    assert 'config set mcp_servers.finance.url "$MCP_URL"' in text
    assert 'config set skills.external_dirs "$SKILLS_ROOT"' in text


def _case(text: str, step: str) -> str:
    start = re.search(rf"^  {re.escape(step)}\)", text, re.M).start()
    return text[start:text.index(";;", start)]


def test_install_script_has_cron_step_with_rollback():
    text = INSTALL.read_text(encoding="utf-8")
    assert "CRON_NAME=olin-finance-pending" in text
    assert "CRON_SCHEDULE='35 6,18 * * *'" in text  # spec F9: 06:35 and 18:35 UTC
    cron = _case(text, "cron")
    # Idempotent: a job of that name is removed first, so a re-run never adds a second one.
    assert cron.count("cron create") == 1
    assert cron.index("cron_remove") < cron.index("cron create")
    for part in ('--name "$CRON_NAME"', "--deliver telegram", "--skill olin-finance",
                 '"$CRON_SCHEDULE" "$CRON_PROMPT"'):
        assert part in cron, part
    assert '[ -f "$SKILL_DIR/SKILL.md" ]' in cron  # the job loads the installed skill
    assert 'cron remove "$CRON_NAME"' in text  # by name, inside cron_remove
    assert "cron_remove" in _case(text, "rollback-cron")
    assert "cron_remove" in _case(text, "rollback")  # a full rollback leaves no orphan job
    # verify lists the job through cron_show, which prints `hermes cron list` lines for it
    assert "cron_show" in _case(text, "verify")
    start = text.index("cron_show() {")
    assert "cron list" in text[start:text.index("\n}\n", start)]


def test_cron_prompt_delivers_once_and_stays_silent_when_empty():
    text = INSTALL.read_text(encoding="utf-8")
    prompt = _flat(re.search(r"^CRON_PROMPT='([^']*)'$", text, re.M | re.S).group(1))
    for needle in ("mcp__finance__finance_pending", "for_delivery=true", "exactly once",
                   "[SILENT]", "pendiente de tu confirmación", "Spanish", "Call no other tool"):
        assert needle in prompt, needle
    # The job list is searched for the job name: the prompt must not contain it.
    assert "olin-finance-pending" not in prompt
    assert not MONEY.search(prompt)


def test_install_backs_up_the_config_before_changing_it_and_rollback_restores_it():
    text = INSTALL.read_text(encoding="utf-8")
    install = text[text.index("  install)"):text.index("  verify)")]
    assert install.index('cp -p "$CONFIG"') < install.index("config set")
    rollback = text[text.index("  rollback)"):]
    assert 'cp -p "$bk/config.yaml" "$CONFIG"' in rollback
    # The skill is root-owned and read-only to home-agent: the agent cannot rewrite its rules.
    assert "install -m 644 -o root -g root" in install


def test_install_script_never_prints_secrets_or_memory_contents():
    text = INSTALL.read_text(encoding="utf-8")
    assert not re.search(r"\b(cat|less|head|tail|grep)\b[^\n]*(\.env|auth\.json|memories)", text)
    assert "| sh" not in text and "| bash" not in text
    assert "rm -rf" not in text
    assert "diff " not in text  # a config diff could print values; the key diff prints paths


# --- the memory hygiene scanner --------------------------------------------------------------

def _scanner():
    spec = importlib.util.spec_from_file_location("memory_hygiene", SCANNER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_scanner_counts_amounts_ibans_and_account_numbers(tmp_path):
    (tmp_path / "MEMORY.md").write_text(
        "Prefers USD first.\nBalance was 1.234,56 € and $1,200 and 300 USD and Bs 45\n",
        encoding="utf-8")
    (tmp_path / "USER.md").write_text("IBAN DE89 3704 0044 0532 0130 00, card 4111111111111111\n",
                                      encoding="utf-8")
    (tmp_path / "clean.md").write_text("Likes short answers in Spanish.\n", encoding="utf-8")
    results = _scanner().scan(tmp_path)
    assert results["MEMORY.md"]["amount"] == 4
    assert results["USER.md"]["iban"] == 1
    assert results["USER.md"]["long_number"] >= 1
    assert sum(results["clean.md"].values()) == 0


def test_scanner_prints_counts_only_and_exits_1_on_findings(tmp_path, capsys):
    (tmp_path / "MEMORY.md").write_text("Saldo: 987,65 EUR, IBAN DE89 3704 0044 0532 0130 00\n",
                                        encoding="utf-8")
    assert _scanner().main(["memory_hygiene.py", str(tmp_path)]) == 1
    out = capsys.readouterr().out
    assert "987" not in out and "DE89" not in out and "3704" not in out
    assert "MEMORY.md" in out and "findings=" in out


def test_scanner_exits_0_when_clean_and_2_on_bad_usage(tmp_path):
    (tmp_path / "MEMORY.md").write_text("Prefiere respuestas cortas.\n", encoding="utf-8")
    scanner = _scanner()
    assert scanner.main(["memory_hygiene.py", str(tmp_path)]) == 0
    assert scanner.main(["memory_hygiene.py"]) == 2
    assert scanner.main(["memory_hygiene.py", str(tmp_path / "missing")]) == 2


# --- the runbook ---------------------------------------------------------------------------

def test_runbook_has_the_skill_step_with_backup_rollback_and_memory_check():
    text = RUNBOOK.read_text(encoding="utf-8")
    section = text[text.index("## 11. Olin Finance skill"):text.index("## Purge")]
    assert "install-olin-finance.sh" in section
    for step in ("preflight", "install", "verify", "memory-scan", "rollback"):
        assert f"HSTEP {step}" in section, step
    assert "**Rollback:**" in section and "**Verify" in section


def test_i2_runbook_covers_upgrade_skill_cron_accounts_rules_and_rollback():
    text = RUNBOOK_I2.read_text(encoding="utf-8")
    for needle in ('STEP build "$SHA"', 'STEP install "$SHA"', "finance-sync.timer",
                   "HSTEP install", "HSTEP cron", "HSTEP verify", "HSTEP rollback-cron",
                   "watch-account", "own-iban", "FINANCE_DESCRIPTION_RULES=on", "VACUUM",
                   "matcher failed", 'STEP install "$PREV_SHA"', "**Verify", "**Rollback:**",
                   "OWN TERMINAL"):
        assert needle in text, needle
    # own-iban reads the IBAN with getpass only on a TTY; without one the terminal echoes it.
    commands = [line for line in text.splitlines() if "app.admin own-iban" in line]
    assert commands, "own-iban command missing"
    block = text[text.rindex("ssh -t", 0, text.index("app.admin own-iban")):
                 text.index("app.admin own-iban")]
    assert "podman run --rm -it" in block
    assert "finance-i2-exchanges.md" in RUNBOOK.read_text(encoding="utf-8")


# --- fix round 1 (R55): the skill's money gaps ---------------------------------------------

def _row(body: str, key: str) -> str:
    """The markdown table row whose first cell is `key`."""
    return next(line for line in body.splitlines() if line.startswith(f"| `{key}`"))


def test_skill_answers_an_open_echo_before_proposing_again():
    lowered = _flat(_body()).lower()
    # A CONFIRM stays open (and the cron re-sends it): a later "sí" would record the old figure.
    assert ("when the owner changes or drops an open echo, first answer its code with "
            "`correct` (or `cancel`), then propose again") in lowered
    assert "send the choice their words mean: `yes`, `correct` or `cancel`" in lowered
    # possible_duplicate after "yes": re-proposing would return the same open code.
    assert "cancel this code, then propose again" in lowered
    cron = _flat(_section(_body(), "## Scheduled delivery")).lower()
    assert "`created_at`" in cron


def test_skill_asks_how_a_person_paid_and_never_records_a_bank_payment():
    body = _body()
    lowered = _flat(body).lower()
    assert "¿en efectivo, en especie o por el banco?" in lowered
    assert "never record a bank payment, not even as `cash` when the owner asks" in lowered
    assert "propose `mcp__finance__finance_reverse` of its `r<n>`" in lowered
    validation = _row(body, "validation_error").lower()
    assert "never suggest recording it another way" in validation
    assert "efectivo" not in validation


def test_skill_teaches_the_opening_sign_per_counterparty_kind():
    # The convention lives in Finance: a person's amount is signed, a fund's is what you hold.
    proposals = (FINANCE / "receivables" / "proposals.py").read_text(encoding="utf-8")
    corrections = (FINANCE / "receivables" / "corrections.py").read_text(encoding="utf-8")
    assert 'shown = "held" if cp.kind is CounterpartyKind.FUND else "amount"' in proposals
    assert "PERSON: signed as given (positive: they owe you" in corrections
    assert "FUND: what you hold, stored negative" in corrections
    section = _flat(_section(_body(), "## Exchanges: what to pass")).lower()
    for phrase in ("a person: positive = te debe, negative = a su favor",
                   "a fund: the amount you hold for it, positive",
                   "a minus sign only in `record_opening` (below): for a person's credit, "
                   "or for a fund the owner says they are already advancing"):
        assert phrase in section, phrase
    confirmations = _flat(_section(_body(), "## Confirmations")).lower()
    for phrase in ('"te debe <amount>', '"a su favor <amount', '"guardas <held>'):
        assert phrase in confirmations, phrase


def test_cron_keeps_finance_option_numbers_and_duplicates_take_words():
    cron = _flat(_section(_body(), "## Scheduled delivery")).lower()
    assert "every option with its `n` exactly as returned" in cron
    assert "never renumber, reorder or drop one" in cron
    assert "«p<n> es otro» o «p<n> es el mismo»" in cron
    prompt = _flat(re.search(r"^CRON_PROMPT='([^']*)'$", INSTALL.read_text(encoding="utf-8"),
                             re.M | re.S).group(1)).lower()
    for phrase in ("its number n exactly as returned", "never renumber, reorder or drop",
                   "p<n> es otro", "created_at"):
        assert phrase in prompt, phrase


def test_skill_covers_reverse_forms_held_cash_and_partner_shape():
    body = _body()
    lowered = _flat(body).lower()
    assert "`rule:<name>`" in body and "`mcp__finance__finance_explain`" in body
    assert "`undo_ref` from `ignored`" in lowered
    assert "undo its `f<n>` first" in _row(body, "already_linked").lower()
    assert "`owed_to_partner` is an object" in lowered
    assert "`opening`" in _row(body, "receipt_applied")
    assert "`shown`" in _flat(_section(body, "## Exchanges: which tool"))
    screenshot = _flat(_section(body, "## Exchanges: what to pass")).lower()
    assert "`delivered_on`" in screenshot and "the format rules above still apply" in screenshot
    assert '"cambio c<n> del <fecha>"' in _flat(_row(body, "LINK_FUNDING")).lower()


# --- fix round 1: the install script ------------------------------------------------------

def test_cron_step_refuses_a_skill_that_is_not_this_commits():
    cron = _case(INSTALL.read_text(encoding="utf-8"), "cron")
    assert "need_src" in cron
    assert 'cmp -s "$SRC/home-agent/skills/olin-finance/SKILL.md" "$SKILL_DIR/SKILL.md"' in cron
    assert "'^## Scheduled delivery'" in cron


def test_cron_step_shows_the_id_line_and_warns_before_a_rerun():
    text = INSTALL.read_text(encoding="utf-8")
    start = text.index("cron_show() {")
    show = text[start:text.index("\n}\n", start)]
    assert re.search(r'grep -F -B \d -A \d "\$CRON_NAME"', show)
    cron = _case(text, "cron")
    assert 'created="$(as_agent "$HERMES" cron create' in cron
    assert "a job may exist: remove it by id before re-running" in cron


def test_cron_step_checks_the_hermes_timezone_setting():
    text = INSTALL.read_text(encoding="utf-8")
    assert 'c.get("timezone")' in text  # the one config value printed besides the finance keys
    assert "hermes_tz" in _case(text, "preflight")
    cron = _case(text, "cron")
    assert "hermes_tz" in cron and "UTC" in cron


def test_memory_scan_counts_cron_output_files_and_verify_counts_tools():
    text = INSTALL.read_text(encoding="utf-8")
    scan = _case(text, "memory-scan")
    assert "$HHOME/cron/output" in scan and "wc -l" in scan
    assert not re.search(r"\b(cat|less|head|tail)\b[^\n]*cron/output", text)  # counts only
    verify = _case(text, "verify")
    assert "tail -n 20" not in verify
    assert f"(expect {len(_all_tools())})" in verify


# --- fix round 1: the I2 runbook -----------------------------------------------------------

def test_i2_runbook_first_load_follows_f8_and_watches_accounts_last():
    text = RUNBOOK_I2.read_text(encoding="utf-8")
    first_load = _section(text, "## 7. First load (F8) and go-live")
    order = ("finance_setup_counterparty", "finance_record_opening", "screenshot",
             "PREVIOUS_UNPAID", "watch-account <account-id> on")
    positions = [first_load.index(step) for step in order]
    assert positions == sorted(positions), "F8 order: counterparties, openings, exchange, IBAN, watch"
    # No account is watched before the first load.
    assert text.index("watch-account <account-id> on") > text.index("## 7. First load (F8)")
    flat = _flat(first_load).lower()
    for phrase in ("right after a sync", "as the bank showed them at the last sync",
                   "before the next sync", "never asked about", "no es de intercambios",
                   "undo_ref"):
        assert phrase in flat, phrase


def test_i2_runbook_has_a_read_only_schema_check_before_and_after_the_restart():
    text = RUNBOOK_I2.read_text(encoding="utf-8")
    for needle in ("mode=ro", "PRAGMA integrity_check", "start_rowid", "matcher_cursor"):
        assert needle in text, needle
    # The checked tables are exactly the ones the I2 schema creates.
    schema = (FINANCE / "store" / "receivables_schema.py").read_text(encoding="utf-8")
    created = re.findall(r"CREATE TABLE IF NOT EXISTS (\w+)\(", schema)
    listed = re.findall(r'"(\w+)"', re.search(r"^I2 = \((.*?)\)$", text, re.M | re.S).group(1))
    assert sorted(listed) == sorted(created) and len(created) == 22
    step4 = _section(text, "## 4.")
    assert step4.index("SCHEMA_CHECK") < step4.index('STEP install "$SHA"') \
        < step4.rindex("SCHEMA_CHECK")


def test_i2_runbook_rolls_back_everything_once_the_skill_is_installed():
    text = RUNBOOK_I2.read_text(encoding="utf-8")
    step4 = _flat(_section(text, "## 4."))
    assert "Rollback (everything)" in step4 and "Hermes first" in step4
    assert "requires_tools" in step4
    rollback = _flat(_section(text, "## Rollback (everything)"))
    assert "printed by" in rollback and "HSTEP rollback" in rollback


def test_i2_runbook_has_the_pre_deploy_s1_and_go_live_checklist():
    section = _flat(_section(RUNBOOK_I2.read_text(encoding="utf-8"),
                             "## Pre-deploy S1 and go-live checklist"))
    for needle in ("(a)", "(b)", "(c)", "(d)", "(e)", "(f)", "(g)", "/gateway/finance/",
                   "/var/lib/episteck-mcp-gateway/access.log", "session_invalid", "cron/output",
                   "[SILENT]", "private chat", "--skill", "hermes cron remove"):
        assert needle in section, needle


# --- fix round 2 (R56) ---------------------------------------------------------------------

def test_schema_check_runs_on_the_host_read_only_without_a_container():
    text = RUNBOOK_I2.read_text(encoding="utf-8")
    start = text.index("SCHEMA_CHECK() {")
    helper = text[start:text.index("\nPY\n}", start)]
    # A read-only check must not be able to write production: no container, no bind mount.
    assert "podman" not in helper and "-v " not in helper and ":z" not in helper
    assert '$SSH "cd /; sudo -n -u svc-finance python3 -I - ' \
           '/srv/episteck/services/finance/data/finance.sqlite" <<\'PY\'' in helper
    assert 'sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)' in helper
    assert "print(" in helper and "SELECT name FROM sqlite_master" in helper


def test_skill_teaches_a_negative_fund_opening_as_advancing():
    what_to_pass = _flat(_section(_body(), "## Exchanges: what to pass")).lower()
    assert ("negative only when the owner says they are already advancing the fund's costs"
            in what_to_pass)
    confirmations = _flat(_section(_body(), "## Confirmations")).lower()
    assert '"guardas <held>' in confirmations
    assert '"le estás adelantando: <held>' in confirmations


def test_checklist_marks_the_node_assumptions_as_verified():
    section = _flat(_section(RUNBOOK_I2.read_text(encoding="utf-8"),
                             "## Pre-deploy S1 and go-live checklist")).lower()
    assert section.count("verified read-only on the node 2026-11-19") >= 2


# --- final review (R57-R64) ------------------------------------------------------------------

def test_skill_shows_reversal_questions_fund_flows_and_superseded_echoes():
    body = _body()
    confirmations = _flat(_section(body, "## Confirmations")).lower()
    # R57: undoing a funding asks again; the payment links only through the owner's answer.
    assert "show each of its `questions` right away" in confirmations
    # R62: a fund's starting balance is what it held on `since`, before the flows.
    assert "¿cuánto había el <since>?" in confirmations
    assert "`held_after`" in confirmations and "`out_since`" in confirmations
    # R60: undoing a pick that taught the partner's account forgets it.
    assert "`forgets_partner_iban`" in confirmations
    # R63: an old echo replaced by a newer one is answered `already_resolved` / `superseded`.
    assert "`superseded`" in _row(body, "already_resolved")
    # R58: bank credits count once posted; the funding notice is the only booked change.
    assert "`receipt_ref`" not in _row(body, "booked_amount_changed")
    for code in ("no_open_exchange", "unknown_counterparty"):
        assert _row(body, code)


def test_i2_runbook_checks_description_keys_and_old_pending_fundings_read_only():
    text = RUNBOOK_I2.read_text(encoding="utf-8")
    section = _section(text, "## Pre-deploy S1 and go-live checklist")
    flat = _flat(section).lower()
    assert "(h)" in flat and "(i)" in flat
    assert "shared by several senders" in flat and "pending outgoing" in flat
    for helper in ("KEY_CHECK", "PENDING_CHECK"):
        assert f"  {helper}\n" in section  # run from the checklist
        start = text.index(f"{helper}() {{")  # defined with the other helpers, unindented
        body = text[start:text.index("\nPY\n}", start)]
        assert '$SSH "cd /; sudo -n -u svc-finance python3 -I - ' in body
        assert "mode=ro" in body and "podman" not in body and "-v " not in body
        assert "print(" in body and "SELECT" in body and "INSERT" not in body


# --- final review, round 2 (R65) -------------------------------------------------------------

def test_i2_runbook_counts_old_open_pending_rows_before_go_live_read_only():
    text = RUNBOOK_I2.read_text(encoding="utf-8")
    section = _section(text, "## Pre-deploy S1 and go-live checklist")
    flat = _flat(section).lower()
    # A PENDING row from before go-live that never posted can take the place of a later
    # movement of the same amount; R65 makes that movement a question, not history.
    assert "(j)" in flat and "before step 4" in flat and "within 7 days" in flat
    assert "  STALE_PENDING_CHECK\n" in section  # run from the checklist
    start = text.index("STALE_PENDING_CHECK() {")  # defined with the other helpers
    body = text[start:text.index("\nPY\n}", start)]
    assert '$SSH "cd /; sudo -n -u svc-finance python3 -I - ' in body
    assert "mode=ro" in body and "podman" not in body and "-v " not in body
    assert "print(" in body and "INSERT" not in body and "amount_minor," not in body
    assert "status='PENDING'" in body and "supersedes_id" in body and "-5 days" in body
    assert "GROUP BY" in body  # per account and direction


# --- movements and summary (finance-movements, skill 2.1.0) ---------------------------------

def test_skill_covers_movements_kinds_fields_reasons_and_errors():
    body = _body()
    kinds = ("OWN", "OWN_TRANSFER", "EXCHANGE", "PARTNER_FAVOR", "FAMILY", "FAMILY_HELP",
             "FUND", "UNCLEAR")
    fields = ("income", "spending", "family_help", "by_person", "net", "excluded", "unclear",
              "pending_bank", "undescribed", "top_spending", "complete", "incomplete_reasons")
    reasons = ("in_progress", "history_starts_late", "account_stale", "hidden_accounts",
               "exchanges_without_split")
    search = ("stale_pending", "synced_at", "own_part", "help")
    errors = ("bad_date", "bad_period", "bad_amount", "bad_text", "unknown_account",
              "bad_direction", "bad_range", "bad_limit")
    for name in kinds + fields + reasons + search + errors:
        assert f"`{name}`" in body, name
    source = (FINANCE / "movements" / "model.py").read_text(encoding="utf-8")
    assert set(re.findall(r'^    \w+ = "(\w+)"$', source, re.M)) == set(kinds)
    for tool in ("finance_movements", "finance_summary"):
        assert _hermes_mcp_name("finance", tool) in body


def test_skill_shows_the_partner_option():
    body = _body()
    assert "`PARTNER`" in body and "Es del socio (un favor)" in body


def test_skill_version_is_2_4_0():
    front, _ = _split()
    assert re.search(r"^version: 2\.4\.0$", front, re.M)


def test_skill_explains_the_two_page_figures_and_never_recalculates_them():
    section = _flat(_section(_body(), "## The Finance page"))
    for phrase in ("When the owner asks about the page's figures", "read only",
                   "Where the Hub has a Finance page",
                   "not given by the chat tools", "`≈`", "ECB",
                   "approximate EUR total without the money held for others",
                   "approximate EUR spending", "never recalculate", "never add currencies"):
        assert phrase in section, phrase
    assert not MONEY.search(section) and "available" not in section


def test_movements_runbook_has_smoke_timing_census_and_partner_rollback_check():
    text = RUNBOOK_MOVEMENTS.read_text(encoding="utf-8")
    for needle in ("register_movements_tools", "MOVEMENTS TOOLS OK", "elapsed=",
                   "descriptor census", "PARTNER_SIDE", "PREV_SHA"):
        assert needle in text, needle


def test_skill_has_the_spec_5_12_movement_phrases():
    flat = _flat(_body())
    for phrase in ("pueden incluir compras de valores", "retenido, probablemente anulado",
                   "tarjeta", "also by `amount`", "¿llegó el reembolso de …?",
                   "¿en qué cuenta entró …?", "¿cuánta ayuda le di a la familia este año?",
                   "sincronizada hasta el", "historial anterior"):
        assert phrase in flat, phrase
    assert "puede que no se haya cobrado" not in flat


def test_movements_runbook_copies_on_the_host_and_never_rolls_back_the_skill_alone():
    text = RUNBOOK_MOVEMENTS.read_text(encoding="utf-8")
    step4 = _section(text, "## 4.")
    assert "mode=ro" in step4 and "python3 -I" in step4 and "mktemp -d" in step4
    assert "trap 'rm -rf" in step4 and "/work:z" in step4 and ":/data" not in step4
    assert "cannot open the database" in step4
    rollback = _flat(_section(text, "## 7."))
    assert "HSTEP verify" in rollback and "HSTEP cron" in rollback
    assert rollback.index("Do not use `HSTEP rollback`") > 0
    assert "(expect 15)" not in text


# --- final review fixes ----------------------------------------------------------------------

def test_skill_confirms_a_partner_favor_answer():
    flat = _flat(_body())
    assert "`partner_favor`" in flat and "Anotado: es del socio (un favor)." in flat
    assert "no de intercambios o favor del socio" in flat or \
        "no de intercambios o como favor del socio" in flat


def test_skill_routes_per_person_help_to_the_summary():
    flat = _flat(_body())
    assert "¿cuánto le mandé/ayudé a <alias>?" in flat
    routing = flat[flat.index("¿cuánto le mandé/ayudé a <alias>?"):][:400]
    assert "finance_summary" in routing and "`by_person`" in routing


def test_skill_rule_3_names_the_summary_totals_and_never_sums_the_excluded_counts():
    flat = _flat(_body())
    rule3 = flat[flat.index("3. Copy each `amount`"):flat.index("## Balances: what to pass")]
    for name in ("subtotals", "income", "spending", "family_help", "by_person", "net"):
        assert f"`{name}`" in rule3, name
    assert "never add them up" in flat and "Aparte (no es ingreso ni gasto): cambios <n>" in flat


def test_skill_explains_a_null_exchange_ref_and_the_stale_flag():
    flat = _flat(_body())
    assert "`ref` is the F<n>, or null" in flat and "same `ref` is the same split" in flat
    assert "`accounts` `stale`" in flat


# --- pots and other debts (skill 2.2.0) ------------------------------------------------------

POTS = "## Pots and other debts"


def test_skill_teaches_pots_and_other_debts():
    front, body = _split()
    section = _flat(_section(body, POTS))
    for tool in HOUSEHOLD_TOOLS:
        name = _hermes_mcp_name("finance", tool)
        assert name in section and name in front, tool
    for phrase in ('"guárdalo en el pote de <alias>"', '"saca … del pote de <alias>"',
                   '"<alias> me debe … aparte de los cambios"', '"pagué … del préstamo"',
                   "`new_pot` true only after the owner says to create it",
                   "¿es de los cambios o una deuda aparte?", "le estás adelantando",
                   "Ask for the date and the account instead of guessing",
                   "money the owner holds for others",
                   "what each relative owes does not change"):
        assert phrase in section, phrase
    assert not re.search(r"\d{3,}", section)


def test_skill_old_rules_allow_for_pots_and_other_debts():
    body = _body()
    flat = _flat(body)
    tools = _flat(_section(body, "## Exchanges: which tool"))
    for phrase in ("For what a person owes from the exchanges, never record a bank payment",
                   "Finance does not match those by itself", "`OPEN`, `PAID` or `POT`",
                   "`W<n>`, `D<n>`, `D<n>-<k>`", "turns an exchange debt into a gift",
                   'a correction to `"0"`'):
        assert phrase in tools, phrase
    confirmations = _flat(_section(body, "## Confirmations"))
    assert "`W<n>`, `D<n>` or `D<n>-<k>`" in confirmations
    owes = _flat(_section(body, "## Who owes what"))
    for phrase in ("`other_debts`", "`OWED_TO_ME`", "`I_OWE`", "le estás adelantando",
                   "Otras deudas (aparte de los cambios)", "never add them to the exchange"):
        assert phrase in owes, phrase
    linked = _row(body, "already_linked")
    assert "`W<n>`" in linked and "`D<n>`" in linked
    assert "| `OTHER_DEBT` |" in body
    summary = flat[flat.index("### Summary:"):flat.index("## Who owes what")]
    assert "`other_debt`" in summary and "in the USD block" in summary


def test_household_runbook_covers_backup_setting_checks_and_rollback():
    text = RUNBOOK_HOUSEHOLD.read_text(encoding="utf-8")
    for needle in ("finance-movements.md", "episteck-backup.service",
                   "FINANCE_DEFAULT_HELP_PERSON", "finance.env", "[OWN TERMINAL]",
                   "24 (expect 24)", "PREV_SHA", "owner's permission"):
        assert needle in text, needle
    rollback = _flat(_section(text, "## 6. Rollback"))
    assert "owed again" in rollback and "Tell the owner first" in rollback
    schema = (FINANCE / "store" / "household_schema.py").read_text(encoding="utf-8")
    for table in re.findall(r"CREATE TABLE IF NOT EXISTS (\w+)\(", schema):
        assert f"'{table}'" in text, table


def test_skill_keeps_each_debt_in_its_own_currency():
    section = _flat(_section(_body(), POTS))
    for phrase in ("`amount` is in the debt's `currency`, as `other_debts` gives it",
                   "ask how much of the debt it covers, and never convert", "bolívares",
                   "`currency` (`USD` or `EUR`; ask if not said), `started_on`"):
        assert phrase in section, phrase
    # The reason: the tool takes no currency for an entry.
    source = RECEIVABLES_TOOLS.read_text(encoding="utf-8")
    signature = re.search(r"def finance_debt_entry\((.*?)\) -> dict", source, re.S).group(1)
    assert "currency" not in signature


def test_skill_has_no_dead_end_for_pots_and_other_debts():
    body = _body()
    section = _flat(_section(body, POTS))
    for phrase in ("`finance_set_pot_place` back to `place_before`",
                   "Only when keeping an exchange",
                   "`NOT_EXCHANGE`, with `remember` false"):
        assert phrase in section, phrase
    not_found = _flat(_row(body, "not_found"))
    for phrase in ("shared account", "without `payment`", "count as their income or spending",
                   "without the owner's yes"):
        assert phrase in not_found, phrase
    owes = _flat(_section(body, "## Who owes what"))
    total = owes[owes.index('"¿Cuánto me deben en total?"'):]
    assert "`to_fix`" in total[:total.index("Give no single total")]
    assert "written name" in owes and "call again without `counterparty`" in owes
    money = _flat(_section(body, '## "¿Dónde está mi dinero?"'))
    assert "`amount` above zero" in money and "le estás adelantando" in money
    assert "lo estás adelantando" not in body
    assert "help only when the line is for somebody" in _flat(body)


def test_skill_follows_a_named_bank_payment_until_it_posts():
    body, source = _body(), _receivables_source()
    section = _flat(_section(body, POTS))
    for phrase in ("Money that came in can be named only once the bank has posted it",
                   "Money that went out can be named while it is still pending",
                   "Finance may ask first what it was"):
        assert phrase in section, phrase
    assert '{"reason": "pending"}' in source
    assert "wait until it posts, then propose again" in _row(body, "pending")
    notice = _row(body, "booked_amount_changed")
    assert "<ref>: <amount_before> → <amount_after> <currency>" in notice
    assert "Lo que registré no ha cambiado" in notice
    for key in ("amount_before", "amount_after"):
        assert f'"{key}"' in source and f"`{key}`" in body, key
    keys = _flat(_section(body, "## Notices"))
    for phrase in ("`mcp__finance__finance_reverse` of the `ref`", "record it again",
                   "Undoing a `D<n>` takes its entries with it",
                   "When what was recorded is already right, there is nothing to do"):
        assert phrase in keys, phrase


def test_skill_says_what_a_debt_given_away_does_to_the_month():
    body = _body()
    given = _flat(_section(body, POTS))
    given = given[given.index("**A debt given away**"):given.index("**How it was paid.**")]
    for phrase in ("Nothing paid back: propose `mcp__finance__finance_reverse` of the `D<n>`",
                   "counts as the owner's spending again",
                   'Part paid back: settle it with a `CORRECTION` to `"0"`',
                   "the gift will not show in the month or in the family help",
                   'A debt the owner owes and no longer has to pay: a `CORRECTION` to `"0"`'):
        assert phrase in given, phrase
    assert "also when the owner gives it away" not in _flat(body)


def test_skill_offers_what_a_pot_holds_in_another_currency():
    section = _flat(_section(_body(), POTS))
    assert '"other_balances"' in _receivables_source()
    for phrase in ("`other_balances` (what the pot holds in its other currencies",
                   "ask how much of that currency to take out instead; never convert"):
        assert phrase in section, phrase


def test_skill_never_calls_a_mixed_transfer_not_exchange_nor_hides_candidates():
    body = _body()
    section = _flat(_section(body, POTS))
    for phrase in ("the money will count as their income",
                   "Never `NOT_EXCHANGE` when part of that transfer pays the exchanges",
                   "naming the person records the whole transfer for the exchanges"):
        assert phrase in section, phrase
    assert "or be in a shared account" in _row(body, "not_found")
    owes = _flat(_section(body, "## Who owes what"))
    assert "When nothing is there either, still show the `candidates`" in owes


def test_skill_tells_two_accounts_of_one_bank_apart():
    body = _body()
    named = '"<institution> <currency> <type>"'
    assert f"{named} when two accounts share bank and currency" in _flat(
        _section(body, "## Who owes what"))
    money = _flat(_section(body, '## "¿Dónde está mi dinero?"'))
    assert f"({named}) is only the one with that `currency` and `type`" in money


def test_household_runbook_closes_confirmations_before_a_rollback():
    text = RUNBOOK_HOUSEHOLD.read_text(encoding="utf-8")
    rollback = _flat(_section(text, "## 6. Rollback"))
    for phrase in ("Close the open confirmations first, while the new image still runs",
                   "answers `internal_error` and nothing is written",
                   'The owner answers "Aún no", never with a payment',
                   "undo its `W<n>`, or its `F<n>` if that payment was not for it",
                   "the owner's part counts twice in the summary, in EUR and in USD"):
        assert phrase in rollback, phrase
    assert rollback.index("Close the open confirmations") < rollback.index("then the image")


def test_movements_runbook_asks_for_the_skill_that_is_released():
    text = RUNBOOK_MOVEMENTS.read_text(encoding="utf-8")
    assert "2.1.0" not in text and "2.2.0" in text
    rollback = _flat(_section(RUNBOOK_HOUSEHOLD.read_text(encoding="utf-8"), "## 6. Rollback"))
    assert "still sits in the pot's balance" in rollback


# --- trips (skill 2.4.0) ----------------------------------------------------------------------

TRIPS = "## Trips"


def _parameters(path: Path, tool: str) -> list[str]:
    source = path.read_text(encoding="utf-8")
    signature = re.search(rf"def {tool}\((.*?)\) -> dict", source, re.S).group(1)
    return re.findall(r"(\w+): ", signature)


def test_skill_leads_to_the_trip_tools():
    front, body = _split()
    section = _flat(_section(body, TRIPS))
    for tool in TRIP_TOOLS:
        name = _hermes_mcp_name("finance", tool)
        assert name in front and name in section, tool
    description = re.search(r'^description: "(.*)"$', front, re.M).group(1)
    assert "trips" in description  # Hermes picks the skill by this line
    when = _flat(_section(body, "## When to Use"))
    rows = {line.split("|")[1].strip(): line.split("|")[2]
            for line in _section(body, TRIPS).splitlines() if line.startswith("| \"")}
    for said, tool in (("son del viaje a", "finance_mark_trip"),
                       ("y mis bolívares de <mes> también", "finance_mark_trip"),
                       ("¿cuánto me costó el viaje?", "finance_trips"),
                       ("quita el hotel del viaje", "finance_reverse"),
                       ("borra ese viaje", "finance_reverse")):
        [answer] = [cell for key, cell in rows.items() if said in key]
        assert _hermes_mcp_name("finance", tool) in answer, said
    assert "¿cuánto me costó el viaje?" in when and "son del viaje" in when


def test_skill_names_the_arguments_of_the_trip_tools():
    section = _flat(_section(_body(), TRIPS))
    for path, tool in ((RECEIVABLES_TOOLS, "finance_mark_trip"),
                       (MOVEMENTS_TOOLS, "finance_trips")):
        taught = re.search(rf"`{tool}\(([^)]*)\)`", section).group(1)
        assert taught.split(", ") == _parameters(path, tool), tool
    source = RECEIVABLES_TOOLS.read_text(encoding="utf-8")
    keys = [key for name in ("Payment", "TripPayment") for key in re.findall(
        r"^    (\w+): ", re.search(rf"class {name}\(.*?\n\n\n", source, re.S).group(0), re.M)]
    assert sorted(keys) == ["account", "amount", "date", "text", "word"]
    payment = section[section.index("`payments`:"):section.index("`exchanges`:")]
    for key in keys:
        assert f"`{key}`" in payment, key


def test_skill_answers_every_refusal_of_a_trip():
    section = _section(_body(), TRIPS)
    source = (FINANCE / "receivables" / "trip_proposals.py").read_text(encoding="utf-8")
    links = (FINANCE / "receivables" / "links.py").read_text(encoding="utf-8")
    reasons = set(re.findall(r'"reason": "(\w+)"', source))
    assert reasons == {"unknown", "exists", "reserved", "too_long", "pending", "not_own",
                       "no_own_part", "in_trip", "repeated", "not_found"}
    assert '"reason": "already_used"' in links  # find_payment refuses before the trip does
    for reason in reasons | {"already_used"}:
        row = _row(section, reason)
        assert re.search(r'"[¿A-Z][^"]+"', row), f"{reason} has no Spanish answer"
    assert "`<ref>`" not in section  # a reference is shown as Finance gives it
    for phrase in ("`changed`", "`clarification_needed`", "`candidates`", "`trips`", "`is`"):
        assert phrase in section, phrase
    limits = re.search(r"MAX_NAME_CHARS, MAX_WORD_CHARS = (\d+), (\d+)", source)
    for limit in limits.groups():
        assert limit in _row(section, "too_long")
    assert "`unknown_trip`" in _section(_body(), "\n## Refusals\n")
    assert '"unknown_trip"' in (FINANCE / "movements" / "service.py").read_text(encoding="utf-8")


def test_skill_has_no_dead_end_for_a_refused_trip_cost():
    body = _body()
    section = _section(body, TRIPS)
    flat = _flat(section)
    not_own, used = _row(section, "not_own"), _row(section, "already_used")
    assert '"Ese pago no puede ir en un viaje: es <what>."' in not_own
    assert "gasto tuyo" not in flat  # family help, refused too, is the owner's spending
    # where the C<n> of a payment to the partner comes from, and when there is none
    views = (FINANCE / "receivables" / "views.py").read_text(encoding="utf-8")
    assert '"funding_ref"' in views and '"exchange_ref"' in views
    assert "`funding_ref`" in used and "`mcp__finance__finance_exchanges`" in used
    assert "ask which exchange it was" in not_own and "cannot be marked" in not_own
    assert "Avísame cuando lo cobre y lo marcamos." in _row(section, "pending")
    # a refused yes leaves the code open, and only the owner closes it
    refused = flat[flat.index("- After the yes, one of these"):]
    for phrase in ("nothing was written", "`changed`", "`in_trip`", "`exists`",
                   "the scheduled message sends it again",
                   "On the owner's answer, first close it with `cancel`, then propose again"):
        assert phrase in refused, phrase
    assert "An echo stays open until it is answered" in _flat(_section(body, "## Confirmations"))


def test_skill_says_what_a_trip_cannot_hold_or_lost():
    section = _flat(_section(_body(), TRIPS))
    intro = section[:section.index("### Which tool")]
    for phrase in ("What was paid in cash cannot be marked", "money that came back",
                   "is not subtracted from the trip", "never pass its date and amount"):
        assert phrase in intro, phrase
    reading = section[section.index("### Reading and undoing"):section.index("### Refusals")]
    gone = reading[reading.index("- `gone`:"):reading.index("- `no_rate`:")]
    assert '"«<word>» no está sumado."' in gone and "nothing was undone" in gone
    assert '"El cambio <exchange_ref> se deshizo y ya no se suma."' in gone
    assert "offer to mark the new one" in reading


def test_skill_proposes_the_costs_of_a_trip_together_and_guesses_nothing():
    section = _flat(_section(_body(), TRIPS))
    for phrase in ("one call with all of them, one echo", "never one message for each",
                   "Never guess a date or an amount", "`mcp__finance__finance_movements`",
                   "`mcp__finance__finance_exchanges`",
                   "`new_trip` true only when the owner asks for a new trip",
                   "Never ask a word for an exchange", "never add them up"):
        assert phrase in section, phrase
    source = (FINANCE / "receivables" / "trip_proposals.py").read_text(encoding="utf-8")
    most = re.search(r"^MAX_COSTS = (\d+)", source, re.M).group(1)
    assert f"at most {most} costs" in section


def test_skill_reads_a_trip_without_making_it_sound_owed():
    section = _section(_body(), TRIPS)
    trips = (FINANCE / "movements" / "trips.py").read_text(encoding="utf-8")
    views = "".join((FINANCE / "movements" / name).read_text(encoding="utf-8")
                    for name in ("views.py", "service.py"))
    for reason in ("unpaid", "not_own", "gone", "no_rate"):
        assert f'"{reason}"' in trips and f"- `{reason}`:" in section, reason
    for field in ("total_eur", "missing", "costs", "word", "exchange_ref", "counts"):
        assert f'"{field}"' in views and f"`{field}`" in section, field
    flat = _flat(section)
    # also while the bank has not posted a payment that is linked already: the exchange reads PAID
    assert flat.count("se suma cuando el pago salga de tu cuenta") == 2  # the echo and `unpaid`
    assert "lo pagues" not in flat
    # the owner reads the word as money that they owe: only the rule itself names it
    assert re.findall(r"\bfalta\w*", flat, re.I) == ["falta"] and 'Never say "falta"' in flat
    assert "does not change any month" in flat
    rule3 = _flat(_body())
    rule3 = rule3[rule3.index("3. Copy each `amount`"):rule3.index("## Balances: what to pass")]
    assert "`total_eur`" in rule3


def test_skill_undoes_a_trip_or_one_of_its_costs():
    body = _body()
    section = _flat(_section(body, TRIPS))
    for phrase in ("`T<n>`", "`T<n>-<k>`", "`frees_costs`", "no payment or exchange changes"):
        assert phrase in section, phrase
    undone = next(line for line in body.splitlines() if line.startswith("| wants something undone"))
    assert "`T<n>`" in undone and "`T<n>-<k>`" in undone
    assert "`mark_trip`" in _flat(_section(body, "## Confirmations"))
    page = _flat(_section(body, "## The Finance page"))
    assert '"Meses", "Viajes" and "Familia"' in page
    assert not MONEY.search(section)


def test_trips_runbook_releases_finance_first_and_the_hub_last():
    text = RUNBOOK_TRIPS.read_text(encoding="utf-8")
    steps = re.findall(r"^## (\d)\. (.*)$", text, re.M)
    assert [number for number, _ in steps] == [str(n) for n in range(1, len(steps) + 1)]
    order = [next(i for i, (_, title) in enumerate(steps) if word in title)
             for word in ("Back up", "Finance image", "skill", "Hub image")]
    assert order == sorted(order) and len(set(order)) == 4
    for needle in ("finance-movements.md", "finance-household.md", "finance-hub.md",
                   f"{len(_all_tools())} (expect {len(_all_tools())})", "2.4.0", "6 of 6",
                   "GET /dashboard", "PREV_SHA", "[! OK]", "[CLAUDE]", "[TELEGRAM]"):
        assert needle in text, needle
    for number, title in steps[:-1]:
        section = _section(text, f"## {number}. ")
        assert "**Verify" in section and "**Rollback:**" in section, title
    assert not MONEY.search(text)
    assert "internal_error" not in text  # the previous image refuses a trip, by either command
    assert "proves nothing about" in _section(text, "## 4. ")  # an empty list is accepted
    hub = RUNBOOK_HUB.read_text(encoding="utf-8")
    assert "finance-trips.md" in hub


def test_runbooks_count_the_tools_of_this_commit():
    count = len(_all_tools())
    for path in (RUNBOOK_MOVEMENTS, RUNBOOK_HOUSEHOLD, RUNBOOK_TRIPS):
        found = re.findall(r"(\d+) \(expect (\d+)\)", path.read_text(encoding="utf-8"))
        assert found and set(found) == {(str(count), str(count))}, path.name
