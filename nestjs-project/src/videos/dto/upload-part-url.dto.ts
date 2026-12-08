export class UploadPartUrlDto {
  /** 1-based part number. */
  part_number: number;

  /** Presigned URL: `PUT` the part's bytes here with a `Content-MD5` header. */
  url: string;
}
