import { DomainException } from '../common/exceptions/domain.exception';

/** Unknown, deleted, or another channel's video: never reveals which. */
export class VideoNotFoundException extends DomainException {
  constructor() {
    super('VIDEO_NOT_FOUND', 404, 'Video not found');
  }
}

export class UploadNotInProgressException extends DomainException {
  constructor() {
    super('UPLOAD_NOT_IN_PROGRESS', 409, 'Upload is not in progress');
  }
}

export class UploadIncompleteException extends DomainException {
  constructor(partNumbers: number[]) {
    super(
      'UPLOAD_INCOMPLETE',
      409,
      `Upload is incomplete; missing or invalid parts: ${partNumbers.join(', ')}`,
    );
  }
}

export class UploadSizeMismatchException extends DomainException {
  constructor() {
    super(
      'UPLOAD_SIZE_MISMATCH',
      409,
      'Uploaded file size does not match the declared size',
    );
  }
}
