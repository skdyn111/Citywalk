import { DatabaseSync } from 'node:sqlite'
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {businessFile} from '../../public/paths.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const target = join(root, 'var', 'v103-test.sqlite')
// Batch2 never falls back to a previous installation.
export function liveDatabase(audience) {
  if (!['auto','personal','h5'].includes(audience)) throw environment()
  return new URL('../var/v103-'+audience+'.sqlite',import.meta.url)
}
const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')
const environment = () => Object.assign(Error('数据库路径或用途与 V10.3 入口不符'), {code:'ENVIRONMENT', status:500})

// The file, SQLite application id and config constraint must all match.
function purpose(authorized,audience) {
  if (authorized===false && audience===undefined) {
    return {app:0x43573254,env:'v103_synthetic',ddl:schema,path:target}
  }
  if (authorized!==true || !['auto','personal','h5'].includes(audience)) throw environment()
  const app = audience==='auto' ? 0x43573241 : audience==='h5'?0x43573248:0x43573250
  const env = 'v103_'+audience
  const ddl = schema.replace('0x43573254','0x'+app.toString(16)).replaceAll('v103_synthetic',env)
  return {app,env,ddl,path:fileURLToPath(liveDatabase(audience))}
}

function allowedFile(input,expected) {
  const offline = expected.path===target
  if (offline && input === ':memory:') return input
  const path = resolve(input instanceof URL ? fileURLToPath(input) : input)
  const name = relative(root, path).split(sep).join('/')
  const scratch = /^(?:db\/)?\.qa\/(?:[\w-]+\/)*[\w.-]+\.sqlite$/.test(name)
  if (path!==expected.path && !(offline && scratch)) throw environment()
  if (path===expected.path) mkdirSync(dirname(path),{recursive:true})
  // Exclude links, junctions to another tree, and aliases of an existing file.
  if (realpathSync.native(dirname(path)) !== dirname(path)) throw environment()
  const stat = lstatSync(path, {throwIfNoEntry:false})
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw environment()
  return path
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    if (typeof result?.then === 'function') throw Error('SQLite 事务内禁止等待')
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function definition(db) {
  return JSON.stringify(db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type,name").all())
}

function install(db,{app:expectedApp,env,ddl}) {
  const app = db.prepare('PRAGMA application_id').get().application_id
  const version = db.prepare('PRAGMA user_version').get().user_version
  if (app === 0 && version === 0 && !db.prepare('SELECT 1 FROM sqlite_schema').get()) {
    db.exec(ddl)
    if (db.prepare('PRAGMA application_id').get().application_id!==expectedApp ||
        db.prepare('SELECT env FROM config').get()?.env!==env) throw environment()
    return
  }
  if (app !== expectedApp || version !== 6) throw environment()
  // A copied marker alone must not turn an old or damaged file into this schema.
  const expected = new DatabaseSync(':memory:')
  try {
    expected.exec(ddl)
    if (definition(db) !== definition(expected)
        || db.prepare('SELECT env FROM config').get()?.env !== env
        || db.prepare('PRAGMA foreign_key_check').get()) throw environment()
  } finally {
    expected.close()
  }
}

export function openDatabase(file,{authorized=false,audience,publicService=false}={}) {
  const expected = purpose(authorized,audience)
  if(publicService){
    if(authorized!==true||audience!=='h5')throw environment()
    expected.path=businessFile
  }
  const db = new DatabaseSync(allowedFile(file,expected))
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;')
    transaction(db, () => install(db,expected))
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

if (import.meta.main) {
  const db = openDatabase(process.argv[2] ?? target)
  try {
    const count = db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table'").get().n
    console.log('Citywalk Batch2 独立库结构 v5 就绪，共 ' + count + ' 张表。')
  } finally {
    db.close()
  }
}
