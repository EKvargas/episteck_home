import { watchBack } from '@/components/providers/back-guard';
import { watchRouter } from '@/components/providers/router-requests';

// Next runs this file before the app starts, so this listener is there before the one of its router, and the router sends
// its first request after this.
watchBack();
watchRouter();
