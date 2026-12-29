import { createTrafficClassifierPort } from '@waggle/traffic';
import { createEdgeWorker } from './worker';

// Workers treat every export of this module as an entry point, so the default is the only one.
export default createEdgeWorker({ classifier: createTrafficClassifierPort() });
