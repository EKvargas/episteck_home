---
name: Olin Home Hub
description: A themeable family app whose six visual worlds share one set of --olin-* tokens; the default is the warm, paper-and-terracotta Warm Household.
colors:
  warm-canvas: "#f5ede4"
  warm-card: "#fffdfa"
  warm-card-hover: "#ffffff"
  warm-border: "#e0d0bf"
  warm-ink: "#2b1f1a"
  warm-ink-muted: "#79675b"
  terracotta: "#c4643c"
  terracotta-border-strong: "#c26941"
  terracotta-deep-text: "#923f1e"
  terracotta-wash: "#fae7db"
  sage: "#57704e"
  status-success: "#2a5d3b"
  status-caution: "#a5640d"
  status-unknown: "#66605b"
  status-progress: "#1f406b"
  status-attention: "#c4643c"
  status-error: "#a83232"
  ambient-canvas: "#02070f"
  ambient-accent: "#5eb2f8"
  ambient-accent-secondary: "#f6ab63"
  hardware-canvas: "#08090b"
  hardware-accent: "#f58e2a"
  editorial-canvas: "#f7f5ed"
  editorial-ink: "#141414"
  editorial-oxblood: "#781c22"
  canvas-canvas: "#fcf9f2"
  canvas-accent: "#2e66f6"
  canvas-accent-secondary: "#0bb579"
  organic-canvas: "#eef4ed"
  organic-accent: "#49714c"
  organic-accent-secondary: "#8f77a5"
typography:
  headline:
    fontFamily: "Fraunces, Plus Jakarta Sans, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: 1.2
  title:
    fontFamily: "var(--olin-font-headline)"
    fontSize: "1.05rem"
    fontWeight: 700
  body:
    fontFamily: "Plus Jakarta Sans, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
  label-mono:
    fontFamily: "Fira Code, monospace"
    fontSize: "0.72rem"
    fontWeight: 600
    letterSpacing: "0.04em"
rounded:
  card-warm: "1.6rem"
  card-ambient: "1.85rem"
  card-hardware: "1.25rem"
  card-editorial: "0.35rem"
  card-canvas: "2.1rem"
  card-organic: "1.85rem"
  pill: "9999px"
spacing:
  space-1: "4px"
  space-2: "8px"
  space-3: "12px"
  space-4: "16px"
  space-6: "24px"
  space-8: "32px"
  space-10: "40px"
  space-12: "48px"
  space-16: "64px"
components:
  card:
    backgroundColor: "{colors.warm-card}"
    textColor: "{colors.warm-ink}"
    rounded: "{rounded.card-warm}"
    padding: "1.5rem"
  card-hover:
    backgroundColor: "{colors.warm-card-hover}"
  badge:
    backgroundColor: "{colors.terracotta-wash}"
    textColor: "{colors.terracotta-deep-text}"
    rounded: "0.375rem"
    padding: "0.375rem 0.75rem"
  button-retry:
    backgroundColor: "{colors.terracotta}"
    textColor: "#ffffff"
    rounded: "8px"
    padding: "0.625rem 1.25rem"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.warm-ink}"
    rounded: "0.5rem"
    height: "44px"
    padding: "0 0.75rem"
  chip-active:
    backgroundColor: "{colors.terracotta-wash}"
    textColor: "{colors.terracotta-deep-text}"
    rounded: "{rounded.pill}"
    padding: "0.35rem 0.75rem"
---

# Design System: Olin Home Hub

Documented from the code on branch `feature/nutrition-ui-redesign`. Everything here exists in the repository today; items marked (inferred) are a reading of the code, not a stated rule. Token source of truth: `apps/home-hub/src/styles/tokens.css`. The frontmatter lists the default theme (Warm Household) in full and one signature accent per other theme; each theme's complete value set is in `tokens.css`.

## Overview

**Creative North Star: "One Home, Six Rooms"** (inferred; the code names no metaphor)

The Hub is a family operating surface. Every screen is written against a fixed vocabulary of `--olin-*` CSS custom properties, and a theme is nothing more than a different set of values for that vocabulary, switched by a `data-olin-theme` attribute on `<html>`. Six themes ship: Warm Household (default), Ambient Future, Nordic Hardware (`premium-hardware`), Editorial Ledger, Family Canvas (`colorful-canvas`) and Organic Calm. The user picks one at Settings > Appearance; the choice is stored in `localStorage` and applied before hydration by `ThemeInitScript`.

Themes go beyond color. The home dashboard resolves a per-theme "slot" component for each region (relationship switcher, today header, schedule, attention tasks, wellbeing/nutrition, physical home, Ask Olin trigger) through `src/components/slots/resolver.ts`. Each theme therefore carries its own markup and CSS module for those seven regions, plus a theme-neutral `default` set. The default theme is warm: parchment canvas, near-white cards, terracotta accent, serif headlines, soft long shadows, very round corners.

The product is used by household members across ordinary home tasks, so the register is calm and domestic rather than clinical or dashboard-like. Copy in the nutrition area is Spanish and speaks in short, direct instructions.

**Key Characteristics:**
- One token vocabulary (`--olin-*`), six value sets, switched by `data-olin-theme`.
- Cards are the only container: bordered, rounded by theme, lifted by a theme-defined shadow.
- Headline font is a theme token; body font is a theme token. Pages never name a font family directly.
- Radius and shadow carry most of each theme's personality (0.35rem and a hard offset shadow vs 2.1rem and a soft one).
- Motion is gentle and always honors `prefers-reduced-motion`.

## Colors

The palette is theme-relative. Always consume a role token, never a hex. Roles are the same in every theme.

### Role tokens (all themes)
- `--olin-bg-canvas` / `--olin-bg-gradient`: page ground. `body` paints `--olin-bg-gradient`, falling back to the canvas color.
- `--olin-ambient-overlay`: a fixed full-viewport radial wash (`.ambient-light-field`, z-index 0, pointer-events none). `none` in Editorial.
- `--olin-surface-card`, `--olin-surface-card-hover`: card fill and its hover fill.
- `--olin-surface-border`, `--olin-surface-border-strong`: resting hairline and the emphasized/hover border.
- `--olin-surface-blur`: backdrop blur on cards and nav (`none` on opaque themes).
- `--olin-text-main`, `--olin-text-muted`: primary and secondary text.
- `--olin-accent`, `--olin-accent-glow`, `--olin-accent-secondary`: the single action/identity color, its glow shadow, and a supporting hue.
- `--olin-badge-bg`, `--olin-badge-text`: tinted label pair; also reused as the track color for meters and skeletons.
- `--olin-status-success` (on track, green), `--olin-status-caution` (short, low, over or past a limit, amber), `--olin-status-unknown` (data incomplete, day not closed, no entries, grey) and `--olin-status-progress` (day still open, neutral blue): the nutrition status language, with no red. `--olin-status-error` (red) is for Salud's call to the doctor (see Health). Also `--olin-status-attention`, and `--olin-kiosk-time-color` for the large clock.

### Default theme: Warm Household
- **Parchment** (#f5ede4) canvas under a 135deg gradient (#e8dacb, #f6eee5 at 45%, #ebdcd0) with a faint terracotta glow at the upper right.
- **Paper White** (#fffdfa) cards, #ffffff on hover; **Sand Line** (#e0d0bf) border; **Terracotta Edge** (#c26941) strong border.
- **Cocoa Ink** (#2b1f1a) text; **Clay Muted** (#79675b) secondary text.
- **Terracotta** (#c4643c) is the accent; **Sage** (#57704e) the secondary. Badge pair is #fae7db on #923f1e.
- Status: success #2a5d3b, caution #a5640d, unknown #66605b, progress #1f406b, attention #c4643c, error #a83232. The four nutrition status colours hold these values in every light theme (Warm, Editorial, Family Canvas, Organic); Ambient Future and Nordic Hardware use the lighter set success #57b476, caution #f4bf7b, unknown #b8b4af, progress #5b8dcf. Error is set per theme: #a83232 (Warm), #ef4444 (Ambient), #f87171 (Hardware), #781c22 (Editorial), #cf3a1a (Family Canvas), #b54545 (Organic).

### Other themes (accent and ground only; full sets in tokens.css)
- **Ambient Future**: night-blue ground (#02070f to #10263f), sky accent #5eb2f8, amber secondary #f6ab63, translucent glass cards with a 28px blur.
- **Nordic Hardware**: graphite (#08090b to #1e2227), amber accent #f58e2a, mint secondary #10d290, 20px blur, inset top highlight.
- **Editorial Ledger**: flat paper #f7f5ed, ink #141414 borders, oxblood accent #781c22, no gradient, no overlay, no glow.
- **Family Canvas**: cream gradient to pale mint, blue accent #2e66f6, green secondary #0bb579, coral strong border #ff5c38.
- **Organic Calm**: sage ground #eef4ed, forest accent #49714c, lilac secondary #8f77a5.

### Named Rules
**The Role Token Rule.** Components read `--olin-*` roles. A hex literal in a component is a bug, because it will not follow the theme. (Observed violation: the Warm slot CSS hard-codes #c4643c, #fae8dc, #fbf7f2 and #ebdcd0 in places, so those slots do not re-theme.)

**The One Accent Rule.** Each theme has one accent. It marks the action, the active state, the focus ring and progress fills. Use `--olin-accent-secondary` sparingly as support, not as a second brand color.

**The Status Words Rule.** Status always carries a word (`bien`, `corto`, `faltan datos`, `sin cerrar`, `en curso`), and shape differs per state in the day dots, so colour never carries meaning alone. Status colours, red included, reach 4.5:1 on the card in every theme, proved by `src/styles/status-tokens.test.ts`.

**The Status Is Not Accent Rule.** Success, attention and error come from `--olin-status-*`, never from the accent, even when a theme's attention color equals its accent (Warm does).

## Typography

**Headline Font:** Fraunces (serif) in Warm Household, Editorial Ledger and Organic Calm; DM Sans in Ambient Future; Outfit in Nordic Hardware; Plus Jakarta Sans in Family Canvas. Delivered by `--olin-font-headline`.
**Body Font:** Plus Jakarta Sans by default (`--ep-font-sans`); DM Sans in Ambient Future and Organic Calm; Outfit in Nordic Hardware. Delivered by `--olin-font-body`.
**Label/Mono Font:** Fira Code (`--ep-font-mono`), used for small uppercase-ish tags, counts, clock and provenance badges.

All five families are loaded with `next/font/google` in `layout.tsx` (`display: swap`) and exposed as `--ep-font-*` variables on `<html>`.

**Character:** A warm serif headline over a friendly geometric sans in the default world; the other worlds swap the pairing wholesale (single-family sans in Ambient and Hardware, serif ledger in Editorial).

### Hierarchy (observed values)
- **Page title** (700, `clamp(1.5rem, 4vw, 2rem)`): `--olin-font-headline`; nutrition page header.
- **Settings title** (600, 2rem, line-height 1.1, letter-spacing -0.04em).
- **Greeting / hero** (700, 1.75rem): slot today headers.
- **Section title** (700, 1.5rem, line-height 1.25): action sections. Card titles in slots are 700 at about 1.05rem.
- **Verdict** (600, 1.25rem, line-height 1.35, letter-spacing -0.01em, `text-wrap: pretty`, body font): the one-line answer at the top of Hoy. Nutrition has no hero number; only the demo calorie ring (`NutritionDemoCluster`) keeps 3.5rem / 700 / -0.04em.
- **Body** (400-600, 1rem): `--olin-font-body`; muted copy 0.875-0.9rem.
- **Label** (600, 0.72-0.75rem, +0.04em tracking, mono): tags and badges; the calorie label is 0.875rem uppercase with 0.05em tracking.

### Named Rules
**The Tabular Time Rule.** Times and quantities use `font-variant-numeric: tabular-nums` (Hoy's amounts and meal times, the Días day numbers and Media column, Perfil's target values) so columns align.

**The Theme Font Rule.** Set `font-family` via `--olin-font-headline`, `--olin-font-body` or `--olin-font-mono`, never a literal family. (Slot CSS sometimes reaches for `--ep-font-mono` directly; prefer the olin alias.)

## Layout

Mobile-first. The shell (`AppShell`) is a flex row: a 240px sidebar (80px collapsed) from 768px up, and a fixed 60px bottom nav below 768px with 60px of bottom padding on the content. Page canvases pad 1.5rem, often 6rem at the bottom to clear the nav. Settings pages center a 900px container with `--ep-space-10` / `--ep-space-6` padding, growing to `--ep-space-16` / `--ep-space-12` at 768px.

Content grids are single column, becoming two equal columns at 768px, with `1.5rem` gaps; hero cards span all columns. The nutrition pages (Hoy, Días, a nutrient, Perfil, ayuda) read as one column at most 42rem wide, left-aligned: the header furniture (title row, profile chip, person switcher, tabs, hairline) and the range pills never run wider than the content under them. Breakpoints in use: 640px (most common), 768px (shell switch), 900px, 1024px, 1600px.

Spacing scale (`--ep-space-*`): 4, 8, 12, 16, 24, 32, 40, 48, 64px. Slot and feature CSS mostly uses rem values (0.5, 0.75, 1, 1.25, 1.5rem) that fall on the same rhythm. Touch targets are at least 44px tall on the nutrition links, buttons and disclosure summaries.

## Elevation & Depth

Depth is theme-defined and comes from one token, `--olin-shadow-elevation`, plus an optional `--olin-surface-blur` for glass.

### Shadow Vocabulary
- **Warm** (`0 10px 30px -5px rgba(78,48,25,0.08), 0 2px 8px rgba(0,0,0,0.02)`): soft, warm-tinted lift.
- **Ambient** (`0 20px 45px -15px rgba(0,5,20,0.7)`): deep, with 28px backdrop blur on translucent cards.
- **Hardware** (`0 16px 40px -8px rgba(0,0,0,0.85), inset 0 1px 0 rgba(255,255,255,0.08)`): heavy with a bevel highlight.
- **Editorial** (`4px 4px 0 #141414`): hard offset, no blur; depth as ink.
- **Canvas** (`0 14px 34px -8px rgba(35,52,90,0.12)`) and **Organic** (`0 12px 28px -5px rgba(34,54,37,0.08)`): soft and cool.
- **Accent glow** (`--olin-accent-glow`): a colored shadow on accent elements; `none` in Editorial.

### Named Rules
**The Token Shadow Rule.** Cards take `box-shadow: var(--olin-shadow-elevation)`. Do not write a bespoke shadow on a card. (Observed exception: the nutrition `.provenanceBadge` uses `0 2px 8px rgba(0,0,0,0.1)` and the calorie ring `0 0 40px rgba(0,0,0,0.05)`.)

**The Glass Only Where Themed Rule.** Pair `backdrop-filter: var(--olin-surface-blur)` with the card fill; on opaque themes the token is `none`, so it costs nothing.

## Shapes

Corner radius is a theme token. Cards use `--olin-card-radius`: 1.6rem (Warm), 1.85rem (Ambient, Organic), 1.25rem (Hardware), 0.35rem (Editorial), 2.1rem (Canvas). Pills and nav items use `--olin-pill-radius`: 1.4rem (Warm), 9999px (Ambient, Canvas, Organic), 0.75rem (Hardware), 0.35rem (Editorial). Inner elements step down: task rows 0.85rem, checkboxes 0.35rem, tags 0.4rem, meters 4px, ghost buttons 0.5rem. Borders are 1px hairlines in `--olin-surface-border`. Nutrition state messages (denied, unavailable, invalid) are plain cards with that hairline; Perfil's error frame recolours it to `--olin-accent`. No nutrition card carries a coloured side border. (Observed outside nutrition: the Memory attention card and some calendar items still use a 4px accent left border; not a pattern to copy.)

Editorial Ledger adds a hand-drawn ink circle (`.ledger-ink-circle`, an irregular 54/46 radius with a 2px accent border) and Nordic Hardware a conic-gradient rotary knob (`.rotary-knob`); both are global utility classes in `globals.css`.

## Components

### Cards / Containers
- **Corner Style:** `var(--olin-card-radius)`.
- **Background:** `--olin-surface-card`; hover raises to `--olin-surface-card-hover` or switches the border to `--olin-surface-border-strong`.
- **Shadow Strategy:** `--olin-shadow-elevation`.
- **Border:** `1px solid var(--olin-surface-border)`.
- **Internal Padding:** 1.25rem to 1.5rem; hero cards 2.5rem 1.5rem.
- Slot cards use `transition: all 0.35s cubic-bezier(0.16, 1, 0.3, 1)`.

### Buttons
- **Primary / retry:** accent fill, white text, 8px radius, 0.625rem 1.25rem padding, weight 500.
- **Ghost / refresh:** transparent, 1px `--olin-surface-border`, 0.5rem radius, 44px min height, weight 600.
- **Focus:** `outline: 2px solid var(--olin-accent); outline-offset: 3px` on `:focus-visible`.
- **Disabled:** opacity 0.6 and `cursor: progress`.

### Chips and switchers
- Relationship switcher: a pill track (`--olin-surface-card`, 1px border, 9999px) holding chips; the active chip is the badge pair (`--olin-badge-bg` fill, `--olin-badge-text` text, weight 600) with a 2px inset ring in `--olin-accent`. The default set recolors only the ring by mode (care for another person: #8b5cf6; family: `--olin-surface-border-strong`). Each theme restyles this region in its own slot.
- Range pills (3 / 7 / 14 días on Días and a nutrient): 44px outlined pills on the card fill. The current one wears the same badge pair over the card fill, weight 700, with the 2px inset accent ring, so it reads at 4.5:1 in every theme (`status-tokens.test.ts`). Never white on the accent.

### Badges / tags
- Mono 0.72-0.75rem, weight 600, `--olin-badge-bg` fill, `--olin-badge-text` text, 1px border, 0.375-0.4rem radius.

### Navigation
- Spanish labels: Inicio, Finanzas (`Wallet` icon), Memoria, Nutrición (`ForkKnife` icon), Salud, Calendario, Ajustes. Finanzas is shown only to an owner (`HOME_HUB_FINANCE_PERSON_IDS`); Calendario is only in the sidebar. So the bottom nav has six entries for an owner and five for everybody else, and the six labels fit at 360px. In the bottom nav the current tab is text-main at weight 700.
- Sidebar items: pill radius, muted text, 0.95rem; hover fills `--olin-surface-card-hover`; active state is card fill, main text, weight 600, elevation shadow and 1px border. Brand motif is a 14px ring in the accent. Mobile bottom nav: 60px, card fill, blur, top hairline, icon over 0.75rem label (with larger text the labels grow until the names fill the bar).
- Page-level links on nutrition: underlined, 600, 44px tall, current page is text-main at 700 with a 3px accent underline (Hoy · Días tabs).
- Disclosures (Hoy's meals, Fuentes and vitamin groups, Perfil's Historial, the ayuda examples): native `<details>` with the marker hidden and a Phosphor `CaretRight` (aria-hidden, muted) that turns 90° when open, on a summary at least 44px tall.

### Meters and progress
- Status bar (`StatusBar`): a 0–150 % track in `--olin-badge-bg`, 8px high, so the target (100 %) sits two thirds along. A tick marks a minimum, a 90–110 % band an "about" target, a heavier cap a limit. The fill takes its tone from the `--olin-status-*` token for the state; its width is a CSS ratio of raw wire decimals (`--bar-value` / `--bar-scale`), never a computed percentage.
- Status dots and legend (Días): one dot per day, shape per state (filled circle bien, rotated diamond for under (corto, bajo), up-triangle for over (por encima, pasado del límite), square unknown, ringed circle en curso, dashed ring sin cerrar, dash Sin registros), with a legend beneath that shows each shape once beside its words ("corto o bajo", "por encima o pasado del límite"). Each dot's accessible name carries its exact word, and the nutrient page's state mark uses the same shapes (`markOf` in `nutrient-status.ts`). The whole row is one link to the nutrient; its tap area is anchored to the row's name cell (not the `<tr>`, which older WebKit cannot position), so it never covers the links around the grid.
- The Media column keeps each value on one line with its unit.
- Other meters and skeletons reuse the badge fill and a 1.2s opacity pulse.

### Health (Salud)
- **Frame** (`SaludTabs`, `app/health/layout.tsx`): one column at most 42rem wide with 1rem sides. A title row with the person's name in an outlined pill that opens the phone's own list, and under the title one small line with the day the screen is about and when it was read (`31 dic, leído 2:05 p. m.`); title and line together are one 44px button that reads again. With every name and every hour it is one line: the name beside it gives way, to two lines and then to `…`, and the phone's list has it whole. When that read never comes, the line begins with `No se actualizó.` and keeps its old time. While something in Entender is not saved a tap reads nothing, and the line says `Guarda o borra lo escrito.`, as `Reintentar` of the strip, of the emergency sheet, of the explanation and of the list of questions does. Only an answer that waits for that list does not hold it: it comes back with the list. Then the tabs Hoy · Días · Exámenes · Citas, and Entender when the person's profile has it. Everything on the canvas is `--olin-text-main`, because muted text fails contrast on the gradient.
- **Density:** 0.375rem between cards and 0.375-0.5rem inside them, so that a full day fits 390 x 740 (`expectFitsPhone` in `e2e/health-support.ts`). All sizes are in rem: larger text makes the page longer, never narrower.
- **Radii:** the theme's `--olin-card-radius`, capped at what a small box can carry (1rem on tiles, 1.25rem on cards); the name pill takes `--olin-pill-radius`.
- **Red** is `--olin-status-error` and stands for `CALL_NOW` and `CALL_DOCTOR`: the banner, the tile and the values of a blood test that asks for a call, and ▲ with `llama al médico` as a status word. Besides them these are red: the triangle of `Evitar` in a list of foods, what is wrong with a field of a form, and in Entender the border, the title and the word of a tile or a card marked `Importante` and parts of some drawings. `UrgentBanner` has a 2.5px red border, one sentence per warning with a filled triangle, and the call as a red button with canvas-coloured text: the label, and under it the phone as somebody wrote it. A phone that cannot be dialed for sure is text, a missing one is said. The banner sits under the tabs on every Salud tab. When the last days could not be read, a strip with a 2px caution border says right there that a warning may be missing, with Reintentar beside it.
- **Inner tabs** (`InnerTabs`): the choice lives in the URL and changes without a request; the first choice is one step in the history, so Back returns to how the screen started. A selected tile wears the badge pair with a 2px accent ring, and its status word takes the badge text color, because status colors fall under 4.5:1 on that fill.
- **Status words:** ✓ `tomada` or its hour (success), ◆ `sin marcar` (caution), ● `ahora` and `toca` (progress), `más tarde` (unknown, no mark). What needs a look has a 2px caution border: what changed in the list of pills stands above the moments, missed pills below the tiles. A sentence about one pill names its moment (`Pastilla c, almuerzo: sin marcar.`) where the day has the same medicine at another one too, in the list or marked outside it; so none says that a medicine left the list, or came into it, while it stands there at another moment. A pill already taken today with another dose says so in caution under its name and never reads `toca`. The open moment of right now has a 2px progress border.
- **Main button:** `--olin-badge-text` fill with `--olin-bg-canvas` text, 3rem high, one per screen, marked `data-main-button`. Somebody who may only look has none, and nothing stands in its place. It sticks above the bottom bar, and what passes under it is blurred. On a screen of less than 17rem, so with text at 200 %, it is where the page ends, because it would lie over the page and over a call; a foot with an urgent call in it sticks at any size. At the smallest of those only the red card does, as the last of the page, and the notes and buttons of that foot flow with the rest. The accent is not its fill: in the default theme neither the canvas nor the main text color reads at 4.5:1 on it.
- **Pressure bars:** one accent bar a day for the last seven days, from the low number to the high one, on the scale of those days; a day without a reading is a small dot. The numbers are in hidden text beside it. A pressure that does not fit its tile goes on after the `/`, never inside a number.
- **A chosen past day** (`DaysPanel`) is Hoy without now: no `ahora`, `toca` or `más tarde`, and its open moment has no progress border. Who saved it stands under its name, and where a meal was noted that day the line ends in a link to the four of them by name, whole; today has only that page there, because the rest of it is Hoy. In the week a day is one row with its date, its pills and, on a line of its own, what asked for a call; `sin datos` is a row in muted text without numbers, never a zero. Breathlessness says `ahora` and offers emergencies for today and yesterday only; an older day asks for the doctor, like a pressure beyond the limit.
- **Screens inside a tab** (one test, one day, another week) are addresses, read again on the way in. `SubHeader` names them, with a 44px link back at its left. Tabs that need no request (Citas · Notas, two units of one test) are `InnerTabs` drawn as segments (`segments.module.css`): one row in a card, the chosen one on the badge pair.
- **Blood tests** (`LabsPanel`): two tiles a row, at most eight and then Otros. The order is calls first, then beyond the doctor's limit, then what the laboratory's range asks to consult (caution), then values outside that range where the doctor's limit counts instead (plain text, `fuera del rango del lab.`), then the order of the contract. A range or a limit is named by who gave it (`Rango del laboratorio`, `límite del médico`), never as normal. A result without a unit says `sin unidad`.
- **Trend chart** (`TrendChart`, `chart-layout.ts`): an SVG drawn on the server for one series, 264 units wide so that a unit is a pixel on a phone. A 2px accent line, 8px points with a ring of the card, no grid, one muted axis. Every value is written beside its point in main text and every date under it, so nothing is behind a tap; the list below is the table. It shows the 12 newest results and any older one that still asks for a call; results of one day with one value are one point. The layout finds a place where no text touches another text or a point, with a thin leader when it has to go further away; without a leader a value is always nearest to its own point. Its work and its width are bounded whatever the data: a value without a place is left out, and the note under the chart says that it is only in the list. The newest value and every open call are always written, if need be in rows over the chart. The doctor's limit is a dashed line with its name. A point that asks for a call is a red triangle, and the limit line is red only then. With larger text the chart keeps its size in rem and scrolls inside its own box, newest value first.
- **The day form** (`FillForm`, `FillReview`): inner tabs as segments for the parts of the day, and in the sticky foot the next tab as an outlined button beside the main one, `Revisar`. Whose day it is stands under the title when it is not the reader's own, with the date in a pill that opens the phone's list. On the first tab a small line says who saved the day last, and when; a saved pill says only `ya tomada 8:05`. Pills that are marked together share one `¿A qué hora?`, and a pill that was saved as taken has its own. What nobody entered is a word or `—`, never 0. Answers are outlined 44px buttons with the word on them; a chosen one wears the badge pair, `Tomada` is filled in success and `No tomó` in unknown, each with its mark, and marking one moves nothing under the finger. What went wrong is a card with a 2px caution border right over the buttons, also a read of the day that failed, with why it failed in the words that a tab has for it and `Reintentar` beside them; with nothing entered that message takes the place of the form. Where the form has to give way, because the access ended or somebody may only look, the message says that what was entered is still there and not saved, with `Reintentar`; after a conflict the main button is `Reintentar` until the newer day was read. What is wrong with a number, or by how much a text is too long, stands under its field in error color; nothing that was pasted is cut. `Falta de aire` puts the red card with the call in the foot, on every tab, also while it is only listed under `Esto habías anotado`; one that was already saved shows it on the tab of the symptoms. `¿Está bien?` says first what is still unmarked, then lists what will be saved, then how the day stays; a long text is whole, with its own lines under its name, and one sentence says that what is only listed under `Esto habías anotado` is not saved; its main button is `Sí, guardar`, and `Guardado a las …` is a success bar on the day that opens after it.
- **Entender** (`StoryScreen`): three segments, La historia · Preguntas · Urgencias. La historia is six tiles, two a row, that fill the screen: a drawing and a title in the headline face. A tile about something urgent has a 2.5px error border and `Importante`, good news a 2px success border and `Buena noticia`; when a newer report exists, a card with a caution border says so over the tiles and in every card, and good news is a plain tile whose drawing is gray and has no check, heart or needle: even in gray they would say "fine". A food marked `Permitido` has its drawing in place of the check then, and `Poco` and `Evitar` keep their marks. The three parts of its scale are one light gray, because darker ones look like a scale filled that far. An open card takes the place of the segments: `‹ Todas` and En corto · Saber más at the top, then the card with its title, and in the foot `‹ 3 de 6 ›`. A long Saber más is several pages with numbers; under two warnings the page may scroll, and the foot then follows the card instead of lying over it. The next card starts at its title. A chart in a card has no list as in Exámenes, so what its drawing does not say (a status, a date without room, a result without a point) stands in words under it, or on the page after it with the same title. A drawing that is too high for its page is less high by what is missing, up to 44 units, and never has smaller text. An urgent card has the calls that the warnings over it do not have, in En corto and over every page of Saber más. What is known has a solid success line and ✓, what is only thought a dashed caution line and ?, what is missing a dotted progress line and …, each group under its own words.
- **Drawings** (`pictures.tsx`): one for each name the service knows, with fills and lines from the theme tokens only, and never without words beside it.
- **Emergency sheet** (`EmergencyPanel`): the two calls, then the facts in larger bold text under small titles; a fact that nobody knows is in caution color and lighter, so it never looks like an answer. Who wrote the facts down stands once and small under them when at least one is known, never under the pills and the tests, which come from other records. A test says in whole words what it is about (`fuera del rango del lab.`, `para preguntar al médico`), and `sin verificar` stands beside a call, not in its place. A name that could not be read is said too.
- **Paper** (`PrintView`, `PrintPages`, `print-pages.ts`, `print.module.css`): one Letter page with margins of 12 mm, black on white in every theme, because `.paper` sets the tokens it uses. Every length is a multiple of `--mm`: a real millimetre for the printer, and a part of the width on the screen, where the same page shows smaller. `print-pages.ts` counts with the same sizes and makes the breaks, so a length changes in both files. A full sheet is printed one step smaller (0.84) where that saves a page; the title of a card stays at 20 pt. A page ends only between two rows, so a long text is several rows. Each item of a list has a mark, out of the flow of its text. A call has its words, on the emergency sheet with an underline and on the one for the doctor in bold under its value, an urgent card a thicker frame: color says nothing alone. In print, `print.module.css` hides everything that is not the sheet, and shows the sheet also while the session is being checked. The link to a sheet lies over nothing: it takes the gaps around it and no more.
- **Note above the page** (`keeper-note`): what became of a question whose form is not on the screen. It says that nobody knows yet whether it was saved, why the last try failed (with `Entrar en otra pestaña` when the session is over), or that it was saved and the list could not be read again, with `Reintentar`. What was written and has no form any more (its question is gone, the list could not be read, the right to write ended) is in a card of its own over the list, whole, with `Quitar`.
- **End of the session** (`SessionEndedBoundary`): when something was entered and not saved, one card in place of the whole page, `Tu sesión terminó. Lo que no guardaste se perdió.`, with `Entrar otra vez` to the login. Nothing of the entries or of the record stays in the page or in its address.

### Slot components (signature)
- Seven regions x seven sets (six themes plus default). Each takes the same typed props (`src/components/slots/types.ts`) so a theme can change structure freely while data and handlers stay identical.

### Motion
- Page entrance: `fadeIn` 0.4s `cubic-bezier(0.16, 1, 0.3, 1)`, 8px rise. Interaction transitions: `--ep-transition-fast` 150ms and `--ep-transition-normal` 250ms, both `cubic-bezier(0.4, 0, 0.2, 1)`. Theme switch: body background 0.5s, overlay 0.6s. Ambient glow: `stellarGlow` 3.5s infinite on the active constellation node.
- A global `prefers-reduced-motion: reduce` rule shortens all animation and transition durations to 0.01ms.

### Voice
- Nutrition copy is Spanish, imperative and plain ("Registrar una comida", "Anular un registro"); prompts use [bracketed placeholders] and ask the assistant to wait for confirmation before changing records. Tags and eyebrows are short and mono. The app name reads "Episteck Home - Olin Family OS".

### Observed divergence: live nutrition pages vs themed slots
- The live nutrition routes are `/nutrition/hoy`, `/nutrition/dias`, `/nutrition/perfil`, `/nutrition/nutriente/<code>` and `/nutrition/ayuda`; `/nutrition` redirects to Hoy. They render plain feature cards from `components/features/nutrition/*` and `app/nutrition/page.module.css`, not the themed slot components. They consume the `--olin-*` tokens, including the status tokens above, so color, font, card radius and shadow follow the active theme, but structure does not change per theme.
- Remaining fixed values: some panels still use literal radii (16px cards, 8px buttons) and rem paddings next to `--olin-card-radius`; the detector reports these as advisories.
- The nutrition canvas re-paints `--olin-bg-gradient` on its own wrapper, duplicating the body background.

## Do's and Don'ts

### Do:
- **Do** read color, font, radius, shadow and blur from `--olin-*` tokens so every theme works.
- **Do** keep one accent per screen region and use `--olin-status-*` for status: success, caution, unknown and progress, each with its word. Red only for Salud's call to the doctor.
- **Do** keep touch targets at least 44px and give every interactive element a 2px accent `:focus-visible` outline with 3px offset.
- **Do** honor `prefers-reduced-motion`; new animation must be covered by the global rule or its own media query.
- **Do** add a new themed region as a seven-file family (one component per theme plus default) behind the same props interface.
- **Do** write new nutrition and health copy in Spanish, short and imperative, matching existing labels.

### Don't:
- **Don't** hard-code hex colors, font families or pixel radii in component CSS (Warm slots already do; do not spread it).
- **Don't** put a person's name, health detail or identifier in design documentation, fixtures or screenshots.
- **Don't** introduce a new theme attribute value without adding its full `--olin-*` set to `tokens.css` and an entry in `src/theme/registry.ts`.
- **Don't** assume one theme's look (for example Editorial's hard shadow or Ambient's glass) applies to the others.
- **Don't** let a feature page restyle the shell's background or navigation.
