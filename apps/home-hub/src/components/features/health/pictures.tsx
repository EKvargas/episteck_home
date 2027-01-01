import type { ReactNode } from 'react';
import type { PictureName } from '@/integration/health/health-contract';
import s from './pictures.module.css';

/** `old`: the same without what says how things are, for when that may have changed. */
type Drawing = { width: number; height: number; shape: ReactNode; old?: ReactNode };

const GAUGE = (
  <>
    <path className={s.low} d="M25 120a90 90 0 0160-85" />
    <path className={s.middle} d="M90 33.5a90 90 0 0150 0" />
    <path className={s.high} d="M145 35a90 90 0 0160 85" />
  </>
);
const KIDNEY = (
  <>
    <path className={s.accent} d="M70 22C36 14 14 52 18 96c4 42 38 60 58 44 18-14 2-28-2-46-3-14 24-20 24-42 0-18-14-27-28-30z" />
    <path className={`${s.empty} ${s.softLine}`} d="M70 38c-20-4-36 22-34 54 2 26 18 40 30 34" />
  </>
);

/** One drawing for each name that the service knows: a name without one, or one without a name, does not compile. */
const DRAWINGS: Record<PictureName, Drawing> = {
  KIDNEYS: {
    width: 220, height: 190,
    shape: (
      <>
        {KIDNEY}
        <g transform="translate(220 0) scale(-1 1)">{KIDNEY}</g>
        <path className={s.red} d="M110 4c10 14 15 21 15 29a15 15 0 01-30 0c0-8 5-15 15-29z" />
        <path className={`${s.empty} ${s.sunLine}`} d="M80 100c18 8 22 30 22 74M140 100c-18 8-22 30-22 74" />
      </>
    ),
  },
  GAUGE_HIGH: {
    width: 230, height: 190,
    shape: (
      <>
        {GAUGE}
        <path className={s.needle} d="M115 120L176 74" />
        <circle className={s.ink} cx="115" cy="120" r="13" />
        <path className={s.red} d="M115 184c-24-15-32-25-32-36a16 16 0 0132-5 16 16 0 0132 5c0 11-8 21-32 36z" />
      </>
    ),
    old: GAUGE,
  },
  GAUGE_OK: {
    width: 230, height: 190,
    shape: (
      <>
        {GAUGE}
        <path className={s.needle} d="M115 120L112 44" />
        <circle className={s.ink} cx="115" cy="120" r="13" />
        <circle className={s.green} cx="115" cy="164" r="22" />
        <path className={`${s.empty} ${s.paperLine}`} d="M104 164l8 8 15-16" />
      </>
    ),
    old: GAUGE,
  },
  SUN: {
    width: 84, height: 74,
    shape: (
      <>
        <circle className={`${s.sun} ${s.line}`} cx="42" cy="37" r="18" />
        <path className={s.line} d="M42 6v7M42 61v7M11 37h7M66 37h7M20 15l5 5M59 54l5 5M64 15l-5 5M25 54l-5 5" />
      </>
    ),
  },
  PLATE: {
    width: 84, height: 74,
    shape: (
      <>
        <circle className={`${s.paper} ${s.line}`} cx="42" cy="37" r="33" />
        <circle className={`${s.empty} ${s.faint}`} cx="42" cy="37" r="24" />
        <g className={s.green}><circle cx="33" cy="31" r="7" /><circle cx="51" cy="31" r="7" /><circle cx="42" cy="47" r="7" /></g>
      </>
    ),
  },
  HEART: {
    width: 84, height: 74,
    shape: (
      <>
        <path className={s.red} d="M42 68C18 52 10 40 10 28a16 16 0 0132-5 16 16 0 0132 5c0 12-8 24-32 40z" />
        <path className={`${s.empty} ${s.paperLine}`} d="M14 38h16l6-13 9 24 6-11h19" />
      </>
    ),
  },
  PILLS: {
    width: 84, height: 74,
    shape: (
      <>
        <rect className={`${s.wash} ${s.line}`} x="8" y="26" width="46" height="22" rx="11" transform="rotate(-24 31 37)" />
        <rect className={`${s.accent} ${s.line}`} x="32" y="34" width="46" height="22" rx="11" transform="rotate(18 55 45)" />
      </>
    ),
  },
  DOSE_UP: {
    width: 84, height: 74,
    shape: (
      <g className={`${s.accent} ${s.line}`}>
        <circle cx="26" cy="40" r="17" />
        <circle cx="58" cy="40" r="17" />
        <path d="M14 40h24M46 40h24" />
      </g>
    ),
  },
  LOW_WATER: {
    width: 84, height: 74,
    shape: (
      <>
        <path className={s.water} d="M25 56h34l-1.5 12h-31z" />
        <path className={`${s.empty} ${s.line}`} d="M20 8h44l-7 60H27z" />
      </>
    ),
  },
  BOTTLE: {
    width: 84, height: 74,
    shape: (
      <>
        <path className={s.water} d="M28 40h28v28H28z" />
        <path className={`${s.empty} ${s.line}`} d="M36 4h12v9q8 4 8 12v43H28V25q0-8 8-12z" />
      </>
    ),
  },
  PRESSURE: {
    width: 84, height: 74,
    shape: (
      <>
        <rect className={`${s.paper} ${s.line}`} x="8" y="14" width="44" height="46" rx="9" />
        <text className={s.digits} x="30" y="35">000</text>
        <text className={s.digits} x="30" y="52">00</text>
        <path className={`${s.empty} ${s.line}`} d="M52 38q12 0 12 12" />
        <circle className={`${s.accent} ${s.line}`} cx="66" cy="56" r="9" />
      </>
    ),
  },
  FOOD: {
    width: 84, height: 74,
    shape: (
      <>
        <circle className={`${s.paper} ${s.line}`} cx="42" cy="37" r="27" />
        <path className={s.green} d="M42 37V16a21 21 0 0121 21z" />
        <path className={s.sun} d="M42 37h21a21 21 0 01-21 21z" />
        <path className={s.soft} d="M42 58a21 21 0 010-42z" />
        <path className={s.line} d="M6 14v46M78 14v46" />
      </>
    ),
  },
  CHEST_PAIN: {
    width: 84, height: 74,
    shape: (
      <>
        <path className={`${s.skin} ${s.line}`} d="M12 72V48q0-16 16-18h28q16 2 16 18v24z" />
        <circle className={`${s.skin} ${s.line}`} cx="42" cy="16" r="13" />
        <path className={`${s.empty} ${s.redLine}`} d="M50 40l-8 11h8l-7 12" />
      </>
    ),
  },
  BREATH: {
    width: 84, height: 74,
    shape: (
      <>
        <path className={`${s.empty} ${s.line}`} d="M42 6v24M42 30q-7 4-10 8M42 30q7 4 10 8" />
        <path className={`${s.soft} ${s.line}`} d="M34 22c-16 4-24 22-22 44 10 4 22 0 24-6zM50 22c16 4 24 22 22 44-10 4-22 0-24-6z" />
      </>
    ),
  },
  FAINT: {
    width: 84, height: 74,
    shape: (
      <>
        <circle className={`${s.skin} ${s.line}`} cx="16" cy="50" r="11" />
        <path className={`${s.water} ${s.line}`} d="M28 42h28q18 2 22 18H28z" />
        <path className={`${s.empty} ${s.line}`} d="M4 66h76M20 26q4-6 0-11M32 22q4-6 0-11" />
      </>
    ),
  },
  SCALE: {
    width: 70, height: 70,
    shape: (
      <>
        <rect className={`${s.wash} ${s.line}`} x="6" y="14" width="58" height="46" rx="12" />
        <path className={`${s.paper} ${s.line}`} d="M20 34a15 15 0 0130 0z" />
        <path className={s.redLine} d="M35 33l7-9" />
      </>
    ),
  },
  ARM: {
    width: 70, height: 70,
    shape: (
      <>
        <path className={`${s.skin} ${s.line}`} d="M14 58V34q0-8 8-10l22-6q10-2 12 6t-8 11l-16 5v18z" />
        <path className={s.redLine} d="M24 34l18-6" />
        <path className={s.green} d="M52 44l6 3v7q0 6-6 9-6-3-6-9v-7z" />
      </>
    ),
  },
  ASK_FIRST: {
    width: 70, height: 70,
    shape: (
      <>
        <rect className={`${s.paper} ${s.line}`} x="10" y="24" width="24" height="34" rx="5" />
        <path className={`${s.empty} ${s.line}`} d="M14 24v-7h16v7M15 38h14" />
        <g transform="rotate(35 50 44)">
          <rect className={`${s.wash} ${s.line}`} x="41" y="32" width="18" height="28" rx="9" />
          <path className={s.line} d="M41 46h18" />
        </g>
        <path className={s.redLine} d="M8 62L62 10" />
      </>
    ),
  },
  SICK_DAY: {
    width: 70, height: 70,
    shape: (
      <>
        <circle className={`${s.sun} ${s.line}`} cx="35" cy="26" r="13" />
        <path className={s.line} d="M35 4v5M14 26H9M61 26h-5M20 11l3 3M50 11l-3 3" />
        <path className={`${s.paper} ${s.line}`} d="M22 46h26l-3 20H25z" />
        <path className={s.water} d="M24.5 60h21l-.8 5H25.3z" />
      </>
    ),
  },
  DOCTOR: {
    width: 84, height: 74,
    shape: (
      <>
        <path className={`${s.paper} ${s.line}`} d="M12 72V52q0-14 16-16h28q16 2 16 16v20z" />
        <circle className={`${s.skin} ${s.line}`} cx="42" cy="18" r="13" />
        <path className={`${s.empty} ${s.accentLine}`} d="M32 37v9a10 10 0 0020 0v-9M42 56v4" />
        <circle className={s.accent} cx="42" cy="63" r="4" />
      </>
    ),
  },
};

/** A drawing beside words that say the same, so it is not read aloud. `className` gives it its size. */
export function Picture({ name, isOld = false, className = '' }: { name: PictureName; isOld?: boolean; className?: string }) {
  const { width, height, shape, old = shape } = DRAWINGS[name];
  return (
    <svg className={`${s.picture} ${isOld ? s.old : ''} ${className}`} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {isOld ? old : shape}
    </svg>
  );
}
