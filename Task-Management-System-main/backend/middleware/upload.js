'use strict';

/**
 * Upload middleware.
 *
 * Uses memory storage so the bytes can be inspected *before* anything touches
 * the filesystem. Validation and persistence happen in
 * services/storage.service.js; this file only needs to bound the request.
 */

const multer = require('multer');
const config = require('../config');
const ApiError = require('../utils/ApiError');
const storage = require('../services/storage.service');

const multerInstance = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.uploads.maxFileSizeBytes,
    files: 1,
    fields: 20,
  },
  fileFilter(req, file, callback) {
    // Cheap pre-filter: reject obviously disallowed extensions before buffering
    // up to 10 MB. The authoritative check (magic bytes) runs after buffering.
    const lower = String(file.originalname || '').toLowerCase();
    const extension = lower.slice(lower.lastIndexOf('.'));
    if (!storage.ALLOWED_EXTENSIONS.includes(extension)) {
      return callback(
        new ApiError(
          415,
          'UNSUPPORTED_FILE_TYPE',
          `Files of type "${extension || 'unknown'}" are not accepted`
        )
      );
    }
    return callback(null, true);
  },
});

/**
 * `upload.single('file')` equivalent that returns a saved-file descriptor.
 * Attaches `req.savedFile` on success.
 */
function single(field = 'file') {
  const handler = multerInstance.single(field);

  return function uploadMiddleware(req, res, next) {
    handler(req, res, (error) => {
      if (error) return next(error);
      if (!req.file) {
        return next(ApiError.badRequest('No file was uploaded', undefined, 'FILE_MISSING'));
      }

      storage
        .persist(req.file)
        .then((saved) => {
          req.savedFile = saved;
          next();
        })
        .catch(next);
    });
  };
}

module.exports = { single };
