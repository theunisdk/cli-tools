import type { MutationOptions, MutationOutcome, Session } from '../edit';
import { runMutation } from '../edit';
import { PlayCliError } from '../errors';
import {
  buildReleaseNotes,
  describeNotesChange,
  describeRelease,
  findTrack,
  maxVersionCode,
  newestRelease,
  notesEqual,
  precheckChangelogs,
  releaseWithVersionCode,
  replaceRelease,
} from '../releases';

export interface NotesArgs {
  track: string;
  versionCode?: string;
  defaultLocale: string;
}

export async function notes(s: Session, root: string, args: NotesArgs, opts: MutationOptions): Promise<MutationOutcome> {
  precheckChangelogs(root, args.versionCode);
  const prebuilt = args.versionCode ? buildReleaseNotes(root, args.versionCode, args.defaultLocale) : undefined;
  return runMutation(s, opts, async (editId) => {
    const track = findTrack(await s.api.listTracks(editId), args.track);
    const releases = track.releases ?? [];
    let release;
    let vc: string;
    if (args.versionCode) {
      release = releaseWithVersionCode(releases, args.versionCode);
      if (!release) throw new PlayCliError(`track ${args.track} has no release with versionCode ${args.versionCode}`);
      vc = args.versionCode;
    } else {
      release = newestRelease(releases);
      if (!release) throw new PlayCliError(`track ${args.track} has no releases`);
      vc = String(maxVersionCode(release));
      s.io.out(`no --version-code: using newest ${args.track} release ${describeRelease(release)}`);
    }
    const releaseNotes = prebuilt ?? buildReleaseNotes(root, vc, args.defaultLocale);
    if (notesEqual(release.releaseNotes, releaseNotes)) return [];
    const updated = { ...release, releaseNotes };
    await s.api.updateTrack(editId, { track: track.track, releases: replaceRelease(releases, release, updated) });
    return describeNotesChange(release.releaseNotes, releaseNotes).map((c) => `${args.track} ${describeRelease(release)} ${c}`);
  });
}
