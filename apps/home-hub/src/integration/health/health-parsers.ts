import {
  CARE_SECTIONS, DAILY_MOMENTS, DRAFT_ID, ISO_DATE, LAB_TESTS, MEALS, NO_DAY, PICTURES, SYMPTOMS,
  type Appointment, type ChangeItem, type ChangeValue, type DayView, type DoctorNote, type DoseRow, type HealthAlert,
  type HealthChange, type HealthDraft, type HealthRecord, type HealthSummary, type Lab, type Moment,
  type Emergency, type FillAnswer, type FillRead, type OpenLabCall, type OtherPill, type Pressure, type PressureReading, type Question, type RecordKind,
  type RecordPayloads, type Story, type StoryCard, type StoryChart,
  type SavedProfile, type SavedVersion, type Settings, type Targets, type UrineDay, type WaterDay,
  type WriteKind,
} from './health-contract.ts';

/**
 * Reads what svc-health answers (health-contract.ts). Each parser takes an unknown body and returns
 * null unless every field the Hub uses is there and right: a field that is missing is refused,
 * never shown as "not recorded" (that is null on the wire). Unknown extra fields are ignored.
 */

// --- readers: each returns the value or throws; the message never holds what was read ---

type Read<T> = (value: unknown) => T;
type Fields = Record<string, unknown>;

const CLOCK_TIME = /^\d{2}:\d{2}$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;
/** As the Hub writes an instant, so that two of them compare as text. */
const HUB_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function malformed(): never {
  throw new TypeError('health: malformed answer');
}

const object: Read<Fields> = (value) => (
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : malformed()
);
const anyText: Read<string> = (value) => (typeof value === 'string' ? value : malformed());
const text: Read<string> = (value) => anyText(value) || malformed();
const flag: Read<boolean> = (value) => (typeof value === 'boolean' ? value : malformed());
const count: Read<number> = (value) => (
  typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : malformed()
);
const matching = (pattern: RegExp): Read<string> => (value) => (
  typeof value === 'string' && pattern.test(value) ? value : malformed()
);
const isoDate = matching(ISO_DATE);
const clockTime = matching(CLOCK_TIME);
const decimal = matching(DECIMAL);
const instant: Read<string> = (value) => (Number.isNaN(Date.parse(text(value))) ? malformed() : value as string);

const oneOf = <T extends string>(...allowed: readonly T[]): Read<T> => (value) => (
  allowed.find((one) => one === value) ?? malformed()
);
const nullable = <T>(read: Read<T>): Read<T | null> => (value) => (value === null ? null : read(value));
const listOf = <T>(read: Read<T>): Read<T[]> => (value) => (
  Array.isArray(value) ? value.map((item) => read(item)) : malformed()
);
/** An object with some of `keys`, each read by `read`. */
const someOf = <K extends string, T>(keys: readonly K[], read: Read<T>): Read<Partial<Record<K, T>>> => (value) => {
  const given = object(value);
  const result: Partial<Record<K, T>> = {};
  for (const key of keys) if (given[key] !== undefined) result[key] = read(given[key]);
  return result;
};

const moment = oneOf<Moment>(...DAILY_MOMENTS, 'NOT_DAILY');
const labTest = oneOf(...LAB_TESTS);

const alert: Read<HealthAlert> = (value) => {
  const raw = object(value);
  return { code: oneOf('CALL_NOW', 'CALL_DOCTOR', 'ASK_SPECIALIST')(raw.code), field: text(raw.field) };
};

// --- a day ---

const otherPill: Read<OtherPill> = (value) => {
  const raw = object(value);
  return {
    itemId: text(raw.item_id), name: text(raw.name), dose: text(raw.dose), moment: moment(raw.moment),
    inCurrentPlan: flag(raw.in_current_plan),
  };
};

const doseState = oneOf('TAKEN', 'SKIPPED', 'UNMARKED');

const doseRow: Read<DoseRow> = (value) => {
  const raw = object(value);
  return {
    ...otherPill(raw),
    state: doseState(raw.state),
    time: nullable(clockTime)(raw.time),
    missedInstruction: nullable(text)(raw.missed_instruction),
    stopped: flag(raw.stopped),
    lastTakenOn: nullable(isoDate)(raw.last_taken_on),
  };
};

const reading: Read<PressureReading> = (value) => {
  const raw = object(value);
  return {
    moment: oneOf('MORNING', 'NIGHT')(raw.moment),
    systolic: nullable(count)(raw.systolic),
    diastolic: nullable(count)(raw.diastolic),
    pulse: nullable(count)(raw.pulse),
    time: nullable(clockTime)(raw.time),
  };
};

const waterTotal: Read<WaterDay['total']> = (value) => {
  const raw = object(value);
  return { ml: nullable(count)(raw.ml), status: oneOf('NO_DATA', 'INCOMPLETE', 'COMPLETE')(raw.status) };
};

const water: Read<WaterDay> = (value) => {
  const raw = object(value);
  return {
    openingMl: nullable(count)(raw.opening_ml),
    closingMl: nullable(count)(raw.closing_ml),
    refillsLeftMl: listOf(nullable(count))(raw.refills_left_ml),
    otherMl: nullable(count)(raw.other_ml),
    otherText: anyText(raw.other_text),
    total: waterTotal(raw.total),
  };
};

const urineTotal: Read<UrineDay['total']> = (value) => {
  const raw = object(value);
  return {
    ml: nullable(count)(raw.ml), count: count(raw.count),
    status: oneOf('NO_DATA', 'UNMEASURED', 'PARTIAL', 'COMPLETE')(raw.status),
  };
};

const urine: Read<UrineDay> = (value) => {
  const raw = object(value);
  return {
    voids: listOf((item) => {
      const one = object(item);
      return {
        fill: oneOf('QUARTER', 'HALF', 'THREE_QUARTERS', 'FULL')(one.fill),
        time: nullable(clockTime)(one.time),
      };
    })(raw.voids),
    elsewhere: nullable(count)(raw.elsewhere),
    total: urineTotal(raw.total),
  };
};

const symptoms: Read<NonNullable<DayView['symptoms']>> = (value) => {
  const raw = object(value);
  return { flags: listOf(oneOf(...SYMPTOMS))(raw.flags), text: anyText(raw.text) };
};

const dayView: Read<DayView> = (value) => {
  const raw = object(value);
  return {
    date: isoDate(raw.date),
    version: count(raw.version),
    savedBy: nullable(text)(raw.saved_by),
    savedByName: nullable(text)(raw.saved_by_name),
    savedAt: nullable(instant)(raw.saved_at),
    payload: object(raw.payload),
    doses: listOf(doseRow)(raw.doses),
    otherPills: listOf(otherPill)(raw.other_pills),
    bp: nullable(listOf(reading))(raw.bp),
    weightG: nullable(count)(raw.weight_g),
    water: nullable(water)(raw.water),
    urine: nullable(urine)(raw.urine),
    meals: nullable(someOf(MEALS, anyText))(raw.meals),
    symptoms: nullable(symptoms)(raw.symptoms),
    alerts: listOf(alert)(raw.alerts),
    planVersion: nullable(count)(raw.plan_version),
    planChanged: flag(raw.plan_changed),
  };
};

// --- records ---

const lab: Read<Lab> = (value) => {
  const raw = object(value);
  return {
    takenOn: isoDate(raw.taken_on),
    labName: nullable(text)(raw.lab_name),
    results: listOf((item) => {
      const result = object(item);
      return {
        test: labTest(result.test),
        label: nullable(text)(result.label),
        valueText: text(result.value_text),
        unit: nullable(text)(result.unit),
        refLow: nullable(decimal)(result.ref_low),
        refHigh: nullable(decimal)(result.ref_high),
        checked: flag(result.checked),
      };
    })(raw.results),
    withdrawn: flag(raw.withdrawn),
  };
};

const appointment: Read<Appointment> = (value) => {
  const raw = object(value);
  return {
    on: isoDate(raw.on),
    time: nullable(clockTime)(raw.time),
    doctor: nullable(text)(raw.doctor),
    place: nullable(text)(raw.place),
    questions: nullable(text)(raw.questions),
    withdrawn: flag(raw.withdrawn),
  };
};

const doctorNote: Read<DoctorNote> = (value) => {
  const raw = object(value);
  return {
    on: isoDate(raw.on), doctor: nullable(text)(raw.doctor), text: text(raw.text), withdrawn: flag(raw.withdrawn),
  };
};

const pressure: Read<Pressure> = (value) => {
  const raw = object(value);
  return { systolic: count(raw.systolic), diastolic: count(raw.diastolic) };
};

const targets: Read<Targets> = (value) => {
  const raw = object(value);
  return {
    setBy: text(raw.set_by),
    setOn: isoDate(raw.set_on),
    waterMl: nullable(count)(raw.water_ml),
    bpCallAbove: nullable(pressure)(raw.bp_call_above),
    bpCallBelow: nullable(pressure)(raw.bp_call_below),
    labCall: listOf((item) => {
      const call = object(item);
      return {
        test: labTest(call.test),
        unit: text(call.unit),
        above: nullable(decimal)(call.above),
        below: nullable(decimal)(call.below),
      };
    })(raw.lab_call),
    foods: nullable((item) => {
      const foods = object(item);
      return {
        allowed: listOf(text)(foods.allowed), limited: listOf(text)(foods.limited), avoid: listOf(text)(foods.avoid),
      };
    })(raw.foods),
    doctorPhone: nullable(text)(raw.doctor_phone),
    emergencyPhone: nullable(text)(raw.emergency_phone),
  };
};

const savedProfile: Read<SavedProfile> = (value) => {
  const raw = object(value);
  return {
    kind: oneOf('STANDARD', 'PREGNANCY', 'CARE')(raw.kind),
    label: nullable(text)(raw.label),
    doctor: nullable(text)(raw.doctor),
    dueDate: nullable(isoDate)(raw.due_date),
    sections: listOf(oneOf(...CARE_SECTIONS))(raw.sections),
  };
};

const settings: Read<Settings> = (value) => {
  const raw = object(value);
  return {
    timezone: text(raw.timezone),
    waterBottleMl: nullable(count)(raw.water_bottle_ml),
    urineBottleMl: nullable(count)(raw.urine_bottle_ml),
    // Settings saved before these three existed do not have them.
    profile: nullable(savedProfile)(raw.profile ?? null),
    people: listOf((item) => {
      const person = object(item);
      return { personId: text(person.person_id), name: text(person.name) };
    })(raw.people ?? []),
    momentTimes: nullable(someOf(DAILY_MOMENTS, clockTime))(raw.moment_times ?? null),
  };
};

// --- the explanation, the questions and the emergency sheet ---

/** A list that says nothing at all is malformed: the service never sends one. */
const someTexts: Read<string[]> = (value) => {
  const texts = listOf(text)(value);
  return texts.length > 0 ? texts : malformed();
};

/** As many as the service takes (services/health/app/domain/story.py): more is not from it. */
const atMost = <T>(most: number, read: Read<T[]>): Read<T[]> => (value) => {
  const items = read(value);
  return items.length <= most ? items : malformed();
};
const cardTexts = atMost(4, listOf(text));

const storyChart: Read<StoryChart> = (value) => {
  const raw = object(value);
  const tests = atMost(2, listOf(labTest))(raw.tests);
  return {
    // A chart is of tests with a name of their own.
    tests: tests.length > 0 && !tests.includes('OTHER') ? tests : malformed(),
    start: isoDate(raw.start),
    end: nullable(isoDate)(raw.end),
    marks: atMost(4, listOf((item) => {
      const mark = object(item);
      return { on: isoDate(mark.on), text: text(mark.text) };
    }))(raw.marks),
  };
};

const storyCard: Read<StoryCard> = (value) => {
  const raw = object(value);
  return {
    picture: oneOf(...PICTURES)(raw.picture),
    title: text(raw.title),
    line: text(raw.line),
    tone: oneOf('PLAIN', 'GOOD', 'URGENT')(raw.tone),
    text: nullable(text)(raw.text),
    items: atMost(6, listOf((item) => {
      const one = object(item);
      return { picture: oneOf(...PICTURES)(one.picture), label: text(one.label), text: nullable(text)(one.text) };
    }))(raw.items),
    known: cardTexts(raw.known),
    think: cardTexts(raw.think),
    ask: cardTexts(raw.ask),
    chart: nullable(storyChart)(raw.chart),
  };
};

const story: Read<Story> = (value) => {
  const raw = object(value);
  const cards = atMost(6, listOf(storyCard))(raw.cards);
  return { asOf: isoDate(raw.as_of), cards: cards.length > 0 ? cards : malformed() };
};

const question: Read<Question> = (value) => {
  const raw = object(value);
  const answer = nullable(text)(raw.answer);
  const answeredOn = nullable(isoDate)(raw.answered_on);
  return {
    text: text(raw.text),
    asks: nullable(text)(raw.asks),
    answer,
    // A day without an answer would be about nothing.
    answeredOn: answer !== null || answeredOn === null ? answeredOn : malformed(),
    withdrawn: flag(raw.withdrawn),
  };
};

const emergency: Read<Emergency> = (value) => {
  const raw = object(value);
  return {
    setBy: text(raw.set_by),
    setOn: isoDate(raw.set_on),
    conditions: nullable(someTexts)(raw.conditions),
    allergies: nullable(text)(raw.allergies),
    protectedArm: nullable(oneOf('LEFT', 'RIGHT'))(raw.protected_arm),
    askBefore: nullable(someTexts)(raw.ask_before),
    sickDay: nullable(text)(raw.sick_day),
    hospital: nullable(text)(raw.hospital),
  };
};

const PAYLOADS: { [K in RecordKind]: Read<RecordPayloads[K]> } = {
  DAY: object,
  LAB: lab,
  APPOINTMENT: appointment,
  NOTE: doctorNote,
  TARGETS: targets,
  SETTINGS: settings,
  STORY: story,
  QUESTION: question,
  EMERGENCY: emergency,
};
const KINDS_WITH_ALERTS: readonly RecordKind[] = ['DAY', 'LAB'];

const recordOf = <K extends RecordKind>(kind: K): Read<HealthRecord<K>> => (value) => {
  const raw = object(value);
  return {
    key: text(raw.key),
    version: count(raw.version),
    planVersion: nullable(count)(raw.plan_version),
    savedBy: text(raw.saved_by),
    savedByName: nullable(text)(raw.saved_by_name),
    savedAt: instant(raw.saved_at),
    source: text(raw.source),
    alerts: KINDS_WITH_ALERTS.includes(kind) ? listOf(alert)(raw.alerts) : [],
    askedAt: kind === 'QUESTION' ? instant(raw.asked_at) : null,
    payload: PAYLOADS[kind](raw.payload),
  };
};

const openLabCall: Read<OpenLabCall> = (value) => {
  const raw = object(value);
  return {
    key: text(raw.key),
    takenOn: isoDate(raw.taken_on),
    test: labTest(raw.test),
    label: nullable(text)(raw.label),
    valueText: text(raw.value_text),
    unit: nullable(text)(raw.unit),
  };
};

// --- a proposal ---

const changeItem: Read<ChangeItem> = (value) => (
  value === null || ['string', 'number', 'boolean'].includes(typeof value) ? value as ChangeItem : malformed()
);
const changeRow: Read<ChangeItem | Record<string, ChangeItem>> = (value) => (
  typeof value === 'object' && value !== null
    ? Object.fromEntries(Object.entries(object(value)).map(([name, item]) => [name, changeItem(item)]))
    : changeItem(value)
);
const changeValue: Read<ChangeValue> = (value) => (Array.isArray(value) ? listOf(changeRow)(value) : changeItem(value));

const change: Read<HealthChange> = (value) => {
  const raw = object(value);
  return { field: text(raw.field), before: changeValue(raw.before), after: changeValue(raw.after) };
};

const totals: Read<NonNullable<HealthDraft['totals']>> = (value) => {
  const raw = object(value);
  return { water: nullable(waterTotal)(raw.water), urine: nullable(urineTotal)(raw.urine) };
};

// --- answers ---

function parsed<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** GET /people/{id}/summary */
export function parseSummary(body: unknown): HealthSummary | null {
  return parsed(() => {
    const raw = object(body);
    return {
      mayWrite: flag(raw.may_write),
      mayManage: flag(raw.may_manage),
      profile: { ...savedProfile(raw.profile), weeks: nullable(count)(object(raw.profile).weeks) },
      today: nullable(dayView)(raw.today),
      latestLabs: listOf(recordOf('LAB'))(raw.latest_labs),
      openLabCalls: listOf(openLabCall)(raw.open_lab_calls),
      nextAppointment: nullable(recordOf('APPOINTMENT'))(raw.next_appointment),
      latestNotes: listOf(recordOf('NOTE'))(raw.latest_notes),
      targets: nullable(recordOf('TARGETS'))(raw.targets),
      settings: nullable(recordOf('SETTINGS'))(raw.settings),
      missingLimits: listOf(oneOf('BP', 'WATER', 'POTASSIUM'))(raw.missing_limits),
    };
  });
}

/**
 * The settings in GET /people/{id}/summary, for whoever changes them. `payload` is the record exactly as it came, because
 * saving replaces all of it; null, with version 0, until the person has settings.
 */
export type SavedSettings = { mayManage: boolean; version: number; payload: Fields | null; profile: SavedProfile | null };
export function parseSavedSettings(body: unknown): SavedSettings | null {
  return parsed(() => {
    const raw = object(body);
    const mayManage = flag(raw.may_manage);
    if (raw.settings === null) return { mayManage, version: 0, payload: null, profile: null };
    const record = recordOf('SETTINGS')(raw.settings);
    return { mayManage, version: record.version || malformed(), payload: object(object(raw.settings).payload), profile: record.payload.profile };
  });
}

/** GET /people/{id}/days/{day} */
export function parseDay(body: unknown): DayView | null {
  return parsed(() => dayView(body));
}

/** GET /people/{id}/days: the saved days only, oldest first. */
export function parseDays(body: unknown): DayView[] | null {
  return parsed(() => listOf(dayView)(object(body).days));
}

/** GET /people/{id}/records/{kind} */
export function parseRecords<K extends RecordKind>(kind: K, body: unknown): HealthRecord<K>[] | null {
  return parsed(() => listOf(recordOf(kind))(object(body).records));
}

/** POST /people/{id}/drafts */
export function parseDraft(kind: WriteKind, body: unknown): HealthDraft | null {
  return parsed(() => {
    const raw = object(body);
    return {
      draftId: matching(DRAFT_ID)(raw.draft_id),
      key: text(raw.key),
      changes: listOf(change)(raw.changes),
      alerts: listOf(alert)(raw.alerts),
      totals: kind === 'DAY' ? totals(raw.totals) : null,
    };
  });
}

/** POST /people/{id}/drafts for the settings: which fields a yes would change, and the profile it would save. */
export function parseSettingsDraft(body: unknown): { draftId: string; fields: string[]; after: SavedProfile } | null {
  return parsed(() => {
    const raw = object(body);
    return {
      draftId: matching(DRAFT_ID)(raw.draft_id),
      fields: listOf(change)(raw.changes).map(({ field }) => field),
      after: savedProfile(object(raw.payload).profile),
    };
  });
}

/** POST /people/{id}/drafts/{draft_id}/confirm */
export function parseConfirmation(body: unknown): SavedVersion | null {
  return parsed(() => {
    const raw = object(body);
    // Version 0 is a record that nobody saved.
    return { key: text(raw.key), version: count(raw.version) || malformed() };
  });
}

// --- what the Hub itself answers, under the names of health-contract.ts ---

const ownPill: Read<OtherPill> = (value) => {
  const raw = object(value);
  return {
    itemId: text(raw.itemId), name: text(raw.name), dose: text(raw.dose), moment: moment(raw.moment),
    inCurrentPlan: flag(raw.inCurrentPlan),
  };
};

const ownDose: Read<DoseRow> = (value) => {
  const raw = object(value);
  return {
    ...ownPill(raw),
    state: doseState(raw.state),
    time: nullable(clockTime)(raw.time),
    missedInstruction: nullable(text)(raw.missedInstruction),
    stopped: flag(raw.stopped),
    lastTakenOn: nullable(isoDate)(raw.lastTakenOn),
  };
};

const ownWater: Read<WaterDay> = (value) => {
  const raw = object(value);
  return {
    openingMl: nullable(count)(raw.openingMl),
    closingMl: nullable(count)(raw.closingMl),
    refillsLeftMl: listOf(nullable(count))(raw.refillsLeftMl),
    otherMl: nullable(count)(raw.otherMl),
    otherText: anyText(raw.otherText),
    total: waterTotal(raw.total),
  };
};

const ownDay: Read<DayView> = (value) => {
  const raw = object(value);
  return {
    date: isoDate(raw.date),
    version: count(raw.version),
    savedBy: nullable(text)(raw.savedBy),
    savedByName: nullable(text)(raw.savedByName),
    savedAt: nullable(instant)(raw.savedAt),
    payload: object(raw.payload),
    doses: listOf(ownDose)(raw.doses),
    otherPills: listOf(ownPill)(raw.otherPills),
    bp: nullable(listOf(reading))(raw.bp),
    weightG: nullable(count)(raw.weightG),
    water: nullable(ownWater)(raw.water),
    urine: nullable(urine)(raw.urine),
    meals: nullable(someOf(MEALS, anyText))(raw.meals),
    symptoms: nullable(symptoms)(raw.symptoms),
    alerts: listOf(alert)(raw.alerts),
    planVersion: nullable(count)(raw.planVersion),
    planChanged: flag(raw.planChanged),
  };
};

const fillRead: Read<FillRead> = (value) => {
  const raw = object(value);
  const own = object(raw.settings);
  const facts = object(raw.facts);
  return {
    view: ownDay(raw.view),
    settings: {
      timezone: text(own.timezone),
      momentTimes: nullable(someOf(DAILY_MOMENTS, clockTime))(own.momentTimes),
      waterBottleMl: nullable(count)(own.waterBottleMl),
      urineBottleMl: nullable(count)(own.urineBottleMl),
    },
    sections: listOf(oneOf(...CARE_SECTIONS))(raw.sections),
    facts: {
      today: nullable((item) => ({ date: isoDate(object(item).date) }))(facts.today),
      targets: nullable((item) => {
        const phones = object(object(item).payload);
        return { payload: { doctorPhone: nullable(text)(phones.doctorPhone), emergencyPhone: nullable(text)(phones.emergencyPhone) } };
      })(facts.targets),
      profile: { doctor: nullable(text)(object(facts.profile).doctor) },
    },
    readAt: matching(HUB_INSTANT)(raw.readAt),
  };
};

/** POST /api/health/fill of the Hub, read on the phone: the whole day or nothing. */
export function parseFillAnswer(body: unknown): FillAnswer | null {
  return parsed(() => {
    const raw = object(body);
    if (raw.instead !== undefined) return { instead: oneOf('VIEW_ONLY')(raw.instead) };
    return raw.unread === undefined ? { page: fillRead(raw.page) } : { unread: oneOf(...NO_DAY)(raw.unread) };
  });
}
