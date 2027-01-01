import shutil
import subprocess
import sys
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]
POLICY = (ROOT / "episteck-gateway.nft").read_text(encoding="utf-8")
RENDER = (ROOT / "render-nft.sh").read_text(encoding="utf-8")


def test_policy_uses_numeric_sender_uid_controls_in_output():
    assert "table inet episteck_gateway" in POLICY
    assert "type filter hook output" in POLICY
    assert "meta skuid $HERMES_UID accept" in POLICY
    assert "meta skuid $GATEWAY_UID accept" in POLICY
    assert "tcp dport 9934 drop" in POLICY
    assert "tcp dport { 9931, 9932, 9936, 9939 } drop" in POLICY
    assert "flush ruleset" not in POLICY


def test_render_step_resolves_and_records_only_numeric_gateway_uid():
    assert "id -u svc-home-gateway" in RENDER
    assert "__SVC_HOME_GATEWAY_UID__" in POLICY
    assert "sed" in RENDER
    assert "nft --" not in RENDER


def test_policy_mutation_would_remove_the_required_deny():
    mutated = POLICY.replace("tcp dport 9934 drop", "", 1)
    assert "tcp dport 9934 drop" in POLICY
    assert "tcp dport 9934 drop" not in mutated


def test_finance_api_port_is_reachable_only_by_nginx_www_data():
    """B11 F1: only nginx (www-data) serves the public PSD2 callback to 127.0.0.1:9935."""
    accept = "ip daddr 127.0.0.1 tcp dport 9935 meta skuid $WWW_DATA_UID accept"
    drop = "ip daddr 127.0.0.1 tcp dport 9935 drop"
    assert accept in POLICY and drop in POLICY
    assert POLICY.index(accept) < POLICY.index(drop)
    assert "define WWW_DATA_UID = __WWW_DATA_UID__" in POLICY


def test_render_step_resolves_the_numeric_www_data_uid():
    assert "id -u www-data" in RENDER
    assert "__WWW_DATA_UID__" in RENDER


BOOT_UNIT = (ROOT / "episteck-gateway-nft.service").read_text(encoding="utf-8")


def test_boot_unit_loads_only_the_dedicated_table_before_the_gateway():
    """The table must survive a reboot, without ever flushing ufw's ruleset."""
    assert "ExecStart=/usr/sbin/nft -f /etc/episteck/nft/episteck-gateway.nft" in BOOT_UNIT
    assert "Before=network-pre.target shutdown.target episteck-mcp-gateway.service" in BOOT_UNIT
    assert "WantedBy=multi-user.target" in BOOT_UNIT
    assert "Type=oneshot" in BOOT_UNIT and "RemainAfterExit=yes" in BOOT_UNIT
    assert "flush" not in BOOT_UNIT.replace("never flushes", "")


def test_finance_mcp_port_is_reachable_only_by_the_gateway_uid():
    accept = "ip daddr 127.0.0.1 tcp dport { 9931, 9932, 9936, 9939 } meta skuid $GATEWAY_UID accept"
    drop = "ip daddr 127.0.0.1 tcp dport { 9931, 9932, 9936, 9939 } drop"
    assert POLICY.index(accept) < POLICY.index(drop)


def test_ana_port_is_reachable_only_by_ana_uid():
    accept = "ip daddr 127.0.0.1 tcp dport 9937 meta skuid $ANA_UID accept"
    drop = "ip daddr 127.0.0.1 tcp dport 9937 drop"
    assert accept in POLICY and drop in POLICY
    assert POLICY.index(accept) < POLICY.index(drop)
    assert "define ANA_UID = __HOME_AGENT_ANA_UID__" in POLICY


def test_owner_and_ana_never_cross():
    for line in POLICY.splitlines():
        if "accept" not in line:
            continue
        if "dport 9934" in line:
            assert "$ANA_UID" not in line
        if "dport 9937" in line:
            assert "$HERMES_UID" not in line


def test_render_step_resolves_the_numeric_ana_uid():
    assert "id -u home-agent-ana" in RENDER
    assert "__HOME_AGENT_ANA_UID__" in RENDER
    assert "ana_uid" in RENDER and "not numeric" in RENDER


def test_render_step_refuses_an_ana_uid_that_collides_with_a_reserved_uid():
    """Ana's uid must never be root, Hermes (1003), the gateway or www-data."""
    assert 'case "$ana_uid" in' in RENDER
    assert '0|1003|"$gateway_uid"|"$www_data_uid")' in RENDER
    assert "home-agent-ana uid collides with a reserved uid" in RENDER
    # The collision check runs after the numeric checks and before anything is rendered.
    numeric = RENDER.index("not numeric")
    collision = RENDER.index("home-agent-ana uid collides with a reserved uid")
    assert numeric < collision < RENDER.index("sed ")


def test_health_mcp_port_is_reachable_only_by_the_gateway_uid():
    rules = [line.strip() for line in POLICY.splitlines() if "9939" in line]
    assert len(rules) == 2
    accept, drop = rules
    assert accept.endswith("meta skuid $GATEWAY_UID accept")
    assert drop.endswith("drop") and "skuid" not in drop


# Every statement of the table, in order. nftables takes the first verdict in the chain, so
# an added, removed or reordered line can open a port while each expected rule is still there.
EXPECTED_TABLE = [
    "table inet episteck_gateway {",
    "chain output {",
    "type filter hook output priority 0; policy accept;",
    "ip daddr 127.0.0.1 tcp dport 9934 meta skuid $HERMES_UID accept",
    "ip daddr 127.0.0.1 tcp dport 9934 drop",
    "ip daddr 127.0.0.1 tcp dport 9937 meta skuid $ANA_UID accept",
    "ip daddr 127.0.0.1 tcp dport 9937 drop",
    "ip daddr 127.0.0.1 tcp dport { 9931, 9932, 9936, 9939 } meta skuid $GATEWAY_UID accept",
    "ip daddr 127.0.0.1 tcp dport { 9931, 9932, 9936, 9939 } drop",
    "ip daddr 127.0.0.1 tcp dport 9935 meta skuid $WWW_DATA_UID accept",
    "ip daddr 127.0.0.1 tcp dport 9935 drop",
    "ip daddr 127.0.0.1 tcp dport 9941 meta skuid $HOME_HUB_UID accept",
    "ip daddr 127.0.0.1 tcp dport 9941 drop",
    "}",
    "}",
]


def _statements(text):
    """The policy without comments and blank lines, whitespace normalised."""
    lines = (" ".join(line.split("#", 1)[0].split()) for line in text.splitlines())
    return [line for line in lines if line]


def test_only_the_hub_reaches_9941():
    statements = _statements(POLICY)
    assert "define HOME_HUB_UID = __SVC_HOME_HUB_UID__" in statements
    assert statements[statements.index(EXPECTED_TABLE[0]):] == EXPECTED_TABLE


def _bash():
    """Git for Windows bash on Windows (System32 bash.exe is WSL and cannot see C:/ paths)."""
    if sys.platform != "win32":
        return shutil.which("sh")
    git = shutil.which("git")
    if git:
        # git.exe sits in <git>/cmd or <git>/mingw64/bin, depending on the calling shell.
        for root in Path(git).resolve().parents[1:3]:
            for rel in ("bin/bash.exe", "usr/bin/bash.exe"):
                if (root / rel).is_file():
                    return str(root / rel)
    return None


UIDS = {"svc-home-gateway": "991", "www-data": "33", "home-agent-ana": "992", "svc-home-hub": "993"}


def _render(tmp_path, **overrides):
    """Run render-nft.sh with a fake ``id``: a shell function shadows the command."""
    shell = _bash()
    if shell is None:
        pytest.skip("no POSIX shell found")
    uids = UIDS | {name.replace("_", "-"): value for name, value in overrides.items()}
    arms = " ".join(f"{name}) echo '{uid}' ;;" for name, uid in uids.items())
    out = tmp_path / "rendered.nft"
    code = (f'id() {{ case "$2" in {arms} *) return 1 ;; esac; }}\n'
            f"set -- deploy/gateway/episteck-gateway.nft '{out.as_posix()}'\n"
            ". ./deploy/gateway/render-nft.sh\n")
    result = subprocess.run([shell, "-c", code], cwd=ROOT.parents[1], capture_output=True, text=True)
    return result, out


def test_render_writes_the_hub_uid(tmp_path):
    result, out = _render(tmp_path)
    assert result.returncode == 0, result.stderr
    rendered = out.read_text(encoding="utf-8")
    assert "define HOME_HUB_UID = 993" in rendered
    assert "__" not in rendered
    assert "svc-home-hub uid=993" in result.stderr


@pytest.mark.parametrize("uid", ["0", "1003", "991", "33", "992", "", "not-a-number"])
def test_render_refuses_a_reserved_shared_or_invalid_hub_uid(tmp_path, uid):
    result, out = _render(tmp_path, svc_home_hub=uid)
    assert result.returncode == 2, result.stderr
    assert not out.exists()
