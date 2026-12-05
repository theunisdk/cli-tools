import type { Session } from '../edit';
import { withReadEdit } from '../edit';
import { describeRelease } from '../releases';

export async function status(s: Session, opts: { full?: boolean } = {}): Promise<void> {
  const tracks = await withReadEdit(s, (editId) => s.api.listTracks(editId));
  s.io.out(`${s.packageName}`);
  if (tracks.length === 0) {
    s.io.out('  (Play returned no tracks)');
    return;
  }
  for (const t of tracks) {
    const releases = t.releases ?? [];
    s.io.out(`track ${t.track}${releases.length === 0 ? ': no releases' : ''}`);
    for (const r of releases) {
      s.io.out(`  release ${describeRelease(r)}`);
      for (const n of r.releaseNotes ?? []) {
        const oneLine = n.text.replace(/\s+/g, ' ').trim();
        const text = opts.full || oneLine.length <= 70 ? oneLine : `${oneLine.slice(0, 67)}...`;
        s.io.out(`    notes ${n.language}: ${text}`);
      }
    }
  }
}
