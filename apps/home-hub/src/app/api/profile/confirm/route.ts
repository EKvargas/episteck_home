import { methodNotAllowed, writeProfile } from '@/integration/person/mode-write.server';

/** The yes to a proposal: Nutrición changes first, then Salud. Sent again, it finishes what is missing and nothing twice. */
export function POST(request: Request) {
  return writeProfile('confirm', request);
}

// Named here because the answers Next gives by itself carry no Cache-Control. HEAD follows GET.
export {
  methodNotAllowed as DELETE, methodNotAllowed as GET, methodNotAllowed as OPTIONS, methodNotAllowed as PATCH, methodNotAllowed as PUT,
};
