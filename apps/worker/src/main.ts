import { main } from './cli/main';

// The container's command. Exits explicitly: a connection that is still closing must not keep the job running.
process.exit(await main(process.argv.slice(2), process.env));
