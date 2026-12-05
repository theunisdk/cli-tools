import { describe, expect, it } from 'vitest';
import type { ImageType } from '../src/api';
import { pushImages } from '../src/commands/pushImages';
import { sha256 } from '../src/metadata';
import { FakePlay } from './helpers/fakePlay';
import { appRepo, metadataDir, runCli, session, type Files } from './helpers/fixtures';
import { jpeg, png, shot } from './helpers/images';

const icon = png({ width: 512, height: 512 });
const shots = { s1: shot('1'), s2: shot('2'), s3: shot('3') };

const localFiles: Files = {
  'en-US/images/icon.png': icon,
  'en-US/images/phoneScreenshots/01.jpg': shots.s1,
  'en-US/images/phoneScreenshots/02.jpg': shots.s2,
  'en-US/images/phoneScreenshots/03.jpg': shots.s3,
};

const fakeLive = (phone: Buffer[] = [shots.s1, shots.s2, shots.s3], liveIcon: Buffer = icon) =>
  new FakePlay({
    images: [
      { language: 'en-US', type: 'icon', images: [liveIcon] },
      { language: 'en-US', type: 'phoneScreenshots', images: phone },
    ],
  });

const opts = { commit: true, changesNotSentForReview: false };
const writes = (fake: FakePlay) => fake.calls.filter((c) => c.method === 'deleteAllImages' || c.method === 'uploadImage');
const uploadedTypes = (fake: FakePlay) => new Set(fake.callsTo('uploadImage').map((c) => c.args[2] as ImageType));

describe('push-images: dedupe by sha256', () => {
  it('every set matching live -> no deleteAllImages/uploadImage, "No changes"', async () => {
    const fake = fakeLive();
    const s = session(fake);
    const outcome = await pushImages(s, metadataDir(localFiles), opts);
    expect(outcome).toBe('no-changes');
    expect(writes(fake)).toEqual([]);
    expect(s.cap.out.some((l) => l.startsWith('No changes'))).toBe(true);
  });

  it('one differing screenshot replaces only that set, uploading in filename order', async () => {
    const fake = fakeLive([shots.s1, shot('old'), shots.s3]);
    await pushImages(session(fake), metadataDir(localFiles), opts);
    expect(writes(fake).map((c) => [c.method, c.args[2]])).toEqual([
      ['deleteAllImages', 'phoneScreenshots'],
      ['uploadImage', 'phoneScreenshots'],
      ['uploadImage', 'phoneScreenshots'],
      ['uploadImage', 'phoneScreenshots'],
    ]);
    expect(fake.callsTo('uploadImage').map((c) => c.args[3])).toEqual([shots.s1, shots.s2, shots.s3]);
    expect(uploadedTypes(fake)).toEqual(new Set(['phoneScreenshots']));
  });

  it('same images in a different order count as a change', async () => {
    const fake = fakeLive([shots.s2, shots.s1, shots.s3]);
    await pushImages(session(fake), metadataDir(localFiles), opts);
    expect(fake.callsTo('deleteAllImages').map((c) => c.args[2])).toEqual(['phoneScreenshots']);
    expect(fake.callsTo('uploadImage').map((c) => c.args[3])).toEqual([shots.s1, shots.s2, shots.s3]);
  });

  it('commits the new screenshot order to live Play', async () => {
    const fake = fakeLive([shots.s2, shots.s1, shots.s3]);
    await pushImages(session(fake), metadataDir(localFiles), opts);
    expect(fake.liveImages('en-US', 'phoneScreenshots').map((i) => i.sha256)).toEqual(
      [shots.s1, shots.s2, shots.s3].map(sha256),
    );
  });

  it('a set with no live images is uploaded without deleteAllImages', async () => {
    const fake = new FakePlay({ images: [{ language: 'en-US', type: 'icon', images: [icon] }] });
    await pushImages(session(fake), metadataDir(localFiles), opts);
    expect(fake.methods()).not.toContain('deleteAllImages');
    expect(fake.callsTo('uploadImage')).toHaveLength(3);
  });

  it('sends the mime type from the file extension', async () => {
    const fake = fakeLive([shots.s1, shots.s2, shots.s3], png({ width: 512, height: 512, shade: 1 }));
    await pushImages(session(fake), metadataDir(localFiles), opts);
    expect(fake.callsTo('uploadImage').map((c) => [c.args[2], c.args[4]])).toEqual([['icon', 'image/png']]);
  });
});

describe('push-images: local checks', () => {
  const badIcon = png({ width: 256, height: 256 });
  const badFiles: Files = { ...localFiles, 'en-US/images/icon.png': badIcon };

  it('a failing set byte-identical to live is warned about, not uploaded, exit 0', async () => {
    const fake = fakeLive([shots.s1, shots.s2, shots.s3], badIcon);
    const { repo } = appRepo({}, badFiles);
    const { code, cap } = await runCli(['push-images', '--commit'], fake, repo);
    expect(code).toBe(0);
    expect(cap.text()).toContain('warning: en-US/icon fails local checks but matches live exactly: not uploaded');
    expect(writes(fake)).toEqual([]);
  });

  it('a failing set that differs from live exits 1 before any write', async () => {
    const fake = fakeLive([shot('old')], icon);
    const { repo } = appRepo({}, { ...badFiles, 'en-US/images/icon.png': png({ width: 256, height: 256, shade: 9 }) });
    const { code, cap } = await runCli(['push-images', '--commit'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('images to upload failed local checks');
    expect(writes(fake)).toEqual([]);
    expect(fake.methods()).not.toContain('commitEdit');
  });

  it('reads every live set before refusing', async () => {
    const fake = fakeLive([shot('old')], icon);
    await expect(
      pushImages(session(fake), metadataDir({ ...localFiles, 'en-US/images/icon.png': jpeg({ width: 100, height: 100 }) }), opts),
    ).rejects.toThrow(/en-US\/images\/icon\.png: 100x100 \(must be 512x512\)/);
    expect(fake.callsTo('listImages').map((c) => c.args[2])).toEqual(['icon', 'phoneScreenshots']);
  });
});

describe('push-images: failures', () => {
  it('listImages throwing exits 1 with no uploads', async () => {
    const fake = fakeLive().failOn('listImages', new Error('listImages 500'));
    const { repo } = appRepo({}, localFiles);
    const { code, cap } = await runCli(['push-images', '--commit'], fake, repo);
    expect(code).toBe(1);
    expect(cap.text()).toContain('listImages 500');
    expect(writes(fake)).toEqual([]);
    expect(fake.methods().at(-1)).toBe('deleteEdit');
  });

  it('no local images at all is an error, not "No changes"', async () => {
    const fake = fakeLive();
    await expect(pushImages(session(fake), metadataDir({ 'en-US/title.txt': 'x\n' }), opts)).rejects.toThrow(/no images under/);
    expect(fake.calls).toEqual([]);
  });
});
