import type { SimulatedStage } from './tenant';

const HOUR_MS = 3_600_000;

/** Invented people only. Every address ends in the reserved example.invalid domain. */
export interface Person {
  originUserId: string;
  /** Never changes, so a page boundary stays in place while others start or finish. */
  sequence: number;
  hasStarted: boolean;
  /** Once true it stays true: whoever withdrew has made up their mind and is not "incomplete". */
  hasReachedGoal: boolean;
  completedSectionKeys: string[];
  lastActiveAt: Date;
  /** Opted out of source linking. */
  optedOut: boolean;
  remindersSentAt: Date[];
}

export interface People {
  all(): readonly Person[];
  find(originUserId: string): Person | undefined;
  /** Adds the person on the first sign-in. */
  signIn(originUserId: string, now: Date): void;
  recordActivity(originUserId: string, stage: SimulatedStage, completedSectionKeys: readonly string[], now: Date): void;
}

/**
 * Starts with `count` people (`person-1`, `person-2`, ...) who have an unfinished form: person n was last
 * active n hours ago, and every tenth one has opted out. Whoever signs in under one of these ids continues
 * that form.
 */
export function createPeople(stages: readonly SimulatedStage[], count: number, now: Date): People {
  const people = new Map<string, Person>();
  const sections = stages.flatMap((stage) => stage.sections);

  function add(originUserId: string, details: Partial<Person>): Person {
    const person: Person = {
      originUserId,
      sequence: people.size + 1,
      hasStarted: false,
      hasReachedGoal: false,
      completedSectionKeys: [],
      lastActiveAt: now,
      optedOut: false,
      remindersSentAt: [],
      ...details,
    };
    people.set(originUserId, person);
    return person;
  }

  for (let n = 1; n <= count; n++) {
    add(`person-${n}`, {
      hasStarted: true,
      completedSectionKeys: sections.slice(0, n % (sections.length + 1)).map(({ key }) => key),
      lastActiveAt: new Date(now.getTime() - n * HOUR_MS),
      optedOut: n % 10 === 0,
    });
  }

  return {
    all: () => [...people.values()],
    find: (originUserId) => people.get(originUserId),
    signIn(originUserId, at) {
      if (!people.has(originUserId)) add(originUserId, { lastActiveAt: at });
    },
    recordActivity(originUserId, stage, completedSectionKeys, at) {
      const person = people.get(originUserId) ?? add(originUserId, {});
      person.lastActiveAt = at;
      if (stage.sections.length > 0) person.hasStarted = true;
      if (stage.isPrimaryGoal) person.hasReachedGoal = true;
      const completed = new Set([...person.completedSectionKeys, ...completedSectionKeys]);
      person.completedSectionKeys = sections.map(({ key }) => key).filter((key) => completed.has(key));
    },
  };
}

export function idleHours(person: Person, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - person.lastActiveAt.getTime()) / HOUR_MS));
}
