# Trips in Finance: design

Date: 2027-01-01. Status: approved by the owner on 2027-01-01.
This repository is public: every example here is synthetic.

## Why

The owner sometimes wants to know what a holiday cost in total. Its costs sit in different
months, accounts and currencies, and part of them is the owner's share of family exchanges.

**Goal:** one total per trip, with what it is made of, on the page and in the chat.
**Non-goals:** spending categories in general, budgets, splitting a trip between people,
entering data on the page.
**Anti-goals:** a month's total that changes because something was marked; other people's part
of an exchange counted as a trip cost; a cost counted in two trips.

## Approaches

| Approach | Trade-off |
|---|---|
| **A. The owner marks each cost in the chat (picked by the owner)** | Exact; some typing. Flights bought weeks before fit in |
| B. Everything between two dates | No typing, but rent and other fixed costs at home get in |
| C. Categories for every expense | More than was asked; most card payments carry no text |

## Behaviour

- A trip has a name and a reference `T<n>`. It needs no dates.
- A trip cost is a posted outgoing bank payment that counts as the owner's own spending, or an
  exchange `C<n>`. Each carries a short word from the owner ("Vuelos"); exchanges are always
  "Bolívares". A cost belongs to one trip at most.
- Of an exchange, only the owner's lines without a note count (`exchange_own`). Lines with a note
  for someone stay family help. Other people's parts never count.
- An exchange not paid yet can be marked. Its amount counts once the payment is posted; until
  then the trip says what is missing.
- A cost has the same EUR value as in the spending figures. The months do not change.
- Payments that are already something else (partner payment, transfer, pot, debt, family) are
  refused, and the answer says why.
- Everything is proposed and confirmed like the other commands, and undone with
  `finance_reverse`. Facts are never edited.

## Where

- **Chat:** one tool to mark costs (several at once; creates the trip when asked) and one read
  for a trip's total and costs.
- **Page:** a card "Viajes" in the tab Gastos: the latest trip with its total and its costs grouped
  by word; older trips as one line each. No trip, no card. Three buttons on top of the tab,
  "Meses", "Viajes" and "Familia", show one card at a time, so there is little to scroll (owner's
  choice, 2027-01-02; before, the cards stood one under the other).
- `GET /dashboard` gains `trips`. The Hub accepts an answer without it, so Finance goes first.

## Left to the builder

Table names, tool names, and the wording of refusals, within the existing patterns
(`household_schema`, `household_proposals`, `links`).
