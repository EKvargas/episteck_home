import { methodNotAllowed, writeHealth } from '@/integration/health/health-write.server';

/** The yes to a proposal: it is saved now. Sent again, it answers the same version. */
export function POST(request: Request) {
  return writeHealth('confirm', request);
}

// Named here because the answers Next gives by itself carry no Cache-Control. HEAD follows GET.
export {
  methodNotAllowed as DELETE, methodNotAllowed as GET, methodNotAllowed as OPTIONS, methodNotAllowed as PATCH, methodNotAllowed as PUT,
};
