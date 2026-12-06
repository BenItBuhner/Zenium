// Seeds what a real browser cannot be driven to make without a person – a saved login and a
// custom search engine – into a real Chromium-family profile that browser made, the way the
// browser itself writes them: the login sealed with the profile's own key (`Local State`'s
// DPAPI-sealed AES-256-GCM key on Windows), the engine as a `keywords` row.
//
//   node seed-real-profile.mjs "<User Data dir>" [profile]
import { execFileSync } from 'node:child_process'
import { webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const [userData, profile = 'Default'] = process.argv.slice(2)
const localState = JSON.parse(readFileSync(join(userData, 'Local State'), 'utf8'))
const wrapped = Buffer.from(localState.os_crypt.encrypted_key, 'base64').subarray(5)
const script =
  'Add-Type -AssemblyName System.Security;' +
  '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());' +
  "$o=[Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser');" +
  '[Console]::Out.Write([Convert]::ToBase64String($o))'
const raw = Buffer.from(
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    input: wrapped.toString('base64')
  })
    .toString()
    .trim(),
  'base64'
)
const key = await webcrypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
const nonce = webcrypto.getRandomValues(new Uint8Array(12))
const sealed = new Uint8Array(
  await webcrypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    key,
    new TextEncoder().encode('correct horse battery staple')
  )
)
const value = Buffer.concat([Buffer.from('v10'), nonce, sealed])
const now = (BigInt(Date.now()) * 1000n + 11_644_473_600_000_000n).toString()

const logins = new DatabaseSync(join(userData, profile, 'Login Data'))
// Every column the profile's schema has, NOT NULL ones given a value of their type.
const loginRow = {
  origin_url: 'https://mail.localhost/',
  action_url: '',
  username_element: '',
  username_value: 'bennett',
  password_element: '',
  password_value: value,
  submit_element: '',
  signon_realm: 'https://mail.localhost/',
  date_created: now,
  blacklisted_by_user: 0,
  scheme: 0,
  password_type: 0,
  times_used: 1,
  date_last_used: now,
  date_password_modified: now
}
const loginColumns = logins.prepare('PRAGMA table_info(logins)').all()
for (const c of loginColumns)
  if (c.notnull && c.dflt_value === null && !(c.name in loginRow) && !c.pk)
    loginRow[c.name] = /BLOB/i.test(c.type) ? Buffer.alloc(0) : /INT/i.test(c.type) ? 0 : ''
const loginKeys = Object.keys(loginRow).filter((k) => loginColumns.some((c) => c.name === k))
logins
  .prepare(
    `INSERT INTO logins (${loginKeys.join(',')}) VALUES (${loginKeys.map(() => '?').join(',')})`
  )
  .run(...loginKeys.map((k) => loginRow[k]))
logins.close()

const web = new DatabaseSync(join(userData, profile, 'Web Data'))
const columns = web
  .prepare('PRAGMA table_info(keywords)')
  .all()
  .map((c) => c.name)
const row = {
  short_name: 'Zenium Docs',
  keyword: 'zd',
  url: 'https://docs.localhost/search?q={searchTerms}',
  favicon_url: '',
  safe_for_autoreplace: 0,
  prepopulate_id: 0,
  date_created: 0,
  last_modified: 0,
  input_encodings: '',
  sync_guid: 'zenium-seed',
  is_active: 1
}
const keys = Object.keys(row).filter((k) => columns.includes(k))
web
  .prepare(`INSERT INTO keywords (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
  .run(...keys.map((k) => row[k]))
web.close()
console.log(
  `seeded a login (value ${value[0] === 0x76 ? 'v10' : '?'}) and a search engine into ${userData}`
)
