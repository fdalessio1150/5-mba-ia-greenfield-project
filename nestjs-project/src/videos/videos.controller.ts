import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Redirect,
  type HttpRedirectResponse,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { UploadStateResponseDto } from './dto/upload-state-response.dto';
import { VideoDetailsResponseDto } from './dto/video-details-response.dto';
import { VideoStatusResponseDto } from './dto/video-status-response.dto';
import { VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      "Pre-registers a draft video in the caller's channel and returns one presigned URL per part. " +
      'The client PUTs each part straight to storage with a Content-MD5 header, then calls ' +
      'POST /videos/{public_id}/upload/complete.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created; part URLs valid for 1 hour',
    type: CreateVideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    return this.videosService.createUpload(user.sub, dto);
  }

  @Get(':public_id')
  @Public()
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Public page data of a ready video: title, the metadata extracted during processing, the ' +
      'thumbnail URL and the channel. Anyone with the link can call it; any other state is 404, ' +
      'for the owner too (the owner follows progress through GET /videos/{public_id}/status).',
  })
  @ApiResponse({
    status: 200,
    description: 'The ready video',
    type: VideoDetailsResponseDto,
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: unknown, deleted, or not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDetails(
    @Param('public_id') publicId: string,
  ): Promise<VideoDetailsResponseDto> {
    return this.videosService.getPublicDetails(publicId);
  }

  @Get(':public_id/stream')
  @Public()
  @SkipThrottle()
  @Redirect()
  @ApiOperation({
    summary: 'Stream a video',
    description:
      'Redirects to a presigned URL of the original, valid for 4 hours. Storage answers the ' +
      "player's Range requests with 206, so playback starts without downloading the whole file. " +
      'Public and not rate limited.',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirect to the presigned storage URL',
    headers: {
      Location: {
        description: 'Presigned GetObject URL on the public storage endpoint',
        schema: { type: 'string', format: 'uri' },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: unknown, deleted, or not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async stream(
    @Param('public_id') publicId: string,
  ): Promise<HttpRedirectResponse> {
    const url = await this.videosService.getStreamUrl(publicId);
    return { url, statusCode: HttpStatus.FOUND };
  }

  @Get(':public_id/download')
  @Redirect()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Any signed-in user, not only the owner. Redirects to a presigned URL of the original, ' +
      'valid for 15 minutes, signed with Content-Disposition: attachment so the browser saves ' +
      'the file as <public_id>.mp4 (or .webm).',
  })
  @ApiResponse({
    status: 302,
    description: 'Redirect to the presigned download URL',
    headers: {
      Location: {
        description:
          'Presigned GetObject URL on the public storage endpoint (attachment)',
        schema: { type: 'string', format: 'uri' },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: unknown, deleted, or not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async download(
    @Param('public_id') publicId: string,
  ): Promise<HttpRedirectResponse> {
    const url = await this.videosService.getDownloadUrl(publicId);
    return { url, statusCode: HttpStatus.FOUND };
  }

  @Get(':public_id/status')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Poll processing status',
    description:
      'Owner-only view of the video lifecycle (draft, processing, ready, error) with the failure ' +
      'reason, meant for polling while the worker processes the upload.',
  })
  @ApiResponse({
    status: 200,
    description: 'Current status',
    type: VideoStatusResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: unknown, deleted, or owned by another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'More than 60 requests per minute',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getStatus(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
  ): Promise<VideoStatusResponseDto> {
    return this.videosService.getStatus(user.sub, publicId);
  }

  @Get(':public_id/upload')
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Resume an upload',
    description:
      'Reports which parts storage already holds with the planned size and issues fresh presigned URLs ' +
      'for the missing ones (absent or wrong size). Owner only; the video must be a draft.',
  })
  @ApiResponse({
    status: 200,
    description: 'Upload state; missing-part URLs valid for 1 hour',
    type: UploadStateResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: unknown, deleted, or owned by another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'UPLOAD_NOT_IN_PROGRESS: the video is no longer a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getUploadState(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
  ): Promise<UploadStateResponseDto> {
    return this.videosService.getUploadState(user.sub, publicId);
  }

  @Post(':public_id/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete an upload',
    description:
      'Checks every part in storage, assembles the file, confirms its size, moves the video to ' +
      'processing and enqueues it. Idempotent: on processing it re-enqueues (duplicates are ignored), ' +
      'on ready it changes nothing. Owner only.',
  })
  @ApiResponse({
    status: 202,
    description: 'Accepted for processing (or the current status on a retry)',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: unknown, deleted, or owned by another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'UPLOAD_INCOMPLETE (parts missing or wrong-sized), UPLOAD_NOT_IN_PROGRESS (video in error) ' +
      'or UPLOAD_SIZE_MISMATCH (assembled size differs from the declared size)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.completeUpload(user.sub, publicId);
  }

  @Delete(':public_id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Delete a video',
    description:
      'Owner only; any status. The video disappears from every endpoint at once; its files and ' +
      'row are removed asynchronously by the worker.',
  })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: unknown, already deleted, or owned by another channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async delete(
    @CurrentUser() user: JwtPayload,
    @Param('public_id') publicId: string,
  ): Promise<void> {
    await this.videosService.delete(user.sub, publicId);
  }
}
