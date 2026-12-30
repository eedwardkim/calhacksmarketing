import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createTestSession } from '@waggle/auth/testing/session';
import { parseWebEnv } from '@waggle/contracts/env';
import { createAppWebPool, createDb } from '@waggle/db';
import { migrate } from '@waggle/db/migrator';
import { createScratchDatabase } from '@waggle/db/testing/scratch';
import { startOriginSimulator } from '@waggle/simulator';
import { seedTenantFixture, tenants } from '../../../../scripts/verify/skeleton/lib/fixtures';
import { startWeb, webEnvironment } from '../../../../scripts/verify/skeleton/lib/web-server';
import { ORG, PROGRAM } from './ids';
import { arrange, CONNECTION, INCOMPLETE_PEOPLE } from './scenario';
import { SESSIONS_VARIABLE, type Sessions } from './session-names';

export default async function globalSetup(): Promise<() => Promise<void>> {
  const isBuilt = existsSync(fileURLToPath(new URL('../../.next/BUILD_ID', import.meta.url)));
  process.env.SKELETON_WEB_MODE ??= isBuilt ? 'start' : 'dev';

  const stops: (() => Promise<unknown>)[] = [];
  const stopAll = async () => {
    for (const stop of stops.splice(0).reverse()) await stop();
  };
  try {
    const database = await createScratchDatabase();
    stops.push(() => database.drop());
    await migrate({ connectionString: database.migratorUrl });
    for (const tenant of Object.values(tenants)) await seedTenantFixture(database.migratorUrl, tenant);
    const origin = await startOriginSimulator({ tenant: 'org_hive_demo', incompletePeople: INCOMPLETE_PEOPLE });
    stops.push(() => origin.close());
    const people = await arrange(database.migratorUrl, origin);

    const variables = {
      DATABASE_URL: database.appWebUrl,
      BETTER_AUTH_URL: `http://127.0.0.1:${process.env.WEB_PORT ?? 3000}`,
      INCOMPLETE_ORIGIN_URL: origin.url,
      INCOMPLETE_SERVICE_TOKEN: origin.keys.incompleteServiceToken,
      INCOMPLETE_ASSERTION_KID: origin.keys.assertion.kid,
      INCOMPLETE_ASSERTION_PRIVATE_KEY_B64: origin.keys.assertion.privateKeyB64,
      INCOMPLETE_ALLOWED_ORG_ID: ORG,
      INCOMPLETE_ALLOWED_CONNECTION_ID: CONNECTION,
    };
    const db = createDb(createAppWebPool({ connectionString: database.appWebUrl, max: 1 }));
    stops.push(() => db.destroy());
    const env = parseWebEnv(webEnvironment(variables));
    const signIn = (userId: string, secondsAgo = 0) => createTestSession({ db, env }, userId, new Date(Date.now() - secondsAgo * 1000));
    const sessions: Sessions = {
      owner: await signIn(people.owner),
      otherOwner: await signIn(people.otherOwner),
      outreach: await signIn(people.outreach),
      outreachStale: await signIn(people.outreach, 3600),
      both: await signIn(people.both),
    };

    const web = await startWeb(variables);
    stops.push(() => web.stop());
    const run = await fetch(`${web.url}/api/programs/${PROGRAM}/attribution-runs`, {
      method: 'POST', headers: { cookie: sessions.owner, 'content-type': 'application/json' }, body: '{}',
    });
    if (run.status !== 201) throw new Error(`the attribution run answered ${run.status}`);

    // Workers inherit the environment, so no cookie has to be written to a file.
    process.env[SESSIONS_VARIABLE] = JSON.stringify(sessions);
    return async () => {
      if (web.errors()) process.stderr.write(`\nThe web server logged errors:\n${web.errors()}\n`);
      await stopAll();
    };
  } catch (error) {
    await stopAll();
    throw error;
  }
}
