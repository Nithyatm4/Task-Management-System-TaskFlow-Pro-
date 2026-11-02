'use strict';

/**
 * Attachment storage.
 *
 * The original upload middleware decided on the client-supplied MIME type with
 * an `OR` condition and kept the client's file extension, which allowed an
 * `.html` file to be stored and then served as `text/html` (SEC-02).
 *
 * This module inverts the decision:
 *   - the extension must be on an explicit allow-list;
 *   - the file's magic bytes must match that extension;
 *   - the stored name is a random opaque id plus a SERVER-chosen extension, so
 *     whatever the client sent can never influence how the file is served.
 */

const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');
const ApiError = require('../utils/ApiError');

const MAX_BYTES = config.uploads.maxFileSizeBytes;

/** extension → the magic-byte families that are acceptable for it */
const ALLOWED = {
  '.jpg': ['jpeg'],
  '.jpeg': ['jpeg'],
  '.png': ['png'],
  '.gif': ['gif'],
  '.pdf': ['pdf'],
  '.doc': ['ole'],
  '.xls': ['ole'],
  '.docx': ['zip'],
  '.xlsx': ['zip'],
  '.zip': ['zip'],
  '.mp4': ['mp4'],
  '.txt': ['text'],
};

const SIGNATURES = {
  jpeg: [[0xff, 0xd8, 0xff]],
  png: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  gif: [[0x47, 0x49, 0x46, 0x38]],
  pdf: [[0x25, 0x50, 0x44, 0x46]],
  zip: [
    [0x50, 0x4b, 0x03, 0x04],
    [0x50, 0x4b, 0x05, 0x06],
    [0x50, 0x4b, 0x07, 0x08],
  ],
  ole: [[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]],
};

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.txt': 'text/plain',
};

function startsWith(buffer, bytes) {
  if (buffer.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i += 1) {
    if (buffer[i] !== bytes[i]) return false;
  }
  return true;
}

/** Detect the content family from the first bytes of the buffer. */
function detectFamily(buffer) {
  for (const [family, signatures] of Object.entries(SIGNATURES)) {
    if (signatures.some((signature) => startsWith(buffer, signature))) return family;
  }

  // ISO-BMFF (mp4): bytes 4..8 are 'ftyp'
  if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') return 'mp4';

  // Plain text: valid UTF-8 with no NUL bytes.
  if (buffer.length > 0 && !buffer.includes(0x00)) {
    try {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      decoder.decode(buffer.subarray(0, Math.min(buffer.length, 4096)));
      return 'text';
    } catch {
      return 'unknown';
    }
  }

  return 'unknown';
}

/** Normalise the client filename to a safe *display* name (never used on disk). */
function sanitiseDisplayName(originalName) {
  const base = path.basename(String(originalName || 'file'));
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]/g, '_')
    .trim();

  return (cleaned || 'file').slice(0, 255);
}

/**
 * Validate and persist an uploaded buffer.
 *
 * @param {{ originalname: string, buffer: Buffer, size: number, mimetype: string }} file
 * @returns {Promise<{ displayName: string, storedName: string, relativePath: string, absolutePath: string, size: number, mimeType: string, extension: string }>}
 */
async function persist(file) {
  if (!file || !file.buffer) {
    throw ApiError.badRequest('No file was uploaded', undefined, 'FILE_MISSING');
  }

  if (file.size > MAX_BYTES) {
    throw ApiError.payloadTooLarge(
      `Files must be smaller than ${Math.round(MAX_BYTES / (1024 * 1024))} MB`,
      'FILE_TOO_LARGE'
    );
  }

  const displayName = sanitiseDisplayName(file.originalname);
  const extension = path.extname(displayName).toLowerCase();

  if (!Object.prototype.hasOwnProperty.call(ALLOWED, extension)) {
    throw new ApiError(
      415,
      'UNSUPPORTED_FILE_TYPE',
      `Files of type "${extension || 'unknown'}" are not accepted. Allowed: ${Object.keys(ALLOWED).join(', ')}`
    );
  }

  const family = detectFamily(file.buffer);
  if (!ALLOWED[extension].includes(family)) {
    throw new ApiError(
      415,
      'FILE_CONTENT_MISMATCH',
      'The file content does not match its extension',
      { meta: { extension, detected: family } }
    );
  }

  const storedName = `${crypto.randomUUID()}${extension}`;
  const absolutePath = path.join(config.uploads.root, storedName);
  const relativePath = `uploads/${storedName}`;

  await fs.mkdir(config.uploads.root, { recursive: true });
  await fs.writeFile(absolutePath, file.buffer, { flag: 'wx', mode: 0o640 });

  return {
    displayName,
    storedName,
    relativePath,
    absolutePath,
    size: file.size,
    mimeType: MIME_BY_EXT[extension] || 'application/octet-stream',
    extension,
  };
}

/**
 * Remove a stored file.
 * Accepts the absolute path or the `uploads/<name>` value stored in the
 * database, and resolves both against the configured upload root so a crafted
 * value can never escape that directory.
 */
async function remove(storedPath) {
  if (!storedPath) return false;

  const fileName = path.basename(String(storedPath).replace(/\\/g, '/'));
  if (!fileName || fileName === '.' || fileName === '..') return false;

  const absolutePath = path.join(config.uploads.root, fileName);

  try {
    await fs.unlink(absolutePath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

module.exports = {
  persist,
  remove,
  sanitiseDisplayName,
  detectFamily,
  ALLOWED_EXTENSIONS: Object.keys(ALLOWED),
  MAX_BYTES,
};
