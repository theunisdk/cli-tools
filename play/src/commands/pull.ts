import type { ImageType } from '../api';
import type { Session } from '../edit';
import { withReadEdit } from '../edit';
import { PlayCliError } from '../errors';
import { IMAGE_TYPES, sha256, writeChangelog, writeImages, writeListing } from '../metadata';
import { describeRelease, maxVersionCode, newestRelease } from '../releases';

/** Play's image URLs serve a resized copy by default; "=s0" asks googleusercontent for the original bytes. */
export function originalImageUrl(url: string): string {
  const lastSegment = url.slice(url.lastIndexOf('/') + 1);
  const base = lastSegment.includes('=') ? url.slice(0, url.lastIndexOf('=')) : url;
  return `${base}=s0`;
}

/** Reads and verifies everything from Play before the first write, so a failed read or check leaves the dir untouched. */
export async function pull(s: Session, root: string): Promise<void> {
  await withReadEdit(s, async (editId) => {
    const listings = await s.api.listListings(editId);
    if (listings.length === 0) {
      throw new PlayCliError(`Play returned no store listings for ${s.packageName}: nothing to pull`);
    }
    const images: { language: string; type: ImageType; data: Buffer[] }[] = [];
    for (const listing of listings) {
      for (const type of IMAGE_TYPES) {
        const live = await s.api.listImages(editId, listing.language, type);
        const data: Buffer[] = [];
        for (const img of live) {
          const buf = await s.api.download(originalImageUrl(img.url));
          if (sha256(buf) !== img.sha256) {
            throw new PlayCliError(
              `${listing.language}/${type}: downloaded image ${img.id} does not match Play's sha256 (got a resized or different file)`,
            );
          }
          data.push(buf);
        }
        images.push({ language: listing.language, type, data });
      }
    }
    const tracks = await s.api.listTracks(editId);

    for (const listing of listings) {
      writeListing(root, listing);
      s.io.out(`${listing.language}: listing written`);
    }
    let imageCount = 0;
    for (const { language, type, data } of images) {
      writeImages(root, language, type, data);
      imageCount += data.length;
      if (data.length) s.io.out(`${language}: ${type} x${data.length}`);
    }

    const production = tracks.find((t) => t.track === 'production');
    const release = newestRelease(production?.releases ?? []);
    if (!release) {
      s.io.out('production track has no releases: no release notes written');
    } else if (!release.releaseNotes?.length) {
      s.io.out(`production release ${describeRelease(release)} has no release notes: none written`);
    } else if (maxVersionCode(release) < 1) {
      s.io.out(`production release ${describeRelease(release)} has no version code to name a changelog: no release notes written`);
    } else {
      const vc = String(maxVersionCode(release));
      for (const n of release.releaseNotes) {
        writeChangelog(root, n.language, vc, n.text);
      }
      s.io.out(`release notes of production ${describeRelease(release)} written as changelogs/${vc}.txt (${release.releaseNotes.length} locales)`);
    }
    s.io.out(`pulled ${listings.length} listing(s), ${imageCount} image(s) into ${root}`);
  });
}
