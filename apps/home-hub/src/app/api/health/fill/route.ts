import { methodNotAllowed, readFillAgain } from '@/integration/health/fill-read.server';

/** The day of an open form, read again. A POST, so that whose day it is stands in no address. It saves nothing. */
export function POST(request: Request) {
  return readFillAgain(request);
}

// Named here because the answers Next gives by itself carry no Cache-Control. HEAD follows GET.
export {
  methodNotAllowed as DELETE, methodNotAllowed as GET, methodNotAllowed as OPTIONS, methodNotAllowed as PATCH, methodNotAllowed as PUT,
};
