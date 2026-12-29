// Packages are consumed as source, so a dependent's compiler sees this file but not our ambient
// declarations; the reference carries them along. Import jStat from here, never from 'jstat'.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./types/jstat.d.ts" />
export { default as jStat } from 'jstat';
