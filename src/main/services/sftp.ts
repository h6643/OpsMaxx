import type { WebContents } from 'electron'
import { basename, join, posix } from 'node:path'
import { statSync } from 'node:fs'
import { lstat, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import type { Client, SFTPWrapper, FileEntry, Stats } from 'ssh2'
import { acquire, release, type PooledConnection } from './ssh'
import { reserveLocalFile, safeLocalName, tempName } from './transferName'
import { LocalizedError } from '../../shared/i18n'
import { mt } from './locale'
import type {
  SftpDownloadSummary,
  SftpEntry,
  SftpResult,
  SftpUploadSummary,
  SshConnectConfig
} from '../../shared/ssh'

interface Conn {
  conn: PooledConnection
  sftp: SFTPWrapper
  /** The record revision this handle was opened against. See Server.rev. */
  rev?: number
}

// One cached SFTP connection per server id. Opened lazily on first operation.
const conns = new Map<string, Conn>()

function openSftp(client: Client): Promise<SFTPWrapper> {
  return new Promise((resolve, reject) => {
    client.sftp((err, sftp) => (err ? reject(err) : resolve(sftp)))
  })
}

async function ensure(key: string, cfg: SshConnectConfig): Promise<SFTPWrapper> {
  const existing = conns.get(key)
  // The key is the server id, so it survives an edit that makes this cached
  // handle wrong -- and the fresh cfg the caller went to the trouble of
  // building was then discarded. `rev` is what tells the two apart. Without
  // this the file browser kept listing the filesystem of the machine the
  // record used to name, however many times the user reopened it.
  if (existing && existing.rev === cfg.rev) return existing.sftp
  if (existing) sftpDisconnect(key)
  // Shares the terminal's authenticated connection, so browsing files never
  // triggers a second login.
  const conn = await acquire(cfg)
  const client = conn.client
  const sftp = await openSftp(client)
  client.on('close', () => conns.delete(key))
  conns.set(key, { conn, sftp, rev: cfg.rev })
  return sftp
}

function permString(entry: FileEntry): string {
  // longname looks like: -rw-r--r--   1 user group   1234 May  8 12:00 name
  const first = entry.longname?.split(/\s+/)[0]
  if (first && first.length >= 10) return first
  const m = entry.attrs.mode & 0o777
  return m.toString(8).padStart(4, '0')
}

function mapEntry(e: FileEntry): SftpEntry {
  const mode = e.attrs.mode
  const isDir = (mode & 0o170000) === 0o040000
  const isLink = (mode & 0o170000) === 0o120000
  return {
    name: e.filename,
    dir: isDir,
    link: isLink,
    size: e.attrs.size,
    mtime: e.attrs.mtime * 1000,
    perms: permString(e)
  }
}

export async function sftpConnect(key: string, cfg: SshConnectConfig): Promise<SftpResult<{ home: string }>> {
  try {
    const sftp = await ensure(key, cfg)
    const home = await new Promise<string>((resolve) => {
      sftp.realpath('.', (err, abs) => resolve(err ? '/' : abs))
    })
    return { ok: true, data: { home } }
  } catch (err) {
    return { ok: false, error: msg(err) }
  }
}

export async function sftpList(key: string, path: string): Promise<SftpResult<SftpEntry[]>> {
  const conn = conns.get(key)
  if (!conn) return { ok: false, error: 'not connected' }
  return new Promise((resolve) => {
    conn.sftp.readdir(path, (err, list) => {
      if (err) return resolve({ ok: false, error: err.message })
      const entries = list
        .map(mapEntry)
        .filter((e) => e.name !== '.' && e.name !== '..')
        .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
      resolve({ ok: true, data: entries })
    })
  })
}

export async function sftpRead(key: string, path: string): Promise<SftpResult<string>> {
  const conn = conns.get(key)
  if (!conn) return { ok: false, error: 'not connected' }
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    const stream = conn.sftp.createReadStream(path)
    stream.on('data', (c: Buffer) => chunks.push(c))
    stream.on('error', (e: Error) => resolve({ ok: false, error: e.message }))
    stream.on('end', () => resolve({ ok: true, data: Buffer.concat(chunks).toString('utf8') }))
  })
}

export async function sftpWrite(key: string, path: string, content: string): Promise<SftpResult> {
  const conn = conns.get(key)
  if (!conn) return { ok: false, error: 'not connected' }
  return new Promise((resolve) => {
    conn.sftp.writeFile(path, content, (err) =>
      resolve(err ? { ok: false, error: err.message } : { ok: true })
    )
  })
}

function remoteJoin(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`
}

/** One file to upload, and where it goes relative to the destination folder. */
interface UploadFile {
  local: string
  /** Relative path, `/`-separated, so a folder keeps its shape on the server. */
  rel: string
}

interface UploadTree {
  files: UploadFile[]
  /** Folders to create, parents before children, relative to the destination. */
  dirs: string[]
  /** Top-level paths that could not be read at all. */
  failed: { name: string; error: string }[]
}

/**
 * Expand what was dropped or picked into the files and folders to send.
 *
 * A folder is copied as a folder: the directory itself is created at the
 * destination and every file inside keeps its relative path. Symlinks are not
 * followed — one can lead outside the tree or back into it, and neither is what
 * "copy this folder" asked for; a link in the selection is simply not sent.
 *
 * A subtree that cannot be walked fails as a whole rather than leaving half of
 * it to appear as an empty folder.
 */
async function readUploadTree(localPaths: string[]): Promise<UploadTree> {
  const files: UploadFile[] = []
  const dirs: string[] = []
  const failed: { name: string; error: string }[] = []

  const collect = async (abs: string, rel: string, into: UploadFile[], folders: string[]): Promise<void> => {
    for (const ent of await readdir(abs, { withFileTypes: true })) {
      if (ent.isSymbolicLink()) continue
      const childAbs = join(abs, ent.name)
      const childRel = rel ? `${rel}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        folders.push(childRel)
        await collect(childAbs, childRel, into, folders)
      } else if (ent.isFile()) {
        into.push({ local: childAbs, rel: childRel })
      }
    }
  }

  for (const local of localPaths) {
    const name = basename(local)
    try {
      const st = await stat(local)
      if (st.isDirectory()) {
        const into: UploadFile[] = []
        const folders: string[] = [name]
        await collect(local, name, into, folders)
        files.push(...into)
        dirs.push(...folders)
      } else if (st.isFile()) {
        files.push({ local, rel: name })
      } else {
        // Sockets, FIFOs and device nodes are not files a transfer can copy.
        failed.push({ name, error: mt('main.sftp.foldersNotUploadable') })
      }
    } catch (err) {
      failed.push({ name, error: shown(err) })
    }
  }
  return { files, dirs, failed }
}

/** mkdir that treats "an existing directory" as success, so a folder upload merges. */
async function ensureRemoteDir(ch: SFTPWrapper, path: string): Promise<void> {
  const err = await call((cb) => ch.mkdir(path, cb))
  if (!err) return
  // Servers answer an existing path with FAILURE (4), not a distinct code.
  // What is there decides: a directory means the folder upload merges into it,
  // anything else is a real refusal.
  const [lerr, st] = await ask<Stats>((cb) => ch.lstat(path, cb))
  if (lerr || !st.isDirectory()) throw err
}

/** A folder a folder-download recreates locally, parents before children. */
interface RemoteTree {
  files: { remote: string; rel: string }[]
  dirs: string[]
}

/**
 * Walk a remote folder for a download.
 *
 * Symlinks are skipped for the same reason as uploads: the tree that gets
 * created locally is one the user pointed at, not wherever a link happens to
 * lead. Read one directory at a time, so a cancel can land between them.
 */
async function readRemoteTree(ch: SFTPWrapper, root: string, t: Transfer): Promise<RemoteTree> {
  const files: { remote: string; rel: string }[] = []
  const dirs: string[] = []
  const walk = async (dir: string, rel: string): Promise<void> => {
    const [err, list] = await Promise.race([
      ask<FileEntry[]>((cb) => ch.readdir(dir, cb)),
      t.stop
    ])
    if (err) throw err
    for (const e of list) {
      if (e.filename === '.' || e.filename === '..') continue
      const kind = e.attrs.mode & 0o170000
      if (kind === 0o120000) continue
      const childRel = rel ? `${rel}/${e.filename}` : e.filename
      if (kind === 0o040000) {
        dirs.push(childRel)
        await walk(remoteJoin(dir, e.filename), childRel)
      } else {
        files.push({ remote: remoteJoin(dir, e.filename), rel: childRel })
      }
    }
  }
  await walk(root, '')
  return { files, dirs }
}

/**
 * A local folder for a folder-download, refusing a link where a real directory
 * is expected: `mkdir` follows one, and a tree pointed at by a link is not the
 * folder the user picked.
 */
async function ensureLocalDir(path: string): Promise<void> {
  try {
    await mkdir(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
  }
  const st = await lstat(path)
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(path)
}

// fastPut and fastGet stream the file in parallel chunks rather than buffering
// it in memory, so moving a multi-GB archive either way is fine.
function xfer(
  sftp: SFTPWrapper,
  way: 'put' | 'get',
  from: string,
  to: string,
  onStep: (transferred: number, total: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    let reported = 0
    const opts = {
      // step fires per chunk; throttled to 512 KiB so a large file does not
      // flood the renderer with IPC messages.
      step: (transferred: number, _chunk: number, total: number) => {
        if (transferred === total || transferred - reported >= 512 * 1024) {
          reported = transferred
          onStep(transferred, total)
        }
      }
    }
    const done = (err?: Error | null): void => (err ? reject(err) : resolve())
    if (way === 'put') sftp.fastPut(from, to, opts, done)
    else sftp.fastGet(from, to, opts, done)
  })
}

function progressSender(
  wc: WebContents,
  key: string,
  name: string,
  index: number,
  count: number,
  direction: 'up' | 'down'
): (transferred: number, total: number) => void {
  return (transferred, total) => {
    if (!wc.isDestroyed()) wc.send('sftp:progress', { key, name, transferred, total, index, count, direction })
  }
}

interface Transfer {
  cancelled: boolean
  /**
   * True while an upload is being swapped into place. That swap is the commit
   * point: once the old file has been moved aside, stopping half-way leaves the
   * user's file under a name they do not know. So a Cancel that lands then is
   * recorded, and the channel is closed only once the swap has finished.
   *
   * The price: on a link that stalls during the swap itself — two or three
   * renames, one round trip each — Cancel waits for it like everything else
   * on that connection. Accepted, because the alternative is abandoning the
   * user's file half-moved.
   */
  committing: boolean
  /** This transfer's own channel, once open. */
  ch?: SFTPWrapper
  /**
   * Rejects the moment the transfer is cancelled.
   *
   * Every wait inside a transfer — except the swap above — is raced against
   * it, because ending a channel only SENDS a close: the requests in flight
   * fail when the server answers it, and on a stalled link that is never.
   * Without the race, Cancel on a dead connection would sit there as long as
   * the connection did, and so would everything queued behind it.
   */
  stop: Promise<never>
  cancel: () => void
}

// The transfer running on each key. One at a time per key: the Files view
// queues the rest, and a second view on the same server is refused rather
// than allowed to take over the slot Cancel looks in.
const running = new Map<string, Transfer>()

// Upload and download only: both are the Files view's, so their results are said in its language.
const busy = (): SftpResult<never> => ({ ok: false, error: mt('main.sftp.transferBusy') })

// Registered synchronously, before any await, so two calls cannot both see an
// empty slot.
function begin(key: string): Transfer {
  let reject!: (err: Error) => void
  const stop = new Promise<never>((_, r) => (reject = r))
  // Nothing may be racing it yet when a cancel lands.
  stop.catch(() => {})
  const t: Transfer = {
    cancelled: false,
    committing: false,
    stop,
    cancel: () => {
      t.cancelled = true
      if (!t.committing) t.ch?.end()
      reject(new Error('cancelled'))
    }
  }
  running.set(key, t)
  return t
}

function finish(key: string, t: Transfer): void {
  if (running.get(key) === t) running.delete(key)
  t.ch?.end()
}


/**
 * A channel of this transfer's own, on the server's existing connection.
 *
 * Not the cached one every other call on the key uses. ssh2's fastPut and
 * fastGet take no abort signal, so Cancel works by closing the channel under
 * them — and the cached channel is also carrying the external editor's
 * auto-save and the inline editor's writes, both of which truncate before they
 * write. Closing THAT one could leave a half-saved config on the server.
 *
 * The cost is one more session on the connection, and sshd's MaxSessions
 * (10 by default) is shared with every terminal on it. A refusal is said as
 * that rather than as ssh2's "Channel open failure", and the transfer does not
 * fall back to the shared channel: that would bring back the problem above.
 */
async function channelFor(conn: Conn, t: Transfer): Promise<SFTPWrapper> {
  const ch = await Promise.race([
    openSftp(conn.conn.client).then(
      (c) => {
        // Cancelled while it was opening: nothing will ever end it otherwise.
        if (t.cancelled) c.end()
        return c
      },
      (err) => {
        throw /channel open failure/i.test(msg(err)) ? new LocalizedError('main.sftp.sessionLimit') : err
      }
    ),
    t.stop
  ])
  t.ch = ch
  return ch
}

/** Stop the transfer running on this key. Anything queued is the view's. */
export function sftpCancel(key: string): void {
  running.get(key)?.cancel()
}

const MISSING_CODE = 2 // SFTP status NO_SUCH_FILE
const isMissing = (err: unknown): boolean => (err as { code?: number } | null)?.code === MISSING_CODE

/**
 * The swap could not be completed or undone, so files are sitting under
 * temporary names. `keep` is every one of them: none may be cleaned up.
 */
class Stranded extends LocalizedError {
  constructor(
    vars: { target: string; old: string; tmp: string },
    readonly keep: string[]
  ) {
    super('main.sftp.stranded', vars)
  }
}

const call = (run: (cb: (err?: Error | null) => void) => void): Promise<Error | null> =>
  new Promise((resolve) => run((err) => resolve(err ?? null)))

/**
 * Move a finished upload over its target. Resolves with any file it had to
 * leave behind.
 *
 * posix-rename replaces in one step. A server without the extension — Windows
 * OpenSSH, proftpd's mod_sftp — only has plain rename, which refuses to
 * replace an existing file. Deleting the target first and then renaming loses
 * both copies if the rename fails. So the old file is moved ASIDE, the upload
 * is renamed into place, and only then is the old one deleted; a failed rename
 * puts it back. If even that fails, both names are reported and nothing is
 * deleted.
 */
async function replace(sftp: SFTPWrapper, tmp: string, target: string, name: string): Promise<string[]> {
  try {
    const err = await call((cb) => sftp.ext_openssh_rename(tmp, target, cb))
    if (err) throw err
    return []
  } catch (err) {
    // ssh2 throws synchronously when the server lacks the extension; any
    // other error is a real failure of the rename itself.
    if (!/does not support/i.test(msg(err))) throw err
  }
  const old = remoteJoin(posix.dirname(target), tempName(name, 'old'))
  const aside = await call((cb) => sftp.rename(target, old, cb))
  if (aside && !isMissing(aside)) throw aside
  const hadOld = !aside
  const into = await call((cb) => sftp.rename(tmp, target, cb))
  if (!into) {
    if (hadOld && (await call((cb) => sftp.unlink(old, cb)))) return [old]
    return []
  }
  if (!hadOld) throw into
  const back = await call((cb) => sftp.rename(old, target, cb))
  if (!back) throw into
  throw new Stranded({ target, old, tmp }, [tmp, old])
}

// Remove a remote file this transfer created, giving up after a few seconds:
// a Cancel on a stalled link has to come back, and says what it left instead.
// "No such file" is success — the rename may have landed first.
function removeRemote(sftp: SFTPWrapper, path: string): Promise<boolean> {
  return Promise.race([
    new Promise<boolean>((resolve) => sftp.unlink(path, (err) => resolve(!err || isMissing(err)))),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000))
  ])
}

const DENIED_CODE = 3 // SFTP status PERMISSION_DENIED
const UNSUPPORTED_CODE = 8 // SFTP status OP_UNSUPPORTED

// An ssh2 callback that also carries a value, as a promise of [error, value].
function ask<T>(run: (cb: (err: Error | null | undefined, v: T) => void) => void): Promise<[Error | null, T]> {
  return new Promise((resolve) => run((err, v) => resolve([err ?? null, v])))
}

/** Where an upload goes, and how it gets there. */
interface UploadPlan {
  /** The file being replaced, with any symlinks to it followed. */
  target: string
  /** The temporary file the upload is written to, when not in place. */
  tmp?: string
  /** Why it cannot be replaced by a new copy; nothing is left open when set. */
  needs?: 'dir' | 'owner'
}

/**
 * Decide how an upload onto `path` will be written, before a byte is moved.
 *
 * Normally to a temporary file beside the target that `replace` swaps in when
 * it is complete. But a rename replaces a FILE, where the in-place write this
 * used to be did not, and three things that write kept are kept here:
 *
 *  - A symlink (sites-enabled/foo) is followed to the file it names, and that
 *    file is replaced — not the link, which a rename would turn into a regular
 *    file.
 *  - The new copy gets the old one's permissions, so deploy.sh stays 0755
 *    rather than the server's umask default, and its owner and group. When
 *    they cannot be given, the copy is not made: the file would silently
 *    become the uploader's. `needs: 'owner'`.
 *  - A writable file in a folder that is not writable cannot have a temporary
 *    file beside it. `needs: 'dir'`.
 *
 * Either `needs` goes back to the view, which asks before overwriting in
 * place and sends the file again with `inPlace`. The temporary file is created
 * empty here with `wx` and its attributes set on the handle, so every check
 * is done before the upload starts rather than after it has finished.
 */
async function planUpload(ch: SFTPWrapper, path: string, inPlace: boolean): Promise<UploadPlan> {
  let target = path
  let existing: Stats | undefined
  for (let hops = 0; ; hops++) {
    const [err, st] = await ask<Stats>((cb) => ch.lstat(target, cb))
    // Missing, or a dangling link: writing through it creates what it names,
    // which is what the in-place write did.
    if (err && isMissing(err)) break
    if (err) throw err
    if (!st.isSymbolicLink()) {
      existing = st
      break
    }
    if (hops === 40) throw new LocalizedError('main.sftp.symlinkLoop')
    const [lerr, link] = await ask<string>((cb) => ch.readlink(target, cb))
    if (lerr) throw lerr
    target = posix.resolve(posix.dirname(target), link)
  }
  if (inPlace) return { target }

  const tmp = remoteJoin(posix.dirname(target), tempName(posix.basename(target)))
  const [oerr, handle] = await ask<Buffer>((cb) => ch.open(tmp, 'wx', cb))
  if (oerr) {
    if (existing && (oerr as { code?: number }).code === DENIED_CODE) return { target, needs: 'dir' }
    throw oerr
  }
  let needs: UploadPlan['needs']
  if (existing) {
    const old = existing
    // A server with no POSIX modes — some Windows OpenSSH builds — answers
    // these with OP_UNSUPPORTED. There is nothing to preserve there, so the
    // swap goes ahead; asking about every overwrite on such a server would
    // only teach people to click through. Anything else is a refusal, and
    // means the new copy would differ from the file it replaces.
    const refused = (err: Error | null): boolean => !!err && (err as { code?: number }).code !== UNSUPPORTED_CODE
    const chmod = await call((cb) => ch.fchmod(handle, old.mode & 0o7777, cb))
    const [serr, mine] = await ask<Stats>((cb) => ch.fstat(handle, cb))
    const chown =
      serr || (mine.uid === old.uid && mine.gid === old.gid)
        ? null
        : await call((cb) => ch.fchown(handle, old.uid, old.gid, cb))
    if (refused(chmod) || refused(serr) || refused(chown)) needs = 'owner'
  }
  await call((cb) => ch.close(handle, cb))
  if (needs) {
    await call((cb) => ch.unlink(tmp, cb))
    return { target, needs }
  }
  return { target, tmp }
}

// Uploads local files into a remote directory, one at a time so progress is
// meaningful and a failure part-way through still reports what did land.
//
// Each file goes to a temporary name and is swapped over the target only once
// it is complete, so a cancelled or failed upload never leaves the target
// truncated — the file that was there before is untouched until the last step.
// `inPlace` names the files the user has agreed may be overwritten directly
// instead, because planUpload found they cannot be swapped.
export async function sftpUpload(
  wc: WebContents,
  key: string,
  localPaths: string[],
  remoteDir: string,
  inPlace: string[] = []
): Promise<SftpResult<SftpUploadSummary>> {
  const conn = conns.get(key)
  if (!conn) return { ok: false, error: mt('main.sftp.notConnected') }
  // Every path below is resolved with posix.resolve, which falls back to THIS
  // machine's working directory for a relative one. The view always sends the
  // absolute directory it lists, so anything else is refused.
  if (!posix.isAbsolute(remoteDir)) return { ok: false, error: mt('main.sftp.notAbsolute', { path: remoteDir }) }
  if (running.has(key)) return busy()
  const t = begin(key)

  const uploaded: string[] = []
  const failed: { name: string; error: string }[] = []
  const leftover: string[] = []
  const needsInPlace: { name: string; reason: 'dir' | 'owner' }[] = []
  const incomplete: string[] = []
  // A folder arrives as the files inside it; the walk happens before the
  // channel opens so a path that cannot be read fails without a session.
  const tree = await readUploadTree(localPaths)
  failed.push(...tree.failed)

  try {
    const ch = await channelFor(conn, t)
    // Parents before children: SFTP's mkdir makes one level, and the tree is in
    // traversal order. A directory that cannot be created is reported once and
    // its files are left to fail on their own rather than silently vanishing.
    const badDirs: string[] = []
    for (const rel of tree.dirs) {
      if (t.cancelled) break
      // A subtree already reported is not worth a second error per file.
      if (badDirs.some((d) => rel.startsWith(`${d}/`))) continue
      try {
        await Promise.race([ensureRemoteDir(ch, remoteJoin(remoteDir, rel)), t.stop])
      } catch (err) {
        if (t.cancelled) break
        badDirs.push(rel)
        failed.push({ name: rel, error: shown(err) })
      }
    }
    const files = tree.files.filter((f) => !badDirs.some((d) => f.rel.startsWith(`${d}/`)))
    for (let i = 0; i < files.length && !t.cancelled; i++) {
      const { local, rel: name } = files[i]
      const send = progressSender(wc, key, name, i + 1, files.length, 'up')
      let planning: Promise<UploadPlan> | undefined
      let plan: UploadPlan | undefined
      let put: Promise<void> | undefined
      try {
        planning = planUpload(ch, remoteJoin(remoteDir, name), inPlace.includes(name))
        plan = await Promise.race([planning, t.stop])
        if (plan.needs) {
          needsInPlace.push({ name, reason: plan.needs })
          continue
        }
        send(0, statSync(local).size)
        put = xfer(ch, 'put', local, plan.tmp ?? plan.target, send)
        await Promise.race([put, t.stop])
        if (plan.tmp) {
          // Not raced against Cancel: see Transfer.committing.
          t.committing = true
          try {
            leftover.push(...(await replace(ch, plan.tmp, plan.target, posix.basename(plan.target))))
          } finally {
            t.committing = false
            if (t.cancelled) ch.end()
          }
        }
        uploaded.push(name)
      } catch (err) {
        if (err instanceof Stranded) leftover.push(...err.keep)
        else if (plan && !plan.tmp) {
          // Overwritten in place, as agreed, and stopped part-way.
          if (put) incomplete.push(plan.target)
        } else {
          // The temporary file is this upload's and nothing else holds the
          // data in it. After a cancel the transfer's own channel is closing,
          // so the cached one does the removing — and does it again once the
          // cut-off work settles, because an open already on the wire can
          // create the file after the first removal has run. That includes
          // planning, which creates the file before the upload starts.
          const remove = (partial: string): Promise<boolean> => {
            const sftp = t.cancelled ? conns.get(key)?.sftp : ch
            return sftp ? removeRemote(sftp, partial) : Promise.resolve(false)
          }
          const partial = plan?.tmp
          if (partial) {
            if (!(await remove(partial))) leftover.push(partial)
            const again = (): Promise<boolean> => remove(partial)
            if (t.cancelled) void put?.then(again, again)
          } else if (t.cancelled)
            void planning?.then(
              (p) => (p.tmp ? remove(p.tmp) : undefined),
              () => {}
            )
        }
        if (t.cancelled) break
        failed.push({ name, error: shown(err) })
      }
    }
  } catch (err) {
    if (!t.cancelled) return { ok: false, error: shown(err) }
  } finally {
    finish(key, t)
  }

  const some = <T,>(xs: T[]): T[] | undefined => (xs.length ? xs : undefined)
  return {
    ok: failed.length === 0 && !t.cancelled,
    error: failed.length ? `${failed[0].name}: ${failed[0].error}` : undefined,
    data: {
      uploaded,
      failed,
      total: tree.files.length,
      cancelled: t.cancelled || undefined,
      leftover: some(leftover),
      needsInPlace: some(needsInPlace),
      incomplete: some(incomplete)
    }
  }
}

/**
 * Downloads remote files and folders into a local folder the user picked.
 *
 * The folder is checked by the IPC handler against the ones the native picker
 * returned; this only ever creates files and directories inside it. A folder is
 * recreated under its own name and walked, so a download keeps its shape. Every
 * name is the server's, so each is cleaned by safeLocalName and reserved
 * without replacing anything already there (transferName.ts).
 */
export async function sftpDownload(
  wc: WebContents,
  key: string,
  remotePaths: string[],
  localDir: string
): Promise<SftpResult<SftpDownloadSummary>> {
  const conn = conns.get(key)
  if (!conn) return { ok: false, error: mt('main.sftp.notConnected') }
  if (running.has(key)) return busy()
  const t = begin(key)

  const saved: string[] = []
  const failed: { name: string; error: string }[] = []
  const leftover: string[] = []
  /** Files to fetch, with the local folder each already has created for it. */
  const jobs: { remote: string; rel: string; to: string }[] = []
  /** Local folders to create before any file goes into them. */
  const dirs: { path: string; rel: string }[] = []

  try {
    const ch = await channelFor(conn, t)
    for (const remote of remotePaths) {
      if (t.cancelled) break
      const remoteName = posix.basename(remote)
      const name = safeLocalName(remoteName)
      if (!name) {
        failed.push({ name: remoteName, error: mt('main.sftp.nameNotSavable') })
        continue
      }
      // A path that cannot be stat'ed is treated as a file: the transfer itself
      // then reports the real failure, which is what a single file used to do.
      const [lerr, st] = await Promise.race([ask<Stats>((cb) => ch.lstat(remote, cb)), t.stop])
      if (!lerr && st.isDirectory()) {
        // A folder: recreate it under the picked one and walk it. The walk runs
        // here so a reader that refuses a directory fails before anything on
        // disk is created for it.
        const to = join(localDir, name)
        try {
          const tree = await readRemoteTree(ch, remote, t)
          dirs.push({ path: to, rel: name })
          for (const rel of tree.dirs) {
            const parts = rel.split('/')
            // Every component of a remote name is cleaned before it becomes a
            // local one; a component with nothing usable refuses that subtree.
            const clean = parts.map((p) => safeLocalName(p))
            if (clean.some((p) => p === null)) {
              failed.push({ name: rel, error: mt('main.sftp.nameNotSavable') })
              continue
            }
            dirs.push({ path: join(to, ...(clean as string[])), rel: `${name}/${rel}` })
          }
          for (const f of tree.files) {
            const parts = f.rel.split('/')
            const file = safeLocalName(parts.pop() as string)
            const cleanDirs = parts.map((p) => safeLocalName(p))
            if (!file || cleanDirs.some((p) => p === null)) {
              failed.push({ name: `${name}/${f.rel}`, error: mt('main.sftp.nameNotSavable') })
              continue
            }
            jobs.push({
              remote: f.remote,
              rel: `${name}/${f.rel}`,
              to: join(to, ...(cleanDirs as string[]))
            })
          }
        } catch (err) {
          if (t.cancelled) break
          failed.push({ name: remoteName, error: shown(err) })
        }
        continue
      }
      jobs.push({ remote, rel: name, to: localDir })
    }

    // Parents before children, and a directory that cannot be made takes its
    // files with it rather than leaving them to fail one by one.
    const badDirs: { path: string; rel: string }[] = []
    for (const d of dirs) {
      if (t.cancelled) break
      if (badDirs.some((b) => d.rel.startsWith(`${b.rel}/`))) continue
      try {
        await Promise.race([ensureLocalDir(d.path), t.stop])
      } catch (err) {
        if (t.cancelled) break
        badDirs.push(d)
        failed.push({ name: d.rel, error: shown(err) })
      }
    }
    const wanted = jobs.filter((j) => !badDirs.some((b) => j.rel.startsWith(`${b.rel}/`)))

    for (let i = 0; i < wanted.length && !t.cancelled; i++) {
      const { remote, rel, to } = wanted[i]
      const remoteName = posix.basename(remote)
      let target: string | undefined
      let tmp: string | undefined
      let get: Promise<void> | undefined
      try {
        target = await reserveLocalFile(to, safeLocalName(remoteName) as string)
        // fastGet opens its destination by path with 'w', which follows a
        // symlink. So it writes to a fresh name nobody can predict, and the
        // finished file is renamed over the placeholder — a rename replaces
        // whatever is at that path, even a link swapped in meanwhile, rather
        // than writing through it.
        tmp = join(to, tempName(basename(target)))
        const send = progressSender(wc, key, rel, i + 1, wanted.length, 'down')
        get = xfer(ch, 'get', remote, tmp, send)
        await Promise.race([get, t.stop])
        await rename(tmp, target)
        saved.push(rel)
      } catch (err) {
        // Both files are ours: the placeholder reserveLocalFile created, and
        // the partial download beside it. Retried because on Windows fastGet
        // may still hold the partial open for a moment after a cancel, and
        // guarded because a file that will not go must not end the batch —
        // it is reported instead.
        for (const p of [tmp, target])
          if (p) await rm(p, { force: true, maxRetries: 3 }).catch(() => leftover.push(p))
        // A cancelled fastGet can still write to its file after the removal
        // above, until the channel close is answered. Once it settles, again.
        const partial = tmp
        if (t.cancelled && partial) {
          const again = (): Promise<void> => rm(partial, { force: true, maxRetries: 3 }).catch(() => {})
          void get?.then(again, again)
        }
        if (t.cancelled) break
        failed.push({ name: rel, error: shown(err) })
      }
    }
  } catch (err) {
    if (!t.cancelled) return { ok: false, error: shown(err) }
  } finally {
    finish(key, t)
  }

  return {
    ok: failed.length === 0 && !t.cancelled,
    error: failed.length ? `${failed[0].name}: ${failed[0].error}` : undefined,
    data: {
      saved,
      failed,
      total: jobs.length,
      cancelled: t.cancelled || undefined,
      leftover: leftover.length ? leftover : undefined
    }
  }
}

export async function sftpMkdir(key: string, path: string): Promise<SftpResult> {
  return op(key, (sftp, done) => sftp.mkdir(path, done))
}

export async function sftpRename(key: string, from: string, to: string): Promise<SftpResult> {
  return op(key, (sftp, done) => sftp.rename(from, to, done))
}

// lstat, not stat: a symlink is reported as a link, never as what it points at.
export async function sftpIsDirectory(key: string, path: string): Promise<SftpResult<boolean>> {
  const conn = conns.get(key)
  if (!conn) return { ok: false, error: 'not connected' }
  return new Promise((resolve) => {
    conn.sftp.lstat(path, (err, st) => resolve(err ? { ok: false, error: err.message } : { ok: true, data: st.isDirectory() }))
  })
}

/**
 * Remove a folder and everything in it.
 *
 * SFTP's own rmdir refuses a directory with anything in it, which read as
 * "folders cannot be deleted" — the command failed with the server's bare
 * "Failure". Deleting a folder means deleting what is inside, so the tree is
 * walked. Symlinks are UNLINKED, never followed: one can point anywhere on the
 * server, and removing a folder is not permission to walk out of it.
 *
 * The view asks for one confirmation naming the folder; this is the same act,
 * done recursively rather than half-way.
 */
async function removeTree(sftp: SFTPWrapper, path: string): Promise<void> {
  const [err, list] = await ask<FileEntry[]>((cb) => sftp.readdir(path, cb))
  if (err) throw err
  for (const e of list) {
    if (e.filename === '.' || e.filename === '..') continue
    const child = remoteJoin(path, e.filename)
    if ((e.attrs.mode & 0o170000) === 0o040000) {
      await removeTree(sftp, child)
      continue
    }
    const uerr = await call((cb) => sftp.unlink(child, cb))
    // Already gone is what was asked for.
    if (uerr && !isMissing(uerr)) throw uerr
  }
  const derr = await call((cb) => sftp.rmdir(path, cb))
  if (derr && !isMissing(derr)) throw derr
}

export async function sftpDelete(key: string, path: string, dir: boolean): Promise<SftpResult> {
  const conn = conns.get(key)
  if (!conn) return { ok: false, error: 'not connected' }
  try {
    if (dir) await removeTree(conn.sftp, path)
    else {
      const err = await call((cb) => conn.sftp.unlink(path, cb))
      if (err) return { ok: false, error: err.message }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: msg(err) }
  }
}

export function sftpDisconnect(key: string): void {
  const conn = conns.get(key)
  if (!conn) return
  {
    try {
      release(conn.conn)
    } catch {
      /* ignore */
    }
  }
  conns.delete(key)
}

export function sftpDisposeAll(): void {
  for (const k of [...conns.keys()]) sftpDisconnect(k)
}

function op(key: string, run: (sftp: SFTPWrapper, done: (err?: Error | null) => void) => void): Promise<SftpResult> {
  const conn = conns.get(key)
  if (!conn) return Promise.resolve({ ok: false, error: 'not connected' })
  return new Promise((resolve) => {
    run(conn.sftp, (err) => resolve(err ? { ok: false, error: err.message } : { ok: true }))
  })
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** msg for a result only the Files view reads: ours in the user's language, the server's as it said it. */
function shown(err: unknown): string {
  return err instanceof LocalizedError ? mt(err.key, err.vars) : msg(err)
}
