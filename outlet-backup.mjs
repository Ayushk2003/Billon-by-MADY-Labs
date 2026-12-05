import { openSync, closeSync } from 'node:fs';
import { backup, DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';

const [sourcePath,destinationPath]=process.argv.slice(2);
if(!sourcePath||!destinationPath||resolve(sourcePath)===resolve(destinationPath)) {
  console.error('Usage: node outlet-backup.mjs source.sqlite new-copy.sqlite');
  process.exit(2);
}
const source=new DatabaseSync(sourcePath,{readOnly:true});
try {
  const check=source.prepare('PRAGMA quick_check').get();
  if(check.quick_check!=='ok') throw Error('Source failed SQLite integrity checking.');
  const outlet=source.prepare('SELECT id FROM outlet WHERE id=1').get();
  if(!outlet) throw Error('No Billon outlet record found.');
  closeSync(openSync(destinationPath,'wx',0o600));
  await backup(source,destinationPath);
  const copy=new DatabaseSync(destinationPath,{readOnly:true});
  try {
    if(copy.prepare('PRAGMA quick_check').get().quick_check!=='ok') throw Error('The new copy failed integrity checking.');
  } finally {copy.close();}
  console.log('Billon SQLite copy created and checked.');
} finally {source.close();}
