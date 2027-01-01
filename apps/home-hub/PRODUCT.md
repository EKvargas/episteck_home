# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- Members of one household, each with their own login and their own data. The Hub is used mostly on phones, often from an iPhone Home Screen web app.
- Nutrition pages serve first a pregnant household member who checks daily on her phone that she and the baby are getting what they need. Confirmed by the owner, 2026-11-24.
- Other members use the same pages with their own targets (for example an adult with sport and performance goals). Their needs must fit the same design, not lead it.
- A member may see another member's data only through a consent grant in Home. Without one, the other person's data never appears.

## Product Purpose

Olin (Episteck Home) is a household's personal and family OS. Nutrition exists to find patterns in food, exercise and health so the household does not have to work them out by hand. The Hub shows what each person's agent has recorded and computed: the profile and daily targets, today against those targets, and several days side by side.

Success for the nutrition pages: in the first seconds she knows whether she is on track today (energy, protein, fiber, free sugars). Below that sits a calm weekly status for vitamins and minerals. Detail is there when she asks for it. Confirmed by the owner, 2026-11-24.

## Positioning

In Nutrition, logging happens in conversation with each person's own agent on Telegram. There the app is the read-only mirror of exactly what that agent reads, with the same numbers from the same Nutrition service, so the chat and the screen never disagree. Targets and food data name their sources (DGE/D-A-CH, EFSA, USDA, BLS, Open Food Facts).

## Operating Context

- Each person has a personal agent on Telegram. They log meals by chat, and the agent asks for confirmation before saving.
- An evening check-in from the agent ("¿Eso fue todo hoy?") closes the day.
- The diary and the data of the nutrition profile (weight, activity, food) are changed by chat. The app offers copy-to-chat prompts ("Copiar «…»") instead of forms. Which profile a person has is chosen in the app (see Health).
- UI copy is Spanish. Login is the Home session; the Hub is served under `/app`.

## Capabilities and Constraints

- Nutrition is read-only: no forms that change nutrition data. Health has forms (see Health). The one profile of both areas is chosen in Health and also sets the mode of Nutrition.
- Per day, the Nutrition service reports 15 nutrients: energy, protein, fat, carbohydrate, fiber, calcium, iron, folate, vitamin B12, vitamin D, iodine, zinc, selenium, choline and DHA. Free sugars are reported against a daily limit.
- Each nutrient carries:
  - its known total;
  - how many items could not be counted;
  - a completeness status (known, partial or none);
  - its target;
  - a percentage.
- Period views return averages for the same set.
- Every target has a kind that defines "fine":
  - `ABOUT`: near the value (energy, fat);
  - `MIN`: at least the value (protein, fiber, vitamins and minerals);
  - a limit: at most the value (free sugars).
- Pregnancy mode carries a due date and trimester-dependent targets. Profiles are versioned, with history.
- In doctor mode (`DOCTOR`) the doctor sets the goals and Nutrition calculates none. Every page then shows amounts alone: no goal, no percentage and no invitation to complete a profile. A day before that keeps the goals it had, and they are never shown as the goals of now. Hoy starts with the doctor's list, what to avoid first.
- Unknown is never shown as zero. Missing data is never shown as "low".
- Not yet tracked (open decision, planned): dietary supplements, such as a prenatal vitamin. Until they are tracked, food-only totals understate nutrients a supplement covers. Designs must leave room to show "food + supplement" per nutrient.
- Service logs carry counts only; no food text or body values.

## Health (Salud)

Salud shows one person's day of health: pills by moment, what was drunk and passed, pressure, weight, symptoms, blood tests and appointments. It is made for two uses with the same screens: a person whose doctor follows them closely, who keeps the record on a phone alone or with help from the family, and anyone who only wants pills, pressure, tests and appointments in one place.

- **This area has forms.** Unlike Nutrition, a person fills in the day in the app. Nothing is saved without a person's yes. What is entered stays in the memory of the page only, because phones are shared, and leaving asks first. A call is not leaving: nothing asks before it. The end of the session asks nobody: what was not saved is gone, and a screen says so before the login. Whoever comes back without a network finds the page again, with everything entered, once "Reintentar" gets an answer. A read of the day that fails takes nothing away, whatever was wrong with it: the form stays with its entries, and says beside them why, and that a mark of somebody else may be missing. Without the access the form goes, and what was entered waits behind the message until the access is back or somebody leaves.
- **A save never hides what it does not know.** The form says "no se guardó" only when that is sure; a yes without an answer is asked again and saved once. When somebody else saved the day first, it says who and merges nothing.
- **One profile per person, for Nutrición and Salud.** Standard, pregnancy or "Con una enfermedad", chosen on one screen, reviewed, and saved in both with one yes. Olin never picks it, nor an illness or the word for a doctor. A yes changes only what was reviewed: when somebody changed either area meanwhile, the review is made again. After a yes that had no answer or did only a part, all that is said is that nobody knows whether everything was saved, until a save is confirmed, and the form can always be corrected; "Guardado" is said only while both have it. What was chosen stays when a read fails. When the two do not agree, both Perfil screens say it. Whoever may not change it sees what is set and who can. The way there is on the Perfil screen of Nutrición and in Ajustes.
- **The person's profile decides what is shown and asked, never what warns.** Code asks which sections a profile has, never for the name of an illness: that name, the doctor and the limits are data. Someone with nothing set up reads nothing about an illness.
- **A view depends on whose record it is, never on who is looking.** The one exception: somebody who may only look gets no way to fill the day or to choose the profile, and the address of each form says so. The service refuses their write in any case.
- **Phone first, no long scroll.** On a phone of 390 x 740 no Salud screen scrolls. Detail opens in tabs inside the screen, without a request, and the phone's Back button closes it.
- **The app never decides.** It does not set, suggest or default a pill, a dose, a limit or a goal, and it never reassures. Limits come from the person's doctor. The record of the doctor's amount of water does not say whether it is the most or the least to drink, so no screen and no sheet calls it a goal or a limit: each says `según el médico` and the amount.
- **What is on the screen is of now.** It says which day it is about and when it was read. Whoever comes back to the page gets it read again, never the day it showed before. A page is read once at a time, whoever asks for it (`usePageRead`): two reads at a time can make the browser load the document again, and what somebody was writing would be gone. One that fails does the same, also long after somebody gave it up and went on to another page. So the day form reads its day by a request of its own (`useFillDay`), and it opens in a new document while the router still waits for an older page (`router-requests.ts`); whoever goes away before that document is there stops it, or it would take the place of what they write next. In Entender nobody comes back to a new read while a question is open, and with something that is not saved neither its own tab nor "Actualizar" nor a "Reintentar" beside it reads: the line with the time says how old the list is, and the page is read after the save.
- **Missing is said, never 0.** An unmarked pill is "sin marcar", never "no la tomó". The record knows who saved a day, not who gave a pill, so no pill carries a name. A day that was not saved is "sin datos". A read that failed and may hide a warning is said on top.
- **Red means one thing:** call the doctor or emergencies now (`CALL_NOW`, `CALL_DOCTOR`), with the call beside it, on every tab and in every profile. `Evitar` in the list of foods, in Nutrición and in the explanation, is the one fact about a person that is red without a call: a triangle that always has that word beside it. In a form, what is wrong with a field is red too, right under it. One warning is not on every tab: in the day form a "Falta de aire" that is already saved warns on the tab of the symptoms only, because Hoy showed it before the form opened; a new one warns on every tab. A result outside the lab's range alone is not red.
- **The service decides what still asks for a call.** The Hub shows `openLabCalls` as they come, also when a newer result could not be compared, and never works them out again.
- **Entender explains, for whoever's profile has it.** The explanation and the emergency sheet are written in the chat and only read here; the questions for the doctor are written here too, each with a review and a yes. A yes without an answer is never forgotten while the page is open: the same draft is asked again, whatever the page shows meanwhile, and until then no other question is written. A question that somebody else answered first still opens when something was written for it. A theory stands only under "Lo que creemos, sin comprobar", never on a tile or in "En corto". An explanation that does not know a report says so, whether the report is newer or was saved or corrected after it, and its good news stops looking like good news, a food marked `Permitido` too; what warns stays as it is.
- **The emergency sheet is for a stranger in a hurry.** The calls are on top. A fact that nobody wrote down, or that could not be read, is there and says so, because its absence would be taken for "none". No slow list keeps it waiting: the parts of Entender have a time limit, and one that is late says that it could not be read.
- **Three sheets to print, for a family that prefers paper:** the cards of Entender in short, the emergency sheet, and one for the doctor with the last 14 days, the symptoms the family noted, the last four values of each test, the open questions and the ones of the next appointment. They read what the screens read, and whoever may look may print. Every page has the name and the moment it was read, and every page of the emergency sheet has the phones. Paper cannot be opened or read again, so a sheet says what nobody wrote down, what could not be read and what is only in the app. What does not fit on one page goes on on a second one, and each says "Página 1 de 2". The sheet for the doctor has no word of ours that judges: a limit is there when the doctor set one, always, and every result that still asks for a call says so with the words of the app, wherever it stands.
- **What is chosen is in the address:** a day, a week, a test, a card. An address that is wrong, unknown or in the future shows the plain tab.
- Service logs carry fixed category words only: no values, text or person ids.

## Brand Commitments

- Product name Olin (Episteck Home). The app icon is the Episteck ε symbol on oxblood.
- The visual system is recorded in DESIGN.md (six selectable themes over one token vocabulary).

## Evidence on Hand

- Synthetic fixtures only: `test-support/fake-bff.mjs`, `test-support/fake-nutrition.mjs` and `test-support/fake-health.mjs` (with `fake-health-records.mjs`).
- No real household data may be used in design work, screenshots or this repository.

## Product Principles

1. Calm and factual: green when fine, amber when short, grey when data is incomplete, no red alarms. This matters most in pregnancy. Confirmed by the owner, 2026-11-24. The one exception is Health, where red says to call the doctor or emergencies now.
2. Glance first: "am I on track today?" is answered in seconds. Everything else is one step away, not on the first screen.
3. The app mirrors the agent: the same numbers as the chat. In Nutrition every change goes through the chat, but for the profile; in Health a person can also fill in the day in the app.
4. Unknown is not zero: incomplete data is labelled as incomplete, never judged.
5. Each person's data is theirs: nothing about another member appears without consent.
