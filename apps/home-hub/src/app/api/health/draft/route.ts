import { methodNotAllowed, writeHealth } from '@/integration/health/health-write.server';

/** Proposes a day or a question and answers what a yes would change. It saves nothing. */
export function POST(request: Request) {
  return writeHealth('draft', request);
}

// Named here because the answers Next gives by itself carry no Cache-Control. HEAD follows GET.
export {
  methodNotAllowed as DELETE, methodNotAllowed as GET, methodNotAllowed as OPTIONS, methodNotAllowed as PATCH, methodNotAllowed as PUT,
};
