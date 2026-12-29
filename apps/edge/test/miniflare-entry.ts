import { createEdgeWorker } from '../src/worker';
import { stubClassifier } from './stub-classifier';

/** src/index.ts with the stub classifier, until L4 implements createTrafficClassifierPort. */
export default createEdgeWorker({ classifier: stubClassifier });
