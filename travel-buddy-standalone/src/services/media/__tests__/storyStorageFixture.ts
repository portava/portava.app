/** The simulated keychain together with the Story recovery database. */
import { jest, beforeEach } from '@jest/globals';
import { keychain } from '../../../components/__tests__/postcardStorageFixture.ts';
import { newKeyPair, savedChecks, sqliteOn, storyDisk } from './storyDatabaseFixture.ts';

export const disk = storyDisk();
// NOTE: intentionally exhaustive. The database binding and native randomness are outside JS.
jest.mock('@op-engineering/op-sqlite', () => ({ open: (options: any) => mockOpen(options) }));
jest.mock('expo-openmls', () => ({ generateIdentityKeyPair: () => mockKeyPair() }));
const mockOpen = sqliteOn(disk).open;
const mockKeyPair = newKeyPair;
beforeEach(() => { disk.files.clear(); Object.assign(disk, { cipher: true, failSql: '', opened: [] }); });
export { keychain };
export const checks = () => savedChecks(disk);
