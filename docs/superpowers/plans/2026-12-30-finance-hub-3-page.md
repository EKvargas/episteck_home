# Finance Hub 3: The Path and the Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A private page in the Hub, `/finance`, with five tabs (Resumen, Deudas, Potes, Gastos, Cuentas) that reads one payload from Finance through a path that can serve nothing else.

**Architecture:**
- nginx on `127.0.0.1:9941` serves only `GET /dashboard`, and nft lets only the Hub's uid reach it. The API port `9935` stays closed to the Hub.
- The Hub server mints one `svc-finance` delegation, makes one GET, validates the payload and renders. Tabs and periods switch in the browser without a request.
- Pure modules (contract, formatting, copy, chart geometry) hold the logic and are unit tested; React components only draw.

**Tech Stack:** nginx, nftables, Podman Quadlet; Next 16.3.5, React 19.2.8, CSS modules, `@phosphor-icons/react`, node test runner, Playwright. No new dependency.

**Spec:** `docs/superpowers/specs/2026-12-30-finance-hub-design.md`, sections "What the owner approved", "The path to Finance", "The Hub page", "States", "Charts".

Requires plan 2 (`…-2-dashboard.md`); its section "The JSON" is the contract. The owner-approved mockup is kept outside the repository; whoever dispatches the work passes its path.

## Global Constraints

- Public repo: synthetic data only in fixtures, tests, screenshots and docs. Labels: `Familiar A`, `Pote P`, `Socio`, `Banco Uno`. Commit identity and trailer as in plan 1.
- Read `apps/home-hub/AGENTS.md`, `apps/home-hub/DESIGN.md` and the matching guide in `node_modules/next/dist/docs/` before writing Hub code.
- Interface copy is Spanish, exactly as written here, with `lang="es"` on the panel.
- No amount, name, id or date in a log line. No `localStorage`. Responses are `no-store`.
- Colours come from `--olin-*` tokens. Text uses text tokens, never a series colour. Terracotta is always "you / this month / your spending"; blue is always "market / the month before / family help".
- Touch targets at least 44 px. Works at 360 px without sideways scrolling, and in all six themes.
- Checks for Hub tasks, from `apps/home-hub`: `npm test`, `npm run lint`, `npx tsc --noEmit` can run at the same time; `npm run build` then `npx playwright test <files>`.

- Ports and numbers shared with the Health work (`feature/health-domain-service`, `feature/health-screens`, not merged on 2026-12-31): Health owns `9938`, `9939` and ADR-0018, so this plan uses `9941` and ADR-0019. The shared mint lives in `src/integration/home/delegation.ts` with the signature Health uses, so either branch can merge first.
- The Playwright servers use fixed local ports (`3322`, `3323`, `9930`, `9941`). Another checkout may be running its own suite: check that they are free, wait if not, and never stop a process you did not start.

## Review Focus

1. Another member of the household opens `/finance` by hand: "Sin acceso", no figure in the HTML, no menu entry. Test in Task 5.
2. The owner has someone else selected in the person switcher: the page still shows the owner's own finances and says so. Test in Task 5.
3. A new field or an unknown open-item kind arrives from a newer Finance: the page still works, with a generic sentence. A missing or wrong field shows the error state, never `NaN`. Test in Task 2.
4. No debts, no pots, no exchanges this month, a single history day: each tab has a sentence instead of an empty box or a broken chart. Test in Task 4.
5. A thousand in Spanish: `3180` must read `3.180`; a negative amount and a zero must read right. Test in Task 3.

## File Structure

| File | Responsibility |
|---|---|
| `deploy/gateway/nginx-finance-dashboard.conf` (new), `episteck-gateway.nft`, `render-nft.sh` | The path |
| `deploy/home-hub/svc-home-hub.container` | `-T,9941`, the base URL |
| `docs/architecture/adr/0019-finance-dashboard-read-path.md` (new) | Why a second listener |
| `src/integration/home/delegation.ts` (new) | The mint, for any audience |
| `src/integration/finance/{finance-contract,finance-loader,finance-format,finance-copy}.ts`, `finance.server.ts` (new) | Data in |
| `src/components/features/finance/chart-geometry.ts`, `LineChart.tsx`, `StackedBars.tsx` (new) | Charts |
| `src/components/features/finance/{FinanceTabs,SummaryTab,DebtsTab,PotsTab,SpendingTab,AccountsTab,FinanceStates}.tsx`, `finance.module.css` (new) | The five tabs and the states |
| `src/app/finance/{page,LiveFinancePanel}.tsx` (new), `layout.tsx`, `AppShell.tsx`, `BottomNav.tsx`, `Sidebar.tsx` | Route and menu |
| `test-support/fake-finance.mjs`, `test-support/finance-fixtures.mjs`, `e2e/finance.spec.ts` (new) | End to end |

---

### Task 1: The path to Finance

**Files:**
- Create: `deploy/gateway/nginx-finance-dashboard.conf`, `docs/architecture/adr/0019-finance-dashboard-read-path.md`
- Modify: `deploy/gateway/episteck-gateway.nft`, `deploy/gateway/render-nft.sh`, `deploy/gateway/README.md`, `deploy/home-hub/svc-home-hub.container`, `deploy/home-hub/README.md`
- Test: `deploy/gateway/tests/test_finance_dashboard_path.py`, `deploy/gateway/tests/test_nft_policy.py`, `deploy/home-hub/tests/test_home_hub_quadlet.py`

**Interfaces:**
- Produces: listener `127.0.0.1:9941`, `GET /dashboard` → `http://127.0.0.1:9935/dashboard`; Quadlet `Network=pasta:-T,9933,-T,9930,-T,9941` and `Environment=HOME_HUB_FINANCE_BASE_URL=http://127.0.0.1:9941`. `HOME_HUB_FINANCE_PERSON_IDS` is **not** in the repo's Quadlet: it lives in a drop-in on the node (Task 6).

- [ ] **Step 1: Write the failing tests**

```python
def test_only_get_dashboard_is_served(conf):
    assert re.findall(r"listen\s+([^;]+);", conf) == ["127.0.0.1:9941"]
    assert re.findall(r"location\s+([^{]+?)\s*\{", conf) == ["= /dashboard", "/"]
    assert re.findall(r"proxy_pass\s+([^;]+);", conf) == ["http://127.0.0.1:9935/dashboard"]
    assert "if ($request_method != GET) { return 404; }" in conf
    assert 'proxy_set_header Cookie "";' in conf and "proxy_cache" not in conf

def test_only_the_hub_reaches_9941(policy):
    assert "define HOME_HUB_UID = __SVC_HOME_HUB_UID__" in policy
    accept = policy.index("dport 9941 meta skuid $HOME_HUB_UID accept")
    assert accept < policy.index("dport 9941 drop")
    assert "9935 meta skuid $WWW_DATA_UID accept" in policy and policy.count("dport 9935") == 2   # unchanged

def test_hub_forwards_exactly_three_ports(quadlet):
    assert forwarded == {"9933", "9930", "9941"}
    assert "HOME_HUB_FINANCE_PERSON_IDS" not in quadlet
```

Also: `render-nft.sh` renders the new uid, and refuses it when it is 0, 1003 or equal to another rendered uid (extend the existing fake-`id` test). Where `nginx` is installed, a loopback test starts the config against a stub upstream: `GET /dashboard` 200; `POST /dashboard`, `GET /`, `GET /overview`, `GET /dashboard/`, `GET /dashboard/../overview` all 404.

- [ ] **Step 2: Run**, from the repo root, `python -m pytest -q deploy/gateway/tests deploy/home-hub/tests` — expected: the new tests fail.
- [ ] **Step 3: Implement** the three config changes. Access log off for this listener; error log at `crit`.
- [ ] **Step 4: Write ADR-0019** (Status, Context, Decision, Consequences, Alternatives): extends ADR-0015; the API also has write routes, so opening `9935` to the Hub was rejected. Add the probe commands for `9941` to both READMEs, in the shape of the F3b probe.
- [ ] **Step 5: Run** the same command — expected: all pass (the nginx test may skip on Windows; say so in the report).
- [ ] **Step 6: Commit** `feat(gateway): read-only path from the Hub to the finance dashboard`

### Task 2: Load and validate the payload

**Files:**
- Create: `src/integration/home/delegation.ts`, `src/integration/finance/finance-contract.ts`, `finance-loader.ts`, `finance.server.ts`, `test-support/finance-fixtures.mjs`
- Modify: `src/integration/nutrition/nutrition-delegation.ts` (its mint becomes a call to the shared one), `src/integration/home/server-config.ts`, `test-support/verify-production-startup-config.mjs`
- Test: `src/integration/home/delegation.test.ts`, `finance-contract.test.ts`, `finance-loader.test.ts`, `src/integration/home/configuration.test.ts`

**Interfaces:**
- Produces:
  - `mintDelegation(o: { audience: 'svc-nutrition' | 'svc-finance'; fetcher: typeof fetch; bffBaseUrl: string; cookieValue: string; timeoutMs?: number }): Promise<{ token: string } | { error: SafeUIErrorCode }>`; `mintNutritionDelegation` keeps its signature
  - `interface FinanceDashboard`: plan 2's JSON in camelCase, amounts in minor units as `number` with their `currency`; the server's formatted text is not kept, the Hub formats
  - `parseFinanceDashboard(body: unknown): FinanceDashboard | null`
  - `loadFinanceDashboard(o: { mode: EnvironmentMode; cookieValue?: string; bffBaseUrl?: string; financeBaseUrl?: string; fetcher: typeof fetch; timeoutMs?: number }): Promise<DataEnvelope<FinanceDashboard>>`
  - `readFinanceDashboard(): Promise<DataEnvelope<FinanceDashboard>>` in `finance.server.ts`
  - `HomeHubServerConfiguration` gains `financeBaseUrl?: string` (same origin rules, but optional) and `financePersonIds: readonly string[]` (comma list, each matching `PERSON_ID`, else a fatal startup error)

Rules: status 401 → `SESSION_INVALID`; 403 → `ACCESS_DENIED`; other or network → `SERVICE_UNAVAILABLE`; a body that fails the contract → `INVALID_RESPONSE`; no base URL, or MOCK mode → `NOT_CONFIGURED` without a request. Unknown extra fields are ignored. Unknown open-item kinds are kept as `kind: 'OTHER'` with their code. Amounts must be safe integers, dates real days.

- [ ] **Step 1: Write the failing tests**

```ts
test('the synthetic payload written by Finance parses', () => {
  // ../../services/finance/tests/fixtures/dashboard.json, the file plan 2 generates
  assert.ok(parseFinanceDashboard(payload));
});
for (const path of ['have.total_eur_minor', 'history.0.eur_minor', 'debts.owed_to_me.0.total_minor', 'spending.0.daily.0.day'])
  test(`${path} missing or of another type is refused`, () => { /* delete it, then "x", then 1.5: null each time */ });
test('extra fields and an unknown open item survive', …);                     // Review Focus 3
test('one mint and one GET, no cookie and no person in the finance call', async () => {
  assert.deepEqual(calls.map((c) => c.url), [
    'http://127.0.0.1:9933/delegation?audience=svc-finance', 'http://127.0.0.1:9941/dashboard']);
  assert.equal(new Headers(calls[1].init?.headers).get('cookie'), null);
});
test('each status maps to its state', …);                                      // table above
test('an audience that is not svc-finance is refused', …);
test('person ids are split, trimmed and validated', …);                        // " PSN-1 ,PSN-2" -> two; "PSN 1" -> throws
```

- [ ] **Step 2: Run** `npm test` — expected: the new files fail.
- [ ] **Step 3: Implement**, following `period-loader.ts` and `period.server.ts`.
- [ ] **Step 4: Run** `npm test`, `npm run test:server-boundary`, `npm run test:startup-config` — expected: all pass; nutrition tests unedited.
- [ ] **Step 5: Commit** `feat(home-hub): load the finance dashboard`

### Task 3: Words, numbers and chart geometry

**Files:**
- Create: `src/integration/finance/finance-format.ts`, `finance-copy.ts`, `src/components/features/finance/chart-geometry.ts`
- Modify: `src/styles/tokens.css`, `src/styles/status-tokens.test.ts`
- Test: `finance-format.test.ts`, `finance-copy.test.ts`, `chart-geometry.test.ts`

**Interfaces:**
- Produces:
  - `amount(minor: number, currency: string): string` → `3.180 $`, `12,50 €`; `approx(eurMinor: number): string` → `≈ 15.081 €`; `signed(minor, currency): string` → `+ 300 $` / `− 90 $`; `shortDay(day: string): string` → `2 dic`; `age(day: string, today: string): string` → `desde hoy`, `desde ayer`, `desde hace 24 días`; `isOld(day, today): boolean` (more than 14 days); `percent(value: string): string` → `0,5 %`
  - `openItemText(item): string`; `heldNote(have): string | null`; `incompleteText(reasons: string[]): string | null`; `paceText(current, previous, today): { lead: string; rest: string } | null`; `rateText(averageDiffPct: string | null): { lead: string; rest: string } | null`
  - `linePoints(values: (number | null)[], box: { width; height; top; right; bottom; left }, opts: { zero: boolean; domain?: [number, number] }): { x: number; y: number | null }[]`; `linePath(points): string`; `nearestIndex(x: number, points): number`; `stackedBars(rows: [number, number][], box, opts: { gap: 2; maxWidth: 64 }): { x; width; lower: { y; height }; upper: { y; height } }[]`
  - tokens `--olin-chart-1`, `--olin-chart-2`

Number rules: `Intl.NumberFormat('es-ES', { useGrouping: 'always' })`, because `es-ES` leaves `3180` ungrouped by default. Cents appear only when they are not zero, except EUR approximations, which are rounded to whole euros. Currency sign after a no-break space: `€`, `$`, otherwise the code.

Copy, exactly:

| Case | Text |
|---|---|
| Held, all subtracted | `Sin contar 1.480 $ que guardas en potes`; with a person's credit among them, `… que guardas para otros`. Zero rows are ignored: with nothing else held there is no note. Two currencies: `1.480 $ y 50 €` |
| Held, `cash_abroad` | `Aparte: 200 $ en efectivo de Pote P` (they are not in the total) |
| Held, `no_rate` | `Incluye 80 GBP de Pote P: no hay tasa para descontarlos` |
| Held, `advanced` | nothing here; Potes shows it |
| Total `null` | `Todavía no hay saldos en euros.` instead of the figure, and no trend |
| Held, some not subtracted | `Incluye dinero de otros: falta decir cuánto hay en Pote P` or `… dónde está Pote P` |
| `EXPLAIN_INCOMING` | `Entraron 310 $ de <sender>. ¿De quién son?` |
| `LINK_FUNDING` | `Pagaste 250 € a tu socio el 14 nov. ¿De qué cambio?` |
| `PREVIOUS_UNPAID` | `¿Ya pagaste el cambio C8?` |
| `REVIEW_OPENING` | pot: `Falta decir cuánto hay en Pote P.`; person: `Falta confirmar el saldo inicial de Familiar A.` |
| `CONFIRM` | `Tienes una propuesta sin confirmar.` |
| `CONNECTION`, `REAUTH_REQUIRED` | `Vuelve a conectar Banco Uno. Sin datos desde el 2 dic.` |
| `CONNECTION`, `FAILING` or `STALE` | `Banco Uno no manda datos desde el 2 dic.` |
| `CONNECTION`, `REAUTH_DUE` | `El permiso de Banco Uno caduca pronto.` |
| `CONNECTION`, `last_success_on: null` | the sentence about the date becomes `Todavía no ha mandado datos.` |
| `debts.to_fix` | `Falta fijar en euros la parte de Familiar A en el cambio C9.` |
| Exchanges with `count: 0` | `saldo inicial` instead of the number of exchanges |
| `place` | `En Banco Uno`; `CASH_ABROAD`: `En efectivo`; `null`: `Falta decir dónde está`, or nothing when the balance is zero |
| A fact that is `null` | the sentence without that part, never `null` or an empty gap |
| `OTHER` | `Olin tiene una pregunta para ti.` |
| Any item with a code, small | `Responde a Olin con P7` |
| `history_starts_late` | `Faltan datos: una cuenta empieza más tarde.` |
| `account_stale` | `Faltan movimientos de una cuenta sin conexión.` |
| `hidden_accounts` | `Hay cuentas que no puedes ver aquí.` |
| `exchanges_without_split` | `Falta saber de qué cambio es un pago a tu socio.` |
| `in_progress` | nothing |
| Pace | lead `250 € menos que en noviembre`, rest `al mismo día`; equal: `Igual que en noviembre` |
| Rate | lead `0,5 % por debajo del paralelo` / `por encima`, rest `en promedio este mes`; under 0,05 %: `Igual que el paralelo` |

Incomplete trend points are common (on real data about half of the days, because banks skip weekends and some syncs): the line stays whole and only gets lighter there, with one sentence under the chart, `Más claro: ese día faltaba el saldo de algún banco.` It is not an error state.

Chart tokens: `#c4643c` / `#3f6fa8` in the light themes, `#d9734a` / `#4f86c6` in `ambient-future` and `premium-hardware`. These pairs passed the colour-blind, lightness and contrast checks on 2026-12-30.

- [ ] **Step 1: Write the failing tests:** one case per row and per format above; plus

```ts
assert.equal(amount(318000, 'USD'), '3.180 $');                    // Review Focus 5
assert.deepEqual([amount(0, 'EUR'), signed(-9000, 'USD'), amount(1250, 'EUR')], ['0 €', '− 90 $', '12,50 €']);
assert.equal(age('2026-12-31', '2027-01-01'), 'desde ayer');
test('pace compares the same day, and a shorter previous month uses its last day', …);
test('pace has no comparison when the previous month has no complete data', …);  // history_starts_late -> null
test('one point, all equal values and null gaps give finite geometry', …);
test('each theme has both chart colours with at least 3:1 on its card', …);      // in status-tokens.test.ts
```

- [ ] **Step 2: Run** `npm test` — expected: fail.
- [ ] **Step 3: Implement.** Use U+00A0 before the sign and U+2212 for minus.
- [ ] **Step 4: Run** `npm test` — expected: all pass.
- [ ] **Step 5: Commit** `feat(home-hub): finance wording, numbers and chart geometry`

### Task 4: The five tabs

**Files:**
- Create: the components and `finance.module.css` of the File Structure
- Test: `src/components/features/finance/finance-view.test.ts` for the pure view helpers placed in `finance-view.ts`

**Interfaces:**
- Consumes: Tasks 2 and 3.
- Produces: `<FinanceTabs data={FinanceDashboard} initialTab={FinanceTab} updatedAt={string} />` (client); `type FinanceTab = 'resumen' | 'deudas' | 'potes' | 'gastos' | 'cuentas'`; `parseTab(value: unknown): FinanceTab` (default `resumen`); `<FinanceState kind="LOADING" | "SESSION" | "UNAVAILABLE" | "DENIED" | "NOT_CONFIGURED" signInHref={string} />`; `finance-view.ts` with `periodView(spending, period: 'this' | 'previous' | 'three')`, `trendRange(history, range: 'month' | 'all')`.

What each tab shows, top to bottom:

| Tab | Content |
|---|---|
| Resumen | Card "Lo que tienes": `≈` total, held note. Card "Deudas": "Te deben" per currency and `N personas`; "Tú debes" per currency. Card "Este mes": "Gastaste", "Te quedaron". The three are buttons to Cuentas, Deudas and Gastos. "Por resolver con Olin": the open items, first 3, then `Ver N más` |
| Deudas | "Te deben" and "Tú debes", one row per person. Sub-line: `1 cambio, desde hace 24 días`; `Aparte, desde hace 39 días`; `420 $ de cambios, 500 $ aparte`; `200 € al mes, hasta dic 2027`. "Tu tasa y el mercado", `Bolívares por dólar en cada cambio`, rate line chart, `Referencia: DolarApi. No es una oferta.` |
| Potes | `Es de tu familia, no tuyo.` and whether it is subtracted. One card per pot: label, `En <place>`, balance, its moves. Balance unknown: `No sé cuánto hay`. Below zero: `Le estás adelantando 50 $` |
| Gastos | `Este mes`, `Mes pasado`, `3 meses`. Total, `Entraron … Te quedaron … Ayuda a la familia …`, pace line and chart, or stacked bars for 3 months. The incomplete sentence. `Los cambios de la familia no cuentan como gasto. La tarjeta de crédito aparece como un solo pago al mes.` "Ayuda a la familia este año" per person with `Desde el 8 oct, cuando empiezan los datos` when it starts late |
| Cuentas | Total, `1 mes`, `Todo`, trend. `En tus cuentas hay ≈ X. De eso, Y son de los potes.` Accounts with own-currency balance and `Hoy`, `Ayer`, or in caution colour `Sin conexión desde el 2 dic`. A sentence for currencies that are not valued. `Tus deudas no se restan aquí.` |

Empty states: `Nadie te debe nada`; `No debes nada`; `No guardas dinero de nadie`; `Todavía no hay cambios para comparar`; `Nada pendiente`; one history day → the figure without a chart; no previous month → pace chart with one line and one legend entry.

Behaviour: tabs follow the WAI-ARIA tabs pattern (arrows, Home, End). Changing tab calls `window.history.pushState` with `?tab=`, keeping other parameters, and makes no request; Back returns to the previous tab. A debt older than 14 days uses the caution colour and always says its age. Charts: value on pointer and on focus with arrow keys, a legend for two series, `role="img"` with a text alternative that lists the values.

- [ ] **Step 1: Write the failing tests** for `finance-view.ts` and `parseTab`: `periodView('three')` adds the three months' integers; `previous` compares with the month before it; `trendRange('month')` returns the last 31 days, or fewer; unknown and array `tab` values give `resumen`.
- [ ] **Step 2: Run** `npm test` — expected: fail.
- [ ] **Step 3: Implement** the helpers, then the components, matching the mockup's layout with Hub cards, tokens and fonts. Icons from phosphor.
- [ ] **Step 4: Run** `npm test`, `npm run lint`, `npx tsc --noEmit` — expected: all pass.
- [ ] **Step 5: Commit** `feat(home-hub): finance tabs and charts`

### Task 5: Route, menu and end-to-end checks

**Files:**
- Create: `src/app/finance/page.tsx`, `src/app/finance/LiveFinancePanel.tsx`, `test-support/fake-finance.mjs`, `e2e/finance.spec.ts`
- Modify: `src/app/layout.tsx`, `AppShell.tsx`, `BottomNav.tsx`, `Sidebar.tsx`, `Navigation.module.css`, `playwright.config.ts`, `test-support/fake-bff.mjs`, `e2e/review-capture.spec.ts`

**Interfaces:**
- Consumes: Tasks 2 to 4.
- Produces: `<AppShell showFinance={boolean}>`, computed in the layout from `financePersonIds.includes(viewer.personId)`; menu entry `Finanzas` (phosphor `Wallet`) between Inicio and Memoria; `/finance` in `liveRoutes`. `fake-finance.mjs` on `127.0.0.1:9941`: `GET /dashboard` picks the scenario from the delegation (`fin-full`, `fin-empty`, `fin-stale`, `fin-denied`, `fin-down`, `fin-bad`), as `fake-nutrition.mjs` does. One log line per render: `finance.dashboard outcome=<READY|SESSION|DENIED|UNAVAILABLE|NOT_CONFIGURED>`.

- [ ] **Step 1: Write the failing tests** in `e2e/finance.spec.ts`:

```ts
test('one mint, one GET; switching tabs and periods makes no request', …);
test('?tab=deudas opens there, Back returns, reload stays', …);
test('someone who is not the owner sees "Sin acceso", no figure in the HTML and no menu entry', …);   // Review Focus 1
test('with another person selected the page says these are your finances', …);  // Review Focus 2: "Estas son tus finanzas, no las de Synthetic Care Context."
test('Resumen: the three cards and the first open item fit in 390 x 844', …);
test('six menu labels fit at 360 px without overlap, and no tab scrolls sideways', …);
test('a stale account and an old debt say so in words', …);
test('down, bad payload and expired session show their message and a way out', …);
test('fin-empty shows every empty sentence and no chart', …);                   // Review Focus 4
test('keyboard: arrows move between tabs and between chart points', …);
test('the response is no-store and the page writes no localStorage key', …);
```

- [ ] **Step 2: Run** `npm run build` then `npx playwright test e2e/finance.spec.ts` — expected: fail (404 on the route).
- [ ] **Step 3: Implement**, following `nutrition/dias/page.tsx` and `LivePeriodPanel.tsx`. The page reads no person parameter. `playwright.config.ts` adds the fake server and the two settings.
- [ ] **Step 4: Capture** each tab at 390 and 1280 px in the six themes with `review-capture.spec.ts`, look at every image, and fix overlaps, cut text and weak contrast before going on.
- [ ] **Step 5: Run** `npm test`, `npm run lint`, `npx tsc --noEmit`, the two verify scripts, then the whole Playwright suite — expected: all pass; nutrition specs unedited, except the menu count if one is asserted.
- [ ] **Step 6: Commit** `feat(home-hub): finance page`

### Task 6: Runbook and rollout

**Files:**
- Create: `docs/runbooks/finance-hub.md`
- Modify: `docs/architecture/STATUS.md`, `docs/architecture/ROADMAP.md`

Each deploy step needs the owner's go-ahead at that moment. Nothing here runs because the plan was approved.

- [ ] **Step 1: Write the runbook** with exact commands, expected output and rollback for each stage:
  1. **Before:** `ss -ltn` shows 9941 free; back up the Finance database; note the running image ids.
  2. **Finance:** build and switch the image with `/dashboard`; the sync fills both rate tables; check `GET /dashboard` as `www-data` without a delegation is 401.
  3. **Path:** nginx config, `nginx -t`, reload; render and check nft, then load. Probes: as `svc-home-hub` 401 on `/dashboard`, 404 on `/overview` and on `POST`; as any other user the connection is refused; `9935` still refuses `svc-home-hub`; the public IP does not answer on 9941.
  4. **Hub:** build, switch image and Quadlet; the drop-in `svc-home-hub.container.d/finance.conf` on the node holds `HOME_HUB_FINANCE_PERSON_IDS`; probe all three ports from inside the container.
  5. **Rollback:** remove the drop-in (menu gone), previous Hub image, remove the nginx file and the nft rule. For Finance see `finance-household.md`.
- [ ] **Step 2: Gate from the spec, step 0, with the owner:** receiving accounts watched, pot balance and place stated, other debts entered, unpaid exchange moved to its pot, failing bank reconnected. The owner says the debts per person are right.
- [ ] **Step 3: Owner check on their phone:** the page equals the chat for balances, debts and this month per currency; Resumen fits; the menu fits. **The page is finished only after their yes.**
- [ ] **Step 4: Record** in STATUS what was deployed (image ids and dates only, no figures). Commit `docs(finance): hub page runbook`.

## Not in this plan

- Entering or changing data on the page, spending by category, upcoming bills, other people's finances.
- Sending the figures anywhere else: no widget, export or notification.
