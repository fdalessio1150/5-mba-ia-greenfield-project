import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { IsNull, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import videoConfig from '../config/video.config';
import { isPgUniqueViolationOnColumn } from '../database/pg-errors';
import { isNoSuchUpload } from '../storage/storage-errors';
import { StorageService } from '../storage/storage.service';
import { VideoJobsProducer } from '../video-jobs/video-jobs.producer';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { UploadPartUrlDto } from './dto/upload-part-url.dto';
import { UploadStateResponseDto } from './dto/upload-state-response.dto';
import { VideoDetailsResponseDto } from './dto/video-details-response.dto';
import { VideoStatusResponseDto } from './dto/video-status-response.dto';
import { Video } from './entities/video.entity';
import { generatePublicId } from './public-id';
import { originalStorageKey } from './video-storage-keys';
import { VIDEO_FILE_EXTENSIONS } from './video.constants';
import { classifyParts } from './upload-plan';
import {
  UploadIncompleteException,
  UploadNotInProgressException,
  UploadSizeMismatchException,
  VideoNotFoundException,
} from './videos.errors';

const PUBLIC_ID_COLUMN = 'public_id';
const MAX_PUBLIC_ID_ATTEMPTS = 5;

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly videoJobsProducer: VideoJobsProducer,
    @Inject(videoConfig.KEY)
    private readonly config: ConfigType<typeof videoConfig>,
  ) {}

  /**
   * Pre-registers a draft video in the caller's channel, opens the multipart
   * upload and signs one URL per part. The bytes never pass through the API
   * (phase-03-videos/TD-02).
   */
  async createUpload(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      // Every user gets a channel at registration: this is a broken invariant.
      throw new Error(`User ${userId} has no channel`);
    }

    const partSize = this.config.partSizeBytes;
    const partCount = Math.ceil(dto.size_bytes / partSize);
    const id = randomUUID();
    const storageKey = originalStorageKey(channel.id, id);
    const uploadId = await this.storageService.createMultipartUpload(
      storageKey,
      dto.content_type,
    );

    let video: Video;
    try {
      video = await this.insertDraft({
        id,
        channel_id: channel.id,
        title: dto.title,
        status: 'draft',
        content_type: dto.content_type,
        declared_size: dto.size_bytes,
        part_size: partSize,
        part_count: partCount,
        upload_id: uploadId,
        storage_key: storageKey,
      });
    } catch (error) {
      await this.storageService.abortMultipartUpload(storageKey, uploadId);
      throw error;
    }

    const { urlExpiresAt, parts } = await this.signPartUrls(
      storageKey,
      uploadId,
      Array.from({ length: partCount }, (_, index) => index + 1),
    );
    return {
      public_id: video.public_id,
      status: 'draft',
      part_size: partSize,
      part_count: partCount,
      parts,
      url_expires_at: urlExpiresAt.toISOString(),
    };
  }

  /**
   * The caller's own, non-deleted video. Unknown and another channel's video
   * both yield VIDEO_NOT_FOUND, so the answer never reveals which (TD-14).
   */
  async findOwned(userId: string, publicId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel: { user_id: userId } },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /**
   * A video anyone with the link can see: `ready`, not deleted (TD-14). Every
   * other state is `VIDEO_NOT_FOUND` for everyone, the owner included.
   */
  async findReady(publicId: string): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, status: 'ready' },
      relations: { channel: true },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /** Public page data of a ready video; no internal id or storage key leaves here. */
  async getPublicDetails(publicId: string): Promise<VideoDetailsResponseDto> {
    const video = await this.findReady(publicId);
    const field = <T>(value: T | null, name: string): T => {
      if (value === null) {
        throw new Error(`Ready video ${video.id} has no ${name}`);
      }
      return value;
    };
    return {
      public_id: video.public_id,
      title: video.title,
      status: 'ready',
      duration_seconds: field(video.duration_seconds, 'duration_seconds'),
      width: field(video.width, 'width'),
      height: field(video.height, 'height'),
      video_codec: field(video.video_codec, 'video_codec'),
      audio_codec: video.audio_codec,
      container_format: field(video.container_format, 'container_format'),
      size_bytes: field(video.size_bytes, 'size_bytes'),
      frame_rate: field(video.frame_rate, 'frame_rate'),
      bitrate: field(video.bitrate, 'bitrate'),
      thumbnail_url: this.storageService.publicObjectUrl(
        this.storageService.thumbnailsBucket,
        field(video.thumbnail_key, 'thumbnail_key'),
      ),
      channel: { nickname: video.channel.nickname, name: video.channel.name },
      created_at: video.created_at.toISOString(),
    };
  }

  /**
   * Streaming authorizes and redirects; the bytes come straight from storage,
   * which honors `Range` (TD-07). Signed with the public endpoint, because the
   * player fetches it from outside the Compose network.
   */
  async getStreamUrl(publicId: string): Promise<string> {
    const video = await this.findReady(publicId);
    return this.storageService.presignGetObject(
      this.storageService.videosBucket,
      this.requireStorageKey(video),
      this.config.streamUrlTtlSeconds,
      { signer: 'public' },
    );
  }

  /**
   * Download for any signed-in user (TD-14): a short-lived URL signed with
   * `Content-Disposition: attachment`, so the browser saves the file (TD-08).
   */
  async getDownloadUrl(publicId: string): Promise<string> {
    const video = await this.findReady(publicId);
    const extension =
      video.content_type === 'video/webm'
        ? VIDEO_FILE_EXTENSIONS['video/webm']
        : VIDEO_FILE_EXTENSIONS['video/mp4'];
    return this.storageService.presignGetObject(
      this.storageService.videosBucket,
      this.requireStorageKey(video),
      this.config.downloadUrlTtlSeconds,
      {
        signer: 'public',
        attachmentFilename: `${video.public_id}.${extension}`,
      },
    );
  }

  /**
   * Owner-only, any status (TD-14). The soft delete hides the video from every
   * route at once; storage and the row are removed later by the worker's
   * `cleanup-video`, and the sweep re-enqueues it if this enqueue is lost (TD-16).
   */
  async delete(userId: string, publicId: string): Promise<void> {
    const video = await this.findOwned(userId, publicId);
    await this.videoRepository.softDelete({ id: video.id });
    await this.videoJobsProducer.enqueueCleanup(video.id);
  }

  /** Owner-only progress polling: the one view of draft, processing and error (TD-14). */
  async getStatus(
    userId: string,
    publicId: string,
  ): Promise<VideoStatusResponseDto> {
    const video = await this.findOwned(userId, publicId);
    return {
      public_id: video.public_id,
      status: video.status,
      error_reason: video.error_reason,
    };
  }

  /**
   * Resume point of an interrupted upload: which parts storage already holds
   * (never trusting the client) and fresh URLs for the missing ones (TD-02).
   */
  async getUploadState(
    userId: string,
    publicId: string,
  ): Promise<UploadStateResponseDto> {
    const video = await this.findOwned(userId, publicId);
    if (video.status !== 'draft' || !video.upload_id || !video.storage_key) {
      throw new UploadNotInProgressException();
    }

    const stored = await this.storageService.listParts(
      video.storage_key,
      video.upload_id,
    );
    const { uploaded, missing } = classifyParts(video, stored);
    const { urlExpiresAt, parts } = await this.signPartUrls(
      video.storage_key,
      video.upload_id,
      missing,
    );
    return {
      public_id: video.public_id,
      status: 'draft',
      part_size: video.part_size,
      part_count: video.part_count,
      uploaded_parts: uploaded.map((part) => ({
        part_number: part.partNumber,
        size: part.size,
      })),
      missing_parts: parts,
      url_expires_at: urlExpiresAt.toISOString(),
    };
  }

  /**
   * The client finished sending parts: check them in storage, assemble the
   * original, confirm its size, move `draft → processing` and enqueue the
   * processing job. Idempotent (phase-03-videos/TD-03).
   */
  async completeUpload(
    userId: string,
    publicId: string,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.findOwned(userId, publicId);
    switch (video.status) {
      case 'processing':
        // Recovers a job lost between commit and enqueue; a duplicate jobId is ignored.
        await this.videoJobsProducer.enqueueProcess(video.id);
        return { public_id: video.public_id, status: video.status };
      case 'ready':
        return { public_id: video.public_id, status: video.status };
      case 'error':
        throw new UploadNotInProgressException();
      case 'draft':
        break;
    }
    if (!video.upload_id || !video.storage_key) {
      throw new UploadNotInProgressException();
    }

    await this.assembleOriginal(video, video.storage_key, video.upload_id);

    const size = await this.storageService.headObject(
      this.storageService.videosBucket,
      video.storage_key,
    );
    if (size !== video.declared_size) {
      await this.failSizeMismatch(video, video.storage_key);
      throw new UploadSizeMismatchException();
    }

    const transition = await this.videoRepository.update(
      { id: video.id, status: 'draft', deleted_at: IsNull() },
      {
        status: 'processing',
        upload_id: null,
        status_changed_at: () => 'now()',
      },
    );
    if (transition.affected === 0) {
      // A concurrent call already moved the video on and enqueued it.
      return this.currentStatus(video);
    }
    await this.videoJobsProducer.enqueueProcess(video.id);
    return { public_id: video.public_id, status: 'processing' };
  }

  /**
   * Checks every planned part in storage and assembles the object with the
   * ETags storage reports. If the multipart upload is already gone and the
   * object exists, a concurrent call assembled it: the size check decides.
   */
  private async assembleOriginal(
    video: Video,
    storageKey: string,
    uploadId: string,
  ): Promise<void> {
    try {
      const stored = await this.storageService.listParts(storageKey, uploadId);
      const { uploaded, missing } = classifyParts(video, stored);
      if (missing.length > 0) throw new UploadIncompleteException(missing);
      await this.storageService.completeMultipartUpload(
        storageKey,
        uploadId,
        uploaded.map((part) => ({
          partNumber: part.partNumber,
          etag: part.etag,
        })),
      );
    } catch (error) {
      if (!isNoSuchUpload(error)) throw error;
      // Gone because a concurrent call completed it: the object exists.
      // Gone because it was aborted: nothing to assemble, so propagate.
      const assembled = await this.storageService.headObject(
        this.storageService.videosBucket,
        storageKey,
      );
      if (assembled === null) throw error;
    }
  }

  /**
   * Deterministic failure: the video moves to `error` first, then the
   * original is deleted. If the delete fails, the sweep retries it (TD-16).
   */
  private async failSizeMismatch(
    video: Video,
    storageKey: string,
  ): Promise<void> {
    await this.videoRepository.update(
      { id: video.id, status: 'draft', deleted_at: IsNull() },
      {
        status: 'error',
        error_reason: 'UPLOAD_SIZE_MISMATCH',
        upload_id: null,
        status_changed_at: () => 'now()',
      },
    );
    await this.storageService.deleteObject(
      this.storageService.videosBucket,
      storageKey,
    );
    await this.videoRepository.update({ id: video.id }, { storage_key: null });
  }

  private async currentStatus(
    video: Video,
  ): Promise<CompleteUploadResponseDto> {
    const current = await this.videoRepository.findOneBy({ id: video.id });
    if (!current) throw new VideoNotFoundException();
    return { public_id: current.public_id, status: current.status };
  }

  /** Inserts the row, drawing a new `public_id` on a collision (TD-09). */
  private async insertDraft(
    fields: Omit<Partial<Video>, 'public_id'>,
  ): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      const video = this.videoRepository.create({
        ...fields,
        public_id: generatePublicId(),
      });
      try {
        await this.videoRepository.insert(video);
        return video;
      } catch (error) {
        if (
          !isPgUniqueViolationOnColumn(error, PUBLIC_ID_COLUMN) ||
          attempt === MAX_PUBLIC_ID_ATTEMPTS
        ) {
          throw error;
        }
      }
    }
  }

  private async signPartUrls(
    storageKey: string,
    uploadId: string,
    partNumbers: number[],
  ): Promise<{ urlExpiresAt: Date; parts: UploadPartUrlDto[] }> {
    const ttlSeconds = this.config.uploadUrlTtlSeconds;
    // Taken before signing, so every URL is still valid at the reported instant.
    const urlExpiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const parts = await Promise.all(
      partNumbers.map(async (partNumber) => ({
        part_number: partNumber,
        url: await this.storageService.presignUploadPart(
          storageKey,
          uploadId,
          partNumber,
          ttlSeconds,
        ),
      })),
    );
    return { urlExpiresAt, parts };
  }

  /** A ready video always keeps its original; anything else is a broken invariant. */
  private requireStorageKey(video: Video): string {
    if (!video.storage_key) {
      throw new Error(`Ready video ${video.id} has no storage_key`);
    }
    return video.storage_key;
  }
}
