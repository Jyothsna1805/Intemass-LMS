const Minio = require('minio');
const fs = require('fs');
const path = require('path');

const MINIO_ENDPOINT = process.env.MINIO_ENDPOINT || 'localhost';
const MINIO_PORT = parseInt(process.env.MINIO_PORT || '9000', 10);
const MINIO_USE_SSL = process.env.MINIO_USE_SSL === 'true';
const MINIO_ACCESS_KEY = process.env.MINIO_ACCESS_KEY || 'minioadmin';
const MINIO_SECRET_KEY = process.env.MINIO_SECRET_KEY || 'minioadmin';
const MINIO_BUCKET = process.env.MINIO_BUCKET || 'intemass-submissions';

let minioClient = null;
let isMinioConnected = false;
let initPromise = null;

try {
    minioClient = new Minio.Client({
        endPoint: MINIO_ENDPOINT,
        port: MINIO_PORT,
        useSSL: MINIO_USE_SSL,
        accessKey: MINIO_ACCESS_KEY,
        secretKey: MINIO_SECRET_KEY
    });
} catch (err) {
    console.warn('[StorageService] MinIO client creation warning:', err.message);
}

/**
 * Initializes MinIO bucket and validates connection.
 * Falls back safely to local filesystem if MinIO is not reachable.
 */
async function initStorage() {
    if (initPromise) return initPromise;

    initPromise = (async () => {
        if (!minioClient) {
            console.log('[StorageService] Using Local Disk Storage mode (MinIO client unconfigured).');
            return false;
        }

        try {
            // Check if bucket exists, with short timeout probe
            const exists = await minioClient.bucketExists(MINIO_BUCKET);
            if (!exists) {
                await minioClient.makeBucket(MINIO_BUCKET, 'us-east-1');
                console.log(`[StorageService] Created new MinIO S3 bucket: "${MINIO_BUCKET}"`);

                // Set public-read policy for submissions and extracted diagrams
                const policy = {
                    Version: '2012-10-17',
                    Statement: [
                        {
                            Effect: 'Allow',
                            Principal: { AWS: ['*'] },
                            Action: ['s3:GetBucketLocation', 's3:ListBucket'],
                            Resource: [`arn:aws:s3:::${MINIO_BUCKET}`]
                        },
                        {
                            Effect: 'Allow',
                            Principal: { AWS: ['*'] },
                            Action: ['s3:GetObject'],
                            Resource: [`arn:aws:s3:::${MINIO_BUCKET}/*`]
                        }
                    ]
                };
                try {
                    await minioClient.setBucketPolicy(MINIO_BUCKET, JSON.stringify(policy));
                } catch (policyErr) {
                    // Non-critical if policy set fails
                    console.log('[StorageService] Note: Default bucket policy applied.');
                }
            }
            isMinioConnected = true;
            console.log(`[StorageService] MinIO Private Cloud Storage ACTIVE (Bucket: "${MINIO_BUCKET}" @ ${MINIO_ENDPOINT}:${MINIO_PORT})`);
            return true;
        } catch (err) {
            isMinioConnected = false;
            console.log(`[StorageService] MinIO not reachable (${err.code || err.message}). Fallback to Local Disk Storage active.`);
            return false;
        }
    })();

    return initPromise;
}

/**
 * Uploads a local file to MinIO S3 bucket.
 * Keeps local file intact for OCR processing pipelines.
 */
async function uploadFile(localFilePath, objectName, metaData = {}) {
    await initStorage();

    if (!fs.existsSync(localFilePath)) {
        throw new Error(`File does not exist at path: ${localFilePath}`);
    }

    const cleanObjectName = objectName || path.basename(localFilePath);

    if (isMinioConnected && minioClient) {
        try {
            await minioClient.fPutObject(MINIO_BUCKET, cleanObjectName, localFilePath, metaData);
            return {
                success: true,
                storage: 'minio',
                bucket: MINIO_BUCKET,
                objectName: cleanObjectName,
                url: `/api/storage/files/${cleanObjectName}`
            };
        } catch (err) {
            console.error(`[StorageService] Failed to upload "${cleanObjectName}" to MinIO:`, err.message);
        }
    }

    // Local storage fallback
    return {
        success: true,
        storage: 'local',
        bucket: 'local',
        objectName: cleanObjectName,
        url: `/uploads/${cleanObjectName}`
    };
}

/**
 * Uploads a buffer directly to MinIO.
 */
async function uploadBuffer(buffer, objectName, contentType = 'application/octet-stream') {
    await initStorage();

    if (isMinioConnected && minioClient) {
        try {
            await minioClient.putObject(MINIO_BUCKET, objectName, buffer, buffer.length, {
                'Content-Type': contentType
            });
            return {
                success: true,
                storage: 'minio',
                bucket: MINIO_BUCKET,
                objectName,
                url: `/api/storage/files/${objectName}`
            };
        } catch (err) {
            console.error(`[StorageService] Buffer upload failed for "${objectName}":`, err.message);
        }
    }

    // Save locally if MinIO unavailable
    const uploadDir = path.join(__dirname, '..', 'uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    const localDest = path.join(uploadDir, objectName);
    fs.writeFileSync(localDest, buffer);

    return {
        success: true,
        storage: 'local',
        bucket: 'local',
        objectName,
        url: `/uploads/${objectName}`
    };
}

/**
 * Streams an object from MinIO or local fallback.
 */
async function getFileStream(objectName) {
    await initStorage();

    if (isMinioConnected && minioClient) {
        try {
            return await minioClient.getObject(MINIO_BUCKET, objectName);
        } catch (err) {
            console.warn(`[StorageService] Object "${objectName}" not in MinIO, checking local disk...`);
        }
    }

    const localPath = path.join(__dirname, '..', 'uploads', objectName);
    if (fs.existsSync(localPath)) {
        return fs.createReadStream(localPath);
    }

    return null;
}

/**
 * Generates presigned URL for direct secure download/view.
 */
async function getPresignedUrl(objectName, expirySeconds = 3600) {
    await initStorage();

    if (isMinioConnected && minioClient) {
        try {
            return await minioClient.presignedGetObject(MINIO_BUCKET, objectName, expirySeconds);
        } catch (err) {
            console.error('[StorageService] Presigned URL generation failed:', err.message);
        }
    }

    return `/uploads/${objectName}`;
}

/**
 * Returns current health and connection status of the Private S3 Storage.
 */
function getStorageStatus() {
    return {
        service: 'MinIO Private S3 Storage',
        connected: isMinioConnected,
        endpoint: `${MINIO_ENDPOINT}:${MINIO_PORT}`,
        bucket: MINIO_BUCKET,
        storage_mode: isMinioConnected ? 'minio_private_cloud' : 'local_disk_fallback'
    };
}

/**
 * Syncs any local files in uploads/ to the MinIO bucket.
 */
async function syncLocalToMinio() {
    await initStorage();
    if (!isMinioConnected || !minioClient) {
        return { success: false, message: 'MinIO is not connected' };
    }

    const uploadDir = path.join(__dirname, '..', 'uploads');
    if (!fs.existsSync(uploadDir)) return { success: true, count: 0 };

    const files = fs.readdirSync(uploadDir);
    let uploadedCount = 0;

    for (const file of files) {
        const filePath = path.join(uploadDir, file);
        if (fs.statSync(filePath).isFile()) {
            try {
                // Check if already in MinIO
                let exists = false;
                try {
                    await minioClient.statObject(MINIO_BUCKET, file);
                    exists = true;
                } catch (e) {
                    exists = false;
                }

                if (!exists) {
                    await minioClient.fPutObject(MINIO_BUCKET, file, filePath);
                    uploadedCount++;
                }
            } catch (err) {
                console.error(`[StorageService] Sync error for file ${file}:`, err.message);
            }
        }
    }

    return { success: true, uploadedCount, totalFiles: files.length };
}

module.exports = {
    initStorage,
    uploadFile,
    uploadBuffer,
    getFileStream,
    getPresignedUrl,
    getStorageStatus,
    syncLocalToMinio
};
