import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { errMsg, pathExists, timestamp } from './util';

export interface DbBackupConfig {
  dataDir?: string;
}

export interface DbBackupResult {
  ok: boolean;
  action: string;
  name?: string;
  file?: string;
  size?: number;
  createdAt?: string;
  error?: string;
}

/** 数据库手动备份：对 app.db 执行 VACUUM INTO 生成一致、紧凑的 SQLite 快照，存到 data/backups/db/ */
export async function dbBackupCommand(cfg: DbBackupConfig): Promise<DbBackupResult> {
  const action = 'db-backup';
  let dest = '';
  try {
    const dataDir = String(cfg?.dataDir || '').trim();
    if (!dataDir) throw new Error('缺少 dataDir');
    const dbPath = path.join(dataDir, 'app.db');
    if (!(await pathExists(dbPath))) throw new Error('数据库文件不存在：' + dbPath);
    const backupDir = path.join(dataDir, 'backups', 'db');
    await fs.mkdir(backupDir, { recursive: true });
    let name = 'app-' + timestamp() + '.db';
    for (let i = 0; i < 5 && (await pathExists(path.join(backupDir, name))); i++) {
      name = 'app-' + timestamp() + '-' + crypto.randomBytes(2).toString('hex') + '.db';
    }
    dest = path.join(backupDir, name);
    if (await pathExists(dest)) throw new Error('备份文件已存在，请稍后重试');
    let src: DatabaseSync | null = null;
    try {
      src = new DatabaseSync(dbPath);
      src.exec('PRAGMA busy_timeout=15000');
      // 单引号转义；VACUUM INTO 读取包含 WAL 已提交数据的一致快照并写入新文件
      src.exec("VACUUM INTO '" + dest.replace(/'/g, "''") + "'");
    } finally {
      if (src) {
        try {
          src.close();
        } catch {
          // ignore
        }
      }
    }
    const st = await fs.stat(dest).catch(() => null);
    if (!st || !st.isFile() || st.size <= 0) throw new Error('备份文件生成失败');
    const fh = await fs.open(dest, 'r');
    let header = '';
    try {
      const buf = Buffer.alloc(16);
      const res = await fh.read(buf, 0, 16, 0);
      header = buf.subarray(0, res.bytesRead).toString('latin1');
    } finally {
      await fh.close();
    }
    if (header !== 'SQLite format 3\u0000') throw new Error('备份文件校验失败（非 SQLite 数据库）');
    return { ok: true, action, name, file: dest, size: st.size, createdAt: new Date().toISOString() };
  } catch (e) {
    if (dest) await fs.unlink(dest).catch(() => undefined);
    return { ok: false, action, error: errMsg(e) };
  }
}
