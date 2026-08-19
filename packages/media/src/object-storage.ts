import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { DomainError } from "@social-man/shared";

export interface ObjectHead {
  readonly sizeBytes: number;
  readonly contentType: string | null;
  readonly etag: string | null;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface UploadUrlRequest {
  readonly key: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly metadata: Readonly<Record<string, string>>;
  readonly expiresInSeconds: number;
}

export interface PresignedUpload {
  readonly url: string;
  readonly method: "PUT";
  readonly headers: Readonly<Record<string, string>>;
  readonly expiresAt: Date;
}

export interface ObjectStorage {
  createUploadUrl(request: UploadUrlRequest): Promise<PresignedUpload>;
  createDownloadUrl(
    key: string,
    expiresInSeconds: number,
  ): Promise<{ readonly url: string; readonly expiresAt: Date }>;
  headObject(key: string): Promise<ObjectHead | null>;
  downloadToFile(
    key: string,
    destination: string,
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<void>;
  uploadFile(
    key: string,
    source: string,
    contentType: string,
    metadata: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<void>;
  deleteObject(key: string, signal?: AbortSignal): Promise<void>;
}

export interface S3ObjectStorageOptions {
  readonly endpoint: string;
  readonly publicEndpoint?: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
  readonly now?: () => Date;
}

function safeMetadata(
  metadata: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata ?? {})) {
    result[key.toLocaleLowerCase("en-US")] = value;
  }
  return result;
}

function storageFailure(operation: string, cause: unknown): DomainError {
  return new DomainError(
    "NETWORK_ERROR",
    `Object storage ${operation} failed`,
    {
      cause,
      retryable: true,
    },
  );
}

export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;
  private readonly publicClient: S3Client;
  private readonly now: () => Date;

  public constructor(private readonly options: S3ObjectStorageOptions) {
    this.now = options.now ?? (() => new Date());
    const clientOptions = {
      region: options.region,
      forcePathStyle: options.forcePathStyle,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    } as const;
    this.client = new S3Client({
      ...clientOptions,
      endpoint: options.endpoint,
    });
    this.publicClient =
      options.publicEndpoint === undefined ||
      options.publicEndpoint === options.endpoint
        ? this.client
        : new S3Client({
            ...clientOptions,
            endpoint: options.publicEndpoint,
          });
  }

  public async createUploadUrl(
    request: UploadUrlRequest,
  ): Promise<PresignedUpload> {
    try {
      const command = new PutObjectCommand({
        Bucket: this.options.bucket,
        Key: request.key,
        ContentType: request.contentType,
        ContentLength: request.sizeBytes,
        Metadata: { ...request.metadata },
      });
      const url = await getSignedUrl(this.publicClient, command, {
        expiresIn: request.expiresInSeconds,
      });
      const metadataHeaders = Object.fromEntries(
        Object.entries(request.metadata).map(([key, value]) => [
          `x-amz-meta-${key.toLocaleLowerCase("en-US")}`,
          value,
        ]),
      );
      return {
        url,
        method: "PUT",
        headers: { "content-type": request.contentType, ...metadataHeaders },
        expiresAt: new Date(
          this.now().getTime() + request.expiresInSeconds * 1_000,
        ),
      };
    } catch (error) {
      throw storageFailure("presigning", error);
    }
  }

  public async createDownloadUrl(
    key: string,
    expiresInSeconds: number,
  ): Promise<{ readonly url: string; readonly expiresAt: Date }> {
    try {
      const url = await getSignedUrl(
        this.publicClient,
        new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
        { expiresIn: expiresInSeconds },
      );
      return {
        url,
        expiresAt: new Date(this.now().getTime() + expiresInSeconds * 1_000),
      };
    } catch (error) {
      throw storageFailure("download presigning", error);
    }
  }

  public async headObject(key: string): Promise<ObjectHead | null> {
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.options.bucket, Key: key }),
      );
      if (
        result.ContentLength === undefined ||
        !Number.isSafeInteger(result.ContentLength) ||
        result.ContentLength < 0
      ) {
        throw new DomainError(
          "MEDIA_ERROR",
          "Object storage returned an invalid content length",
        );
      }
      return {
        sizeBytes: result.ContentLength,
        contentType: result.ContentType ?? null,
        etag: result.ETag ?? null,
        metadata: safeMetadata(result.Metadata),
      };
    } catch (error) {
      if (
        error instanceof S3ServiceException &&
        error.$metadata.httpStatusCode === 404
      ) {
        return null;
      }
      if (error instanceof DomainError) {
        throw error;
      }
      throw storageFailure("metadata request", error);
    }
  }

  public async downloadToFile(
    key: string,
    destination: string,
    maxBytes: number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const result = await this.client.send(
        new GetObjectCommand({ Bucket: this.options.bucket, Key: key }),
        { abortSignal: signal },
      );
      if (!(result.Body instanceof Readable)) {
        throw new DomainError(
          "MEDIA_ERROR",
          "Object storage returned an unsupported response stream",
        );
      }
      if (
        result.ContentLength !== undefined &&
        result.ContentLength > maxBytes
      ) {
        throw new DomainError(
          "MEDIA_ERROR",
          "Stored object exceeds the permitted media size",
        );
      }
      let transferred = 0;
      const limiter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          transferred += chunk.length;
          if (transferred > maxBytes) {
            callback(
              new DomainError(
                "MEDIA_ERROR",
                "Stored object exceeds the permitted media size",
              ),
            );
            return;
          }
          callback(null, chunk);
        },
      });
      await pipeline(
        result.Body,
        limiter,
        createWriteStream(destination, { mode: 0o600 }),
        { signal },
      );
    } catch (error) {
      if (error instanceof DomainError) {
        throw error;
      }
      throw storageFailure("download", error);
    }
  }

  public async uploadFile(
    key: string,
    source: string,
    contentType: string,
    metadata: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const sourceStat = await stat(source);
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.options.bucket,
          Key: key,
          Body: createReadStream(source),
          ContentLength: sourceStat.size,
          ContentType: contentType,
          Metadata: { ...metadata },
        }),
        { abortSignal: signal },
      );
    } catch (error) {
      throw storageFailure("upload", error);
    }
  }

  public async deleteObject(key: string, signal?: AbortSignal): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({ Bucket: this.options.bucket, Key: key }),
        signal === undefined ? undefined : { abortSignal: signal },
      );
    } catch (error) {
      throw storageFailure("deletion", error);
    }
  }
}
