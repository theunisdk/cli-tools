import { main } from './cli';

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`appstore: unexpected failure: ${String(err)}\n`);
    process.exitCode = 1;
  },
);
