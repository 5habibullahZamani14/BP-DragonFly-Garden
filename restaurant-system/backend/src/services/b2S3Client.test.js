const assert = require("node:assert/strict");
const test = require("node:test");
const { createB2S3Client } = require("./b2S3Client");

const makeEnvironment = (endpoint) => ({
  B2_KEY_ID: "test-key-id",
  B2_APPLICATION_KEY: "test-application-key",
  B2_ENDPOINT: endpoint,
  B2_BUCKET_NAME: "test-backups",
});

test("Backblaze S3 clients use the endpoint region and path-style addressing", async () => {
  const client = createB2S3Client(makeEnvironment("https://s3.us-west-004.backblazeb2.com"));
  try {
    assert.equal(await client.config.region(), "us-west-004");
    assert.equal((await client.config.endpoint()).hostname, "s3.us-west-004.backblazeb2.com");
    assert.equal(await client.config.forcePathStyle, true);
  } finally {
    client.destroy();
  }
});

test("Backblaze S3 clients reject insecure or credential-bearing endpoints", () => {
  assert.throws(
    () => createB2S3Client(makeEnvironment("http://s3.us-west-004.backblazeb2.com")),
    /HTTPS URL/,
  );
  assert.throws(
    () => createB2S3Client(makeEnvironment("https://access:secret@s3.us-west-004.backblazeb2.com")),
    /without embedded credentials/,
  );
});
