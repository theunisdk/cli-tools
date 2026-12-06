import { join } from 'node:path';
import { AscCliError } from '../errors';
import { assertNoProblems, checkReleaseNotes } from '../limits';
import { readMetadata } from '../metadata';
import { type Change, type MutationOptions, type Outcome, runPlan } from '../plan';
import { openApp, requireEditable, type Session, targetVersion, RELEASED_STATES } from '../session';
import { describeFieldChange } from './pushListing';

/** Sets whatsNew on the editable version from <locale>/release_notes.txt. */
export async function notes(s: Session, root: string, opts: MutationOptions & { version?: string }): Promise<Outcome> {
  const meta = readMetadata(root);
  const local = meta.locales
    .filter((l) => l.version.whatsNew !== undefined)
    .map((l) => ({ locale: l.locale, text: l.version.whatsNew!, file: join(root, l.locale, 'release_notes.txt') }));
  if (local.length === 0) throw new AscCliError(`no <locale>/release_notes.txt under ${root}`);
  assertNoProblems(local.flatMap((n) => checkReleaseNotes(n.locale, n.text, n.file)), 'release notes');

  await openApp(s);
  if (!local.some((n) => n.locale === s.config.defaultLocale)) {
    throw new AscCliError(`no release notes for defaultLocale ${s.config.defaultLocale} (${join(root, s.config.defaultLocale, 'release_notes.txt')})`);
  }

  const plan = async () => {
    const versions = await s.api.listVersions();
    const version = targetVersion(versions, opts.version, { allowLive: false });
    requireEditable(version, 'notes');
    if (!versions.some((x) => x.id !== version.id && RELEASED_STATES.has(x.state))) {
      throw new AscCliError(`version ${version.versionString} is the app's first release, which has no What's New; remove release_notes.txt`);
    }
    const live = new Map((await s.api.listVersionLocalizations(version.id)).map((l) => [l.locale, l]));
    const missing = local.filter((n) => !live.has(n.locale)).map((n) => n.locale);
    if (missing.length) {
      throw new AscCliError(
        `version ${version.versionString} has no localization for ${missing.join(', ')}; add the locale with push-listing first`,
      );
    }
    const changes: Change[] = [];
    for (const n of local) {
      const have = live.get(n.locale)!;
      live.delete(n.locale);
      if (have.whatsNew === n.text) continue;
      changes.push({
        describe: `${n.locale} version ${version.versionString} ${describeFieldChange('whatsNew', have.whatsNew, n.text)}`,
        apply: () => s.api.updateVersionLocalization(have.id, { whatsNew: n.text }),
      });
    }
    return { changes, version, unmanaged: [...live.keys()] };
  };

  const first = await plan();
  for (const locale of first.unmanaged) {
    s.io.out(`note: version ${first.version.versionString} locale ${locale} has no release_notes.txt; left unchanged`);
  }
  return runPlan(s.io, opts, first.changes, async () => (await plan()).changes.map((c) => c.describe));
}
