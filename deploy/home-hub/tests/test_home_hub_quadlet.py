from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
QUADLET = (ROOT / 'svc-home-hub.container').read_text(encoding='utf-8')


def _network_value() -> str:
    lines = [line for line in QUADLET.splitlines() if line.startswith('Network=')]
    assert len(lines) == 1
    return lines[0].removeprefix('Network=')


def test_hub_quadlet_publishes_only_loopback_and_forwards_exactly_four_ports():
    assert QUADLET.count('PublishPort=') == 1
    assert 'PublishPort=127.0.0.1:9940:3000' in QUADLET
    network = _network_value()
    assert network.startswith('pasta:')
    options = network.removeprefix('pasta:').split(',')
    forwarded = {options[i + 1] for i, option in enumerate(options) if option == '-T'}
    assert forwarded == {'9933', '9930', '9941', '9938'}
    assert options.count('-T') == len(forwarded)
    assert len(options) == 2 * len(forwarded)
    assert 'Network=host' not in QUADLET
    assert '--map-gw' not in QUADLET


def test_hub_quadlet_is_live_and_does_not_embed_upstream_secrets():
    assert 'HOME_HUB_DATA_MODE=LIVE' in QUADLET
    assert 'HOME_HUB_BFF_BASE_URL=http://127.0.0.1:9933' in QUADLET
    assert 'HOME_HUB_NUTRITION_BASE_URL=http://127.0.0.1:9930' in QUADLET
    assert 'HOME_HUB_HEALTH_BASE_URL=http://127.0.0.1:9938' in QUADLET
    assert 'HOME_HUB_PUBLIC_ORIGIN=https://bff.home.episteck.com' in QUADLET
    assert 'Environment=HOME_HUB_FINANCE_BASE_URL=http://127.0.0.1:9941' in QUADLET
    assert 'HOME_HUB_FINANCE_PERSON_IDS' not in QUADLET
    assert 'TOKEN=' not in QUADLET
    assert 'SECRET=' not in QUADLET


def test_hub_quadlet_definition_is_not_activated_by_repo_files():
    assert 'systemctl --user start svc-home-hub' not in QUADLET
    assert 'WantedBy=default.target' in QUADLET


def test_deployment_runbook_contains_unrun_live_isolation_proofs():
    runbook = (ROOT / 'README.md').read_text(encoding='utf-8')
    assert 'VERIFY LIVE gate' in runbook
    gate = runbook.split('## Pre-rollout VERIFY LIVE gate', 1)[1].split('\n## ', 1)[0]
    networks = [word for word in gate.split() if word.startswith('pasta:')]
    assert networks and set(networks) == {_network_value()} == {'pasta:-T,9933,-T,9930,-T,9941,-T,9938'}
    assert '[9931,9932,9934,9935,9939]' in gate
    assert '127.0.0.1:9930/health' in gate
    assert '127.0.0.1:9938/health' in gate
    assert '127.0.0.1:9941/dashboard' in gate
    assert 'HOME_HUB_FINANCE_PERSON_IDS' in runbook
    assert 'HOST_PUBLIC_IP:9940' in runbook


def test_home_hub_dockerfile_builds_standalone_with_build_dependencies_only():
    dockerfile = (ROOT.parent.parent / 'apps' / 'home-hub' / 'Dockerfile').read_text(encoding='utf-8')
    assert 'AS deps' in dockerfile
    assert 'AS builder' in dockerfile
    assert 'AS runner' in dockerfile
    assert 'npm ci --include=dev' in dockerfile
    assert 'RUN npm run build' in dockerfile
    assert '/.next/standalone ./' in dockerfile
    assert '/.next/static ./.next/static' in dockerfile
    assert 'USER node' in dockerfile
    assert 'CMD ["node", "--experimental-strip-types", "prelisten.mjs"]' in dockerfile
    assert 'ARG HOME_HUB_NUTRITION_BASE_URL=http://127.0.0.1:9930' in dockerfile
    assert 'HOME_HUB_NUTRITION_BASE_URL=${HOME_HUB_NUTRITION_BASE_URL}' in dockerfile
    assert 'ARG HOME_HUB_HEALTH_BASE_URL=http://127.0.0.1:9938' in dockerfile
    assert 'HOME_HUB_HEALTH_BASE_URL=${HOME_HUB_HEALTH_BASE_URL}' in dockerfile
    assert 'TOKEN=' not in dockerfile
    assert 'SECRET=' not in dockerfile


def test_docker_build_workdir_is_owned_before_switching_to_node():
    dockerfile = (ROOT.parent.parent / 'apps' / 'home-hub' / 'Dockerfile').read_text(encoding='utf-8')
    deps, builder_and_runner = dockerfile.split('FROM deps AS builder', 1)
    builder, runner = builder_and_runner.split('FROM node:22-bookworm-slim AS runner', 1)
    before_node, after_node = deps.split('USER node', 1)
    assert (
        'chown node:node /srv/home-hub' in before_node
        or 'install -d -o node -g node /srv/home-hub' in before_node
    )
    assert 'RUN npm ci --include=dev' in after_node
    assert 'RUN npm run build' in builder
    assert 'USER root' not in builder
    assert runner.index('USER node') < runner.index('CMD [')
    assert 'COPY --from=builder --chown=node:node' in runner
    assert 'npm ci' not in runner and 'npm install' not in runner
    assert 'chmod 777' not in dockerfile


def test_docker_context_excludes_local_credentials():
    patterns = set(
        line.strip()
        for line in (ROOT.parent.parent / 'apps' / 'home-hub' / '.dockerignore').read_text(encoding='utf-8').splitlines()
        if line.strip() and not line.startswith('#')
    )
    for pattern in (
        '.env', '.env.*', '**/.env', '**/.env.*',
        '.npmrc', '**/.npmrc',
        '*.pem', '*.key', '*.p12', '*.pfx',
        '**/*private*key*', '**/*credentials*',
        '**/id_rsa*', '**/id_ed25519*', '**/id_ecdsa*', '**/id_dsa*',
    ):
        assert pattern in patterns


def test_nginx_app_routes_preserve_upstream_csp_and_inherited_security_headers():
    nginx = (ROOT.parent / 'home-bff' / 'nginx-home-bff.conf').read_text(encoding='utf-8')
    assert 'add_header X-Content-Type-Options "nosniff" always;' in nginx
    assert 'add_header X-Frame-Options "DENY" always;' in nginx
    assert 'add_header Referrer-Policy "no-referrer" always;' in nginx
    assert 'proxy_hide_header Content-Security-Policy' not in nginx
    for route in ('location = /app {', 'location ^~ /app/ {'):
        location = nginx.split(route, 1)[1].split('\n    }', 1)[0]
        assert 'add_header ' not in location


def test_nginx_stops_big_bodies_before_the_hub_holds_them():
    # Next reads a whole body into memory before the Hub can check it.
    nginx = (ROOT.parent / 'home-bff' / 'nginx-home-bff.conf').read_text(encoding='utf-8')
    for route in ('location = /app {', 'location ^~ /app/ {'):
        location = nginx.split(route, 1)[1].split('\n    }', 1)[0]
        assert '\n        client_max_body_size 128k;\n' in location
