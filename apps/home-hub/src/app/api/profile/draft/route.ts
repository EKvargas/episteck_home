import { methodNotAllowed, writeProfile } from '@/integration/person/mode-write.server';

/** Proposes the profile of a person: the answer says what would change. Nothing is saved. */
export function POST(request: Request) {
  return writeProfile('draft', request);
}

// Named here because the answers Next gives by itself carry no Cache-Control. HEAD follows GET.
export {
  methodNotAllowed as DELETE, methodNotAllowed as GET, methodNotAllowed as OPTIONS, methodNotAllowed as PATCH, methodNotAllowed as PUT,
};
