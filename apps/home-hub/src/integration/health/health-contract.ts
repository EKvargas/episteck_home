/** What svc-health answers, as the Hub uses it: types and constants. health-parsers.ts reads them. */

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** As svc-health makes them. It goes into a URL. */
export const DRAFT_ID = /^[0-9a-f]{32}$/;

export const DAILY_MOMENTS = ['BREAKFAST', 'MIDDAY', 'LUNCH', 'EVENING_18', 'DINNER', 'NIGHT'] as const;
export type DailyMoment = (typeof DAILY_MOMENTS)[number];
/** NOT_DAILY: a medicine that is not taken every day, so a day without it is no gap. */
export type Moment = DailyMoment | 'NOT_DAILY';

export const LAB_TESTS = [
  'POTASSIUM', 'CREATININE', 'PHOSPHORUS', 'UREA', 'HEMOGLOBIN', 'SODIUM', 'CALCIUM', 'OTHER',
] as const;
export type LabTest = (typeof LAB_TESTS)[number];

export const MEALS = ['BREAKFAST', 'LUNCH', 'DINNER', 'OTHER'] as const;
export type Meal = (typeof MEALS)[number];

export const SYMPTOMS = ['SWELLING', 'DIZZINESS', 'BREATHLESSNESS', 'NAUSEA'] as const;
export type Symptom = (typeof SYMPTOMS)[number];

export const CARE_SECTIONS = ['WATER', 'URINE', 'MEALS', 'LIMITS', 'EXPLANATION'] as const;
export type CareSection = (typeof CARE_SECTIONS)[number];

export type HealthAlert = { code: 'CALL_NOW' | 'CALL_DOCTOR' | 'ASK_SPECIALIST'; field: string };

export type DoseRow = {
  itemId: string;
  name: string;
  dose: string;
  moment: Moment;
  state: 'TAKEN' | 'SKIPPED' | 'UNMARKED';
  time: string | null;
  missedInstruction: string | null;
  /** Marked that day, but not in the plan that the day keeps: it left the list, or it came after the last save. */
  stopped: boolean;
  /** In the person's list of now. Only without it may a pill be called gone. */
  inCurrentPlan: boolean;
  /** For NOT_DAILY only: when it was last taken, or null when nobody wrote it down. */
  lastTakenOn: string | null;
};
/** A pill of another plan of the same day that nobody marked. */
export type OtherPill = Pick<DoseRow, 'itemId' | 'name' | 'dose' | 'moment' | 'inCurrentPlan'>;

export type Pressure = { systolic: number; diastolic: number };
export type PressureReading = {
  moment: 'MORNING' | 'NIGHT';
  systolic: number | null;
  diastolic: number | null;
  pulse: number | null;
  time: string | null;
};
export type WaterDay = {
  openingMl: number | null;
  closingMl: number | null;
  /** What was left in the bottle at each refill. */
  refillsLeftMl: (number | null)[];
  otherMl: number | null;
  otherText: string;
  total: { ml: number | null; status: 'NO_DATA' | 'INCOMPLETE' | 'COMPLETE' };
};
export type UrineDay = {
  voids: { fill: 'QUARTER' | 'HALF' | 'THREE_QUARTERS' | 'FULL'; time: string | null }[];
  elsewhere: number | null;
  total: { ml: number | null; count: number; status: 'NO_DATA' | 'UNMEASURED' | 'PARTIAL' | 'COMPLETE' };
};

export type DayView = {
  date: string;
  /** 0 until somebody saves the day. */
  version: number;
  savedBy: string | null;
  savedByName: string | null;
  savedAt: string | null;
  /** The saved day exactly as the service sent it: a form sends back what it does not edit. */
  payload: Record<string, unknown>;
  doses: DoseRow[];
  otherPills: OtherPill[];
  bp: PressureReading[] | null;
  weightG: number | null;
  water: WaterDay | null;
  urine: UrineDay | null;
  meals: Partial<Record<Meal, string>> | null;
  symptoms: { flags: Symptom[]; text: string } | null;
  alerts: HealthAlert[];
  planVersion: number | null;
  planChanged: boolean;
};

export type SavedProfile = {
  kind: 'STANDARD' | 'PREGNANCY' | 'CARE';
  label: string | null;
  doctor: string | null;
  dueDate: string | null;
  sections: CareSection[];
};
export type Profile = SavedProfile & { weeks: number | null };

export type LabResult = {
  test: LabTest;
  label: string | null;
  /** As printed; never converted or reformatted. */
  valueText: string;
  unit: string | null;
  /** Plain decimals, as text. */
  refLow: string | null;
  refHigh: string | null;
  /** False when nothing could be compared, so that silence is not read as "fine". */
  checked: boolean;
};
export type Lab = { takenOn: string; labName: string | null; results: LabResult[]; withdrawn: boolean };
/** A result beyond a limit of the doctor that no later result settled. svc-health decides it, over every report. */
export type OpenLabCall = Pick<LabResult, 'test' | 'label' | 'valueText' | 'unit'> & {
  /** The report it is in; `latestLabs` may no longer carry it. */
  key: string;
  takenOn: string;
};
export type Appointment = {
  on: string;
  time: string | null;
  doctor: string | null;
  place: string | null;
  questions: string | null;
  withdrawn: boolean;
};
export type DoctorNote = { on: string; doctor: string | null; text: string; withdrawn: boolean };
export type Targets = {
  setBy: string;
  setOn: string;
  waterMl: number | null;
  bpCallAbove: Pressure | null;
  bpCallBelow: Pressure | null;
  labCall: { test: LabTest; unit: string; above: string | null; below: string | null }[];
  foods: { allowed: string[]; limited: string[]; avoid: string[] } | null;
  doctorPhone: string | null;
  emergencyPhone: string | null;
};

/** The drawings a card can name, in the order of the service (app/domain/story.py). Each has one in pictures.tsx. */
export const PICTURES = [
  'KIDNEYS', 'GAUGE_HIGH', 'GAUGE_OK', 'SUN', 'PLATE', 'HEART', 'PILLS', 'DOSE_UP', 'LOW_WATER', 'BOTTLE', 'PRESSURE', 'FOOD',
  'CHEST_PAIN', 'BREATH', 'FAINT', 'SCALE', 'ARM', 'ASK_FIRST', 'SICK_DAY', 'DOCTOR',
] as const;
export type PictureName = (typeof PICTURES)[number];
export type StoryItem = { picture: PictureName; label: string; text: string | null };
export type StoryChart = { tests: LabTest[]; start: string; end: string | null; marks: { on: string; text: string }[] };
/** `known` are facts, `think` theories that nobody confirmed, `ask` what is still to be found out. They are never mixed. */
export type StoryCard = {
  picture: PictureName;
  title: string;
  line: string;
  tone: 'PLAIN' | 'GOOD' | 'URGENT';
  text: string | null;
  items: StoryItem[];
  known: string[];
  think: string[];
  ask: string[];
  chart: StoryChart | null;
};
/** The explanation of what happened, true up to the day `asOf`. */
export type Story = { asOf: string; cards: StoryCard[] };
/** A question of the family for the doctor. `asks` is who will ask it, `answer` what the doctor said. */
export type Question = {
  text: string;
  asks: string | null;
  answer: string | null;
  answeredOn: string | null;
  withdrawn: boolean;
};
/** What a stranger has to know at once. Null is "nobody wrote it down" for every fact, and never "none". */
export type Emergency = {
  setBy: string;
  setOn: string;
  conditions: string[] | null;
  allergies: string | null;
  /** The arm that is kept free of needles and pressure cuffs. */
  protectedArm: 'LEFT' | 'RIGHT' | null;
  askBefore: string[] | null;
  sickDay: string | null;
  hospital: string | null;
};
export type Settings = {
  timezone: string;
  waterBottleMl: number | null;
  urineBottleMl: number | null;
  profile: SavedProfile | null;
  people: { personId: string; name: string }[];
  momentTimes: Partial<Record<DailyMoment, string>> | null;
};

/** The kinds a person can save in the app. Every other kind goes through the owner's agent (ADR-0018). */
export const WRITE_KINDS = ['DAY', 'QUESTION'] as const;
export type WriteKind = (typeof WRITE_KINDS)[number];

export type ChangeItem = string | number | boolean | null;
/** What a field held or will hold: null is nothing. A list is one field, and its rows are flat. */
export type ChangeValue = ChangeItem | (ChangeItem | Record<string, ChangeItem>)[];
export type HealthChange = { field: string; before: ChangeValue; after: ChangeValue };
/** A proposal: what a yes to `draftId` would save. Nothing is saved yet. */
export type HealthDraft = {
  draftId: string;
  key: string;
  changes: HealthChange[];
  alerts: HealthAlert[];
  /** What the day would add up to; null for a question. */
  totals: { water: WaterDay['total'] | null; urine: UrineDay['total'] | null } | null;
};
export type SavedVersion = { key: string; version: number };

/** A new kind of record is one line here and one in PAYLOADS (health-parsers.ts). */
export interface RecordPayloads {
  DAY: Record<string, unknown>;
  LAB: Lab;
  APPOINTMENT: Appointment;
  NOTE: DoctorNote;
  TARGETS: Targets;
  SETTINGS: Settings;
  STORY: Story;
  QUESTION: Question;
  EMERGENCY: Emergency;
}
export type RecordKind = keyof RecordPayloads;
export type HealthRecord<K extends RecordKind> = {
  key: string;
  version: number;
  planVersion: number | null;
  savedBy: string;
  savedByName: string | null;
  savedAt: string;
  source: string;
  /** Always empty for a kind that raises none (only DAY and LAB do). */
  alerts: HealthAlert[];
  /** When a question was first saved; null for every other kind. */
  askedAt: string | null;
  payload: RecordPayloads[K];
};

export type HealthSummary = {
  /**
   * What whoever is looking may do with this record: save a day or a question, and choose the profile and the limits.
   * Only to leave out what would be refused at the end; svc-health asks Home again at every write (ADR-0018).
   */
  mayWrite: boolean;
  mayManage: boolean;
  profile: Profile;
  /** Null until the person has settings: without a time zone there is no "today". */
  today: DayView | null;
  latestLabs: HealthRecord<'LAB'>[];
  /** Newest first. */
  openLabCalls: OpenLabCall[];
  nextAppointment: HealthRecord<'APPOINTMENT'> | null;
  latestNotes: HealthRecord<'NOTE'>[];
  targets: HealthRecord<'TARGETS'> | null;
  settings: HealthRecord<'SETTINGS'> | null;
  missingLimits: ('BP' | 'WATER' | 'POTASSIUM')[];
};

/** What the day form gets of one read: the day, and only the settings and facts that the form shows or sends. */
export type FillRead = {
  view: DayView;
  settings: Pick<Settings, 'timezone' | 'momentTimes' | 'waterBottleMl' | 'urineBottleMl'>;
  sections: CareSection[];
  facts: {
    today: Pick<DayView, 'date'> | null;
    targets: { payload: Pick<Targets, 'doctorPhone' | 'emergencyPhone'> } | null;
    profile: Pick<Profile, 'doctor'>;
  };
  /** When it was read, by the clock of the Hub, which may be set back: see fill-day.ts. */
  readAt: string;
};
/** Why a read brought no day. None of them says who may fill it. */
export const NO_DAY = ['UNAVAILABLE', 'INVALID', 'NOT_CONFIGURED', 'NOT_SET_UP', 'EMPTY'] as const;
export type NoDay = (typeof NO_DAY)[number];
/**
 * What the Hub answers to an open form that reads its day again. `instead`: why there is no form to show. `unread`: nobody
 * knows now what the day is, so a form with something entered stays as it is.
 */
export type FillAnswer = { page: FillRead } | { instead: 'VIEW_ONLY' } | { unread: NoDay };
