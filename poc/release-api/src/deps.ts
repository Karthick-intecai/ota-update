import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { Blobs } from './storage.ts';

export interface Deps {
  db: Db;
  blobs: Blobs;
  config: Config;
}

export const SAFE_APP_ID = /^[A-Za-z0-9._-]{1,64}$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;
