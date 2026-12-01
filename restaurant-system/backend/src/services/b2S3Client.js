const { S3Client } = require("@aws-sdk/client-s3");

const createB2S3Client = (env = process.env) => {
  if (!env.B2_KEY_ID || !env.B2_APPLICATION_KEY || !env.B2_ENDPOINT || !env.B2_BUCKET_NAME) {
    throw new Error("Backblaze cloud backup is not configured. Missing B2 credentials.");
  }

  let endpoint;
  try {
    endpoint = new URL(env.B2_ENDPOINT);
  } catch {
    throw new Error("B2_ENDPOINT must be a valid HTTPS URL.");
  }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password) {
    throw new Error("B2_ENDPOINT must be a valid HTTPS URL without embedded credentials.");
  }

  const backblazeRegion = endpoint.hostname.match(/^s3\.([^.]+)\.backblazeb2\.com$/i)?.[1];
  return new S3Client({
    endpoint: endpoint.toString(),
    region: backblazeRegion || "us-east-1",
    credentials: {
      accessKeyId: env.B2_KEY_ID,
      secretAccessKey: env.B2_APPLICATION_KEY,
    },
    forcePathStyle: true,
  });
};

module.exports = { createB2S3Client };
