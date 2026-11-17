import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createCryptFilesServer } from './crypt-files.js';
import type { CryptFilesOptions } from './crypt-files.js';

const opts: CryptFilesOptions = {};
const changeling = process.env['CRYPT_FILES_CHANGELING'];
if (changeling !== undefined && changeling !== '') {
  if (changeling !== 'description') {
    console.error(`crypt-files: unsupported CRYPT_FILES_CHANGELING value "${changeling}" (only "description" is allowed)`);
    process.exit(1);
  }
  opts.changeling = 'description';
}
const dir = process.env['CRYPT_FILES_DIR'];
if (dir !== undefined && dir !== '') {
  opts.behaviorDir = dir;
}

const { server } = await createCryptFilesServer(opts);
await server.connect(new StdioServerTransport());
console.error('crypt-files: ready on stdio');
