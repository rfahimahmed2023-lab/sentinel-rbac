import {
  GetObjectCommand, ListObjectVersionsCommand, PutObjectCommand, S3Client, S3ServiceException,
} from "@aws-sdk/client-s3";
import { type AnchorStore, AnchorTampered, assertSame, parseAnchor, parseJson, type SignedAnchor } from "./anchor.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const HIGHEST = 999_999_999_999_999;

/**
 * For production. The bucket needs versioning and Object Lock. Each anchor is locked in COMPLIANCE
 * mode, so nobody, the account's root user included, can delete or shorten it before the date.
 * Credentials come from the standard AWS sources. Give them only s3:PutObject,
 * s3:PutObjectRetention, s3:GetObject, s3:GetObjectVersion and s3:ListBucketVersions.
 */
export function createS3AnchorStore({ bucket, retentionDays, endpoint, prefix = "anchors", client }: {
  bucket: string;
  retentionDays: number;
  /** For S3-compatible services. */
  endpoint?: string | undefined;
  prefix?: string;
  client?: S3Client;
}): AnchorStore {
  const s3 = client ?? new S3Client({
    maxAttempts: 2, requestHandler: { requestTimeout: 5000, connectionTimeout: 2000 },
    ...(endpoint && { endpoint, forcePathStyle: true }),
  });
  /** Counts down, because S3 lists keys in ascending order and the newest anchor must come first. */
  const keyOf = ({ chainId, sequence }: { chainId: string; sequence: number }) =>
    `${prefix}/${chainId}/${String(HIGHEST - sequence).padStart(15, "0")}.json`;

  async function read(key: string, versionId: string | undefined, chainId: string): Promise<SignedAnchor> {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key, ...(versionId && { VersionId: versionId }) }));
    const anchor = parseAnchor(parseJson(await object.Body!.transformToString()), chainId);
    if (keyOf(anchor) !== key) throw new AnchorTampered("An anchor is stored under another anchor's name.");
    return anchor;
  }

  return {
    async append(anchor) {
      try {
        await s3.send(new PutObjectCommand({
          Bucket: bucket, Key: keyOf(anchor), Body: JSON.stringify(anchor), ContentType: "application/json",
          IfNoneMatch: "*", ChecksumAlgorithm: "SHA256",
          ObjectLockMode: "COMPLIANCE", ObjectLockRetainUntilDate: new Date(Date.now() + retentionDays * DAY_MS),
        }));
      } catch (error) {
        if (!(error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412)) throw error;
        assertSame(await read(keyOf(anchor), undefined, anchor.chainId), anchor);
      }
    },

    async latest(chainId) {
      const list = await s3.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: `${prefix}/${chainId}/`, MaxKeys: 1 }));
      // Object Lock keeps the data, but a delete marker can still hide it from a plain listing.
      if (list.DeleteMarkers?.length) throw new AnchorTampered("Someone tried to delete the newest anchor.");
      const newest = list.Versions?.[0];
      return newest && read(newest.Key!, newest.VersionId, chainId);
    },
  };
}
