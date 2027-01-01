import { doctorNote } from '../../../integration/nutrition/doctor-goals.ts';
import { amount, dayOfMonth, nutrientLabel, unitLabel, unitOf, weekdayInitial } from '../../../integration/nutrition/nutrition-format.ts';
import { nutritionHref } from '../../../integration/nutrition/nutrition-href.ts';
import {
  CAUTION_WORDS, dayPhase, dayState, limitTarget, markOf, type DayInput, type DotMark, type Tone, type WeeklyGroup,
} from '../../../integration/nutrition/nutrient-status.ts';
import type { AveragedNutrient, PeriodDay, PeriodSummary } from '../../../integration/nutrition/period-contract.ts';
import type { RangeDays } from '../../../integration/nutrition/period-range.ts';
import type { DataEnvelope } from '../../../integration/state/DataEnvelope.ts';
import { panelError, type PanelErrorKind } from './panel-error.ts';
import type { HeadlineCode } from './today-panel-model.ts';
import { microGroups, type WeeklyRow } from './weekly-model.ts';

export type { DotMark };
export interface GridCell { tone: Tone; mark: DotMark; text: string }
export interface GridRow { code: HeadlineCode; name: string; href: string; cells: GridCell[]; average: string | null }
export interface LegendItem { tone: Tone; mark: DotMark; words: string }
export interface Grid { columns: { initial: string; day: string; date: string }[]; rows: GridRow[] }
export type PeriodPanelModel =
  | { kind: 'LOADING' | PanelErrorKind }
  | {
      kind: 'PERIOD';
      range: RangeDays;
      title: string;
      grids: Grid[];
      legend: LegendItem[];
      micro: WeeklyGroup<WeeklyRow>[];
      profileHint: boolean;
      /** Who sets the goals, when Olin does not. */
      doctorNote: string | null;
    };

const GRID_DAYS = 7;
const ROWS: HeadlineCode[] = ['energy_kcal', 'protein_g', 'fiber_g', 'free_sugars_g'];

function withUnit(decimal: string, unit: string): string {
  return `${amount(decimal, unit)} ${unitLabel(unit)}`;
}

function inputFor(day: PeriodDay, code: HeadlineCode): DayInput {
  if (code !== 'free_sugars_g') return day.nutrients[code];
  const { freeSugars } = day;
  return {
    known: freeSugars.known,
    status: freeSugars.status,
    target: freeSugars.limitG === null ? null : limitTarget(freeSugars.limitG),
    percent: null,
  };
}

function cellFor(day: PeriodDay, code: HeadlineCode, isToday: boolean): GridCell {
  const input = inputFor(day, code);
  const state = dayState(input, dayPhase(day.dayStatus, isToday));
  const mark = markOf(state.tone, state.word);
  if (state.word !== null) return { tone: state.tone, mark, text: state.word };
  return { tone: state.tone, mark, text: input.known === null ? 'sin dato' : withUnit(input.known, unitOf(code)) };
}

function averageFor(summary: PeriodSummary, code: HeadlineCode): string {
  const a = summary.averages[code as AveragedNutrient];
  if (a.daysUsed === 0 || a.averageKnown === null) return 'sin dato';
  return withUnit(a.averageKnown, unitOf(code));
}

const LEGEND_ORDER: DotMark[] = ['ok', 'under', 'over', 'progress', 'unclosed', 'unknown', 'empty', 'plain'];

/** The marks the grids actually show, in status-language order, each with the words its dot stands for; `plain` has none of its own. */
export function legendFor(grids: Grid[], plain: string): LegendItem[] {
  const seen = new Map<DotMark, { tone: Tone; words: Set<string> }>();
  for (const grid of grids) {
    for (const row of grid.rows) {
      for (const cell of row.cells) {
        // A dot's word: the state word, with "en curso · faltan X" cut to "en curso".
        const word = cell.tone === 'plain' ? plain : cell.text.split(' · ')[0];
        const entry = seen.get(cell.mark) ?? { tone: cell.tone, words: new Set<string>() };
        seen.set(cell.mark, { ...entry, words: entry.words.add(word) });
      }
    }
  }
  return LEGEND_ORDER.filter((mark) => seen.has(mark)).map((mark) => {
    const { tone, words } = seen.get(mark)!;
    const sorted = [...words].sort((a, b) => CAUTION_WORDS.indexOf(a) - CAUTION_WORDS.indexOf(b));
    return { tone, mark, words: sorted.join(' o ') };
  });
}

function toPeriod(summary: PeriodSummary, range: RangeDays, person: string | null): PeriodPanelModel {
  const isDoctor = summary.modeNow === 'DOCTOR';
  const grids: Grid[] = [];
  for (let from = 0; from < summary.days.length; from += GRID_DAYS) {
    const days = summary.days.slice(from, from + GRID_DAYS);
    const last = from + GRID_DAYS >= summary.days.length;
    grids.push({
      columns: days.map((d) => ({ initial: weekdayInitial(d.date), day: dayOfMonth(d.date), date: d.date })),
      rows: ROWS.map((code) => ({
        code,
        name: nutrientLabel(code),
        href: nutritionHref(`/nutrition/nutriente/${code}`, person, { rango: String(range) }),
        cells: days.map((d) => cellFor(d, code, d.date === summary.end)),
        average: last ? averageFor(summary, code) : null,
      })),
    });
  }
  return {
    kind: 'PERIOD',
    range,
    title: `Últimos ${range} días`,
    grids,
    legend: legendFor(grids, isDoctor ? 'solo la cantidad' : 'sin objetivo'),
    micro: microGroups(summary, range, person),
    // In DOCTOR a complete profile would calculate nothing.
    profileHint: !summary.hasProfile && !isDoctor,
    doctorNote: doctorNote(summary),
  };
}

/** Fixed-vocabulary label for the one log line per read. */
export function periodOutcome(model: PeriodPanelModel): string {
  return model.kind;
}

/** Map one adapter envelope to exactly one deliberate panel. Pure; formats, never calculates. */
export function toPeriodPanelModel(
  envelope: DataEnvelope<PeriodSummary>, range: RangeDays, person: string | null,
): PeriodPanelModel {
  switch (envelope.delivery) {
    case 'LOADING':
      return { kind: 'LOADING' };
    case 'ERROR':
      return { kind: panelError(envelope.errorCode) };
    case 'READY':
      if (envelope.environment !== 'LIVE' || envelope.authorization !== 'GRANTED' || !envelope.data) {
        return { kind: 'NOT_CONFIGURED' };
      }
      return toPeriod(envelope.data, range, person);
    default:
      return { kind: 'UNAVAILABLE' };
  }
}
