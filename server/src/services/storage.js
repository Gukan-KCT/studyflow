import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { config } from '../config.js';
import { badRequest } from '../errors.js';

/**
 * Storage keys are ALWAYS generated server-side (uuid-based, fixed prefixes),
 * so path traversal cannot occur through user input. The local driver still
 * resolves and validates every key against the storage root as defense in
 * depth, and the same interface is implemented for any S3-compatible bucket.
 */

function safeJoinLocal(root, key) {
  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(normalizedRoot, key);
  if (resolved !== normalizedRoot && !resolved.startsWith(normalizedRoot + path.sep)) {
    throw badRequest('Invalid storage key');
  }
  return resolved;
}

const localDriver = {
  name: 'local',
  async put(key, buffer /* , contentType */) {
    const dest = safeJoinLocal(config.storage.localPath, key);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, buffer);
  },
  async get(key) {
    return fs.readFile(safeJoinLocal(config.storage.localPath, key));
  },
  async delete(key) {
    await fs.rm(safeJoinLocal(config.storage.localPath, key), { force: true });
  },
};

const s3Driver = {
  name: 's3',
  client: null,
  getClient() {
    if (!this.client) {
      const { endpoint, region, accessKeyId, secretAccessKey } = config.storage.s3;
      if (!config.storage.s3.bucket || !accessKeyId || !secretAccessKey) {
        throw badRequest('S3 storage is not fully configured (bucket/credentials missing)');
      }
      this.client = new S3Client({
        region,
        ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
        credentials: { accessKeyId, secretAccessKey },
      });
    }
    return this.client;
  },
  async put(key, buffer, contentType) {
    await this.getClient().send(
      new PutObjectCommand({
        Bucket: config.storage.s3.bucket,
        Key: key,
        Body: buffer,
        ContentType: contentType,
      })
    );
  },
  async get(key) {
    const res = await this.getClient().send(
      new GetObjectCommand({ Bucket: config.storage.s3.bucket, Key: key })
    );
    return Buffer.from(await res.Body.transformToByteArray());
  },
  async delete(key) {
    await this.getClient().send(
      new DeleteObjectCommand({ Bucket: config.storage.s3.bucket, Key: key })
    );
  },
};

export const storage = config.storage.driver === 's3' ? s3Driver : localDriver;

/** Provider-independent, server-generated key. Original filenames live in the DB only. */
export function generateStorageKey(userId, ext) {
  return `docs/${userId}/${randomUUID()}.${ext}`;
}
//
