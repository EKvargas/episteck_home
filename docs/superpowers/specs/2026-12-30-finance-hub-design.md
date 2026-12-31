# Finance in the Hub: design

Date: 2026-12-30. Status: approved by the owner on 2026-12-30, with pots added.
This repository is public: every example here is synthetic. No real name, amount, rate or
relationship may enter code, tests, fixtures, screenshots or docs.

## Why

The owner records family currency exchanges and asks money questions by chat, and that works.
But there is no place to look. Decided with the owner: one private page that answers, in a
quick check:

1. How much do I have?
2. Who owes me, and whom do I owe, because of the exchanges?
3. How much did I spend in a period I pick?

**Goals:** answered in seconds on a phone; little scrolling; the same figures as the chat.
**Non-goals:** entering or changing data on the page; spending by category; upcoming bills;
other people's finances; investment analysis.
**Anti-goals:** a confident wrong number (an unrecorded repayment shown as a debt, money held
for someone else counted as the owner's); a figure that disagrees with the chat; a wider
path into the Finance service than the page needs.

## Approaches

| Approach | Trade-off |
|---|---|
| **A. Page in the Hub, read live (picked by the owner)** | Existing login and look, always current. Needs a new path from the Hub to Finance |
| B. Summary image by Telegram | Less work. No period choice, goes stale |

## What the owner approved

Five tabs, Spanish copy, the Hub's visual system (`apps/home-hub/DESIGN.md`).

| Tab | Content |
|---|---|
| **Resumen** | What you have; owed to you / you owe; spent and left this month; open items. Each of the first three cards opens its tab. Fits one phone screen |
| **Deudas** (was Cambios) | Owed to you per person with the age of the debt; what you owe the exchange partner; other debts in both directions; your rate against the parallel market rate per exchange |
| **Potes** | Money you hold for family: each pot's balance, where it is, and its latest moves |
| **Gastos** | Este mes / Mes pasado / 3 meses; total, income, what was left; family help kept apart; pace chart; family help per person this year |
| **Cuentas** | Total, trend (1 mes / Todo), each account in its own currency with the age of its balance |

## Step 0: make the data right first

The page is not shown to the owner as finished until this is done. Items 1, 2 and 5 use existing
runbooks; the last part of item 5 needs the new Finance code of plan 1.

1. Deploy the merged movements and summary code (`docs/runbooks/finance-movements.md`).
2. Turn on `watch-account` for the accounts that receive family payments
   (`finance-i2-exchanges.md`, step 7). It was never run, so no repayment has been detected.
3. Past repayments. The owner checked the debts per person on 2026-12-30 and they are right, so
   nothing is recovered from before. A repayment missed later is told in the chat.
4. The owner states the held fund's balance (the open `REVIEW_OPENING` item) and which account
   holds it (`settles_to`, not set today).
5. The owner reconnects the bank whose sync is failing.
   After the Finance deploy, the owner enters the other debts and moves the unpaid exchange that
   is being kept for family into its pot.
6. The owner compares the debts per person with what they know. **Gate:** the page ships only
   after a yes here.

## How it works

```
Browser -> Hub server -> BFF (mints a one-call token for svc-finance)
                      -> nginx 127.0.0.1:9941, GET /dashboard only -> finance-api :9935
finance-sync (twice a day) -> banks, ECB rates, parallel rate -> SQLite
```

### One read: `GET /dashboard`

A delegation serves one call, so the page makes one call. Finance builds the whole payload
under one authorization, with the same owner-only rule as `/summary`. Tabs and periods switch
in the browser without another request. It reuses the existing functions (overview,
receivables view, exchanges, movement interpretation, help items); it does not recompute
their rules. Amounts travel as minor units plus formatted text, as today.

| Block | Rules |
|---|---|
| `have` | EUR total at the latest ECB rate, marked approximate; accounts in their own currency with status and date; the held fund |
| `history` | One point per day: the last known balance of each account, converted at that day's ECB rate. Starts on the first day every account has a balance. A point is incomplete when a carried balance is older than that account's freshness limit |
| `debts` | One row per person and direction, per currency: the total, split into exchanges (oldest unpaid date, number of exchanges) and each live debt outside them (what is left, optional monthly payment and end date). What is owed to the partner is in USD, with an approximate EUR value |
| `pots` | Each active fund: balance or "unknown", where it is held, its last 10 moves |
| `rates` | Last 12 live exchanges: date, VES per USD, the parallel rate, difference in percent |
| `spending` | This calendar month and the two before: own spending, family help, income, daily cumulative totals, and the existing `incomplete_reasons` |
| `help_year` | Per person since 1 January, or since history starts, with that date |
| `open_items` | Pending questions and connection problems |

Money rules:

- **Currencies:** original amounts are never added across currencies. An approximate EUR total
  may be shown, always marked `≈`. VES is never valued.
- **Spending conversion:** the ECB rate of the movement's day, or the last one before it. Load
  the ECB 90-day file once, so the months shown have rates.
- **Money held for others** (the fund, or a person's credit balance): subtracted from the total
  only when its balance is known **and** it sits in a connected account. Cash abroad was never
  in the total, so it is not subtracted. If the balance or the place is unknown, the total
  includes it and says so. Every subtraction is listed in Cuentas.
- **The trend** uses the same rule. The held amount on a past day is today's amount minus the
  recorded flows since that day, so stating the balance now does not look like a loss. Before
  the first recorded flow it is assumed unchanged.
- **Debts, in either direction, are not part of "what you have".**
- **Pending items** must be read without `bind_shown`: opening the page must not change what a
  chat answer refers to. The page shows the question and its `P<n>` code, never the options.

### Other debts (added by the owner, 2026-12-30)

Money that has nothing to do with the exchanges, in **both directions**: what the owner owes (a
loan, a person) and what someone owes the owner or holds for them.

- **Kept apart from the exchange ledger.** A negative starting balance there means "money of
  theirs that you hold", which is a different thing and would be subtracted from the total.
- New append-only tables: `other_debt` (who, direction, starting amount, currency, date, optional monthly
  payment and end date, note) and `other_debt_entry` (payment, increase, correction). What is
  left is computed, never typed over.
- Recorded by chat with the existing propose-and-confirm flow: add a debt, record a payment,
  correct, close. New tools, REST reads and a skill section. The first debts are entered this
  way after the deploy; their data never enters the repository.
- A debt can name the bank payments that created it. Those payments then stop counting as the
  owner's spending, because the money is expected back. The owner confirms each link; nothing is
  linked by itself in this version. A repayment is told in the chat ("pagué X", "X me pagó") and may
  name its bank movement too, so that it stops counting as income or spending.
- A debt agreed in USD but handed over in VES keeps the USD amount as the debt and the VES
  amount and rate as a note. VES is never converted by the service.
- **On the page:** one row per person in Deudas, adding that person's exchange and other debt in
  the same currency, with the split underneath. A debt in each direction is shown as two figures,
  never netted silently; Resumen shows "Te deben" and "Tú debes",
  each split into exchanges and other debts, per currency. "What you have" does not subtract them, and says so.

### Pots (added by the owner, 2026-12-30)

A pot is money the owner keeps on purpose for family, who use it over time. The ledger already
has this: a counterparty of kind `FUND`. Three things are missing.

- **Keep an exchange in a pot.** Instead of paying the partner in EUR, the owner keeps the money
  for them. A confirmed command closes the exchange into a pot, which may be created in the same
  step. The exchange is then neither open nor paid: it is no longer owed to the partner, it is not
  offered to later payments, and it raises no "was this paid?" question. The money shows once, in
  the pot. Refused while a line of the exchange is a debt in EUR, because that debt is only fixed
  by an EUR payment. It can be undone.
- **Take money out of a pot** without an exchange (a transfer, a purchase, cash). A confirmed
  command, in the pot's currency, optionally tied to the bank payment. A tied payment is not the
  owner's spending. Using a pot as the payer of an exchange line works today and stays.
- **The owner's part of an exchange kept in a pot** still counts as spending or family help, in USD,
  on the day it was kept. Today only exchanges paid in EUR count.
- A pot may go below zero: the owner is advancing money. The page says so in words.
- A pot created this way starts at zero and known. An older fund stays "unknown" until stated.
- In the page a pot is never also a debt.

**Family help default.** An exchange line of the owner's with no name counts as help for the
person the owner set as default (decided 2026-11-21). Today the code counts it as the owner's
own spending. Fix it in the shared help function, driven by a setting, so page and chat change
together. A line whose note is one of the owner's words ("yo", "mío") stays own spending. In the per-person list, a
note that names no known person is grouped under "Otros".

**Page and chat.** Balances per account, debts, exchanges and spending per currency are identical.
The page adds two figures the chat does not give today: the approximate EUR total without other
people's money, and approximate EUR spending. Both are marked `≈`, and the original amounts sit
beside them. The Olin skill gets a short section so it can explain these two figures; it still
never adds currencies itself.

### Parallel rate

- Source: DolarApi (`ve.dolarapi.com`, public, no key), daily USD parallel history. The
  request carries nothing about the owner.
- New table `market_rate(date, currency, source, rate)`; adds only. Filled in the sync after
  ECB, and backfilled from the first exchange.
- A failure is logged and never fails the bank sync. Refuse a value that is not positive, or
  that moves more than 30 % from the previous stored day.
- Compared with the quote of the delivery day, or up to 3 days before it. Otherwise the
  exchange shows "sin referencia".
- The page names the source and says it is a reference, not an offer.
- It is never used to value money.

### The path to Finance

Today only nginx may reach `:9935` (B11 finding F1), and that API also has write routes.
Opening it to the Hub would expose them. Instead:

- nginx listens on `127.0.0.1:9941` and serves only `GET /dashboard`. Everything else is 404.
- nft: only the `svc-home-hub` uid may connect to `:9941`.
- Hub container: add `-T,9941` and `HOME_HUB_FINANCE_BASE_URL=http://127.0.0.1:9941`.
- Check that 9941 is free on the node before using it.
- Record this in an ADR that extends ADR-0015.

### The Hub page

- Route `/finance`; the tab is in the URL (`?tab=deudas`) so back and reload work.
- Server-only loader modelled on the nutrition loaders, with a finance audience. `no-store`;
  nothing in localStorage; no amounts in logs.
- Always the signed-in person's own finances. It ignores the person switcher.
- The menu entry appears only for person ids in `HOME_HUB_FINANCE_PERSON_IDS` (server side).
  This is display only. Finance still decides access; anyone else who opens the URL sees
  "Sin acceso".
- In the phone's bottom bar it is a sixth item for those people. Nothing is removed. Check that
  six labels fit at 360 px. The five page tabs were checked at 360 px in the mockup.

### States

| State | Shown |
|---|---|
| Loading | Skeleton cards |
| Finance down, or session expired | The Hub's existing messages, with retry |
| Account out of date | Last balance with its date, in caution colour |
| Month incomplete | One plain sentence with the reason |
| No debts | "Nadie te debe nada" |
| No previous month | The pace line without the comparison |

### Charts

Inline SVG, no chart library. Terracotta (accent) and blue pass the colour-blind and contrast
checks on the light card. Add chart tokens for all six themes and validate each one. Two
series always have a legend, a value appears on tap, and each chart has a text alternative.

- **Trend:** one line.
- **Rate:** your rate and the parallel rate, with the average difference as a sentence above.
- **Pace:** for one month, its cumulative line against the month before, compared up to the
  same day. For 3 meses, stacked bars per month (own spending, family help).
- A debt older than 14 days uses the caution colour and always shows its age in words.

## Checks

- **Finance:** tests for every money rule above, for "opening the page does not bind pending
  items", and for refusal of a non-owner. Original-currency figures in
  `/dashboard` equal those of `/overview`, `/receivables` and `/summary` on the same data. Run on Python 3.11 with the
  lock file.
- **Path:** from the node, the Hub user gets `/dashboard`; other users are refused; `POST` and
  other routes return 404 on 9941.
- **Hub:** contract, loader and end-to-end tests with synthetic fixtures; screenshots at phone
  and desktop width in all six themes.
- **Owner:** compares the page with the chat, and Resumen fits their phone.

## Order of work

1. Finance ledger: pots, other debts, family help default. Deployed with step 0, so the owner
enters the data by chat while the page is built. 2. Finance read: rates and `/dashboard`.
3. The path and the page. 4. Deploy and owner check. Each is its own PR. Deploys
need the owner's go-ahead.

Rollback: remove the menu setting and the Hub returns to its previous image; the new tables are
additive and the previous Finance image ignores them. That image would show an exchange kept in a
pot as owed again, so before going back the owner is told.

## Left to the builder

Module layout, exact JSON names, SVG details, skeletons and nginx file placement.
