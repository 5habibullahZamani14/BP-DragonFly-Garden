require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { GetObjectCommand, ListObjectsV2Command } = require("@aws-sdk/client-s3");
const { pipeline } = require("node:stream/promises");
const { createB2S3Client } = require("./services/b2S3Client");

/*
 * restoreBackup.js
 * 
 * Run this script from the terminal to manually restore the latest database 
 * backup from your Backblaze B2 bucket.
 * 
 * Usage: node src/restoreBackup.js
 */

const restoreLatestBackup = async () => {
  if (!process.env.B2_KEY_ID || !process.env.B2_APPLICATION_KEY || !process.env.B2_ENDPOINT || !process.env.B2_BUCKET_NAME) {
    console.error("❌ Error: Missing Backblaze credentials in .env file.");
    process.exit(1);
  }

  console.log("🔄 Connecting to Backblaze B2...");
  try {
    const s3 = createB2S3Client();
    // 1. Fetch list of backups from the bucket
    console.log(`📂 Scanning bucket '${process.env.B2_BUCKET_NAME}' for backups...`);
    const data = await s3.send(new ListObjectsV2Command({ Bucket: process.env.B2_BUCKET_NAME }));
    
    if (!data.Contents || data.Contents.length === 0) {
      console.error("❌ No backup files found in the bucket.");
      process.exit(1);
    }

    // 2. Sort to find the latest backup by LastModified date
    const backups = data.Contents.sort((a, b) => b.LastModified.getTime() - a.LastModified.getTime());
    const latestBackupKey = backups[0].Key;
    
    console.log(`✅ Found latest backup: ${latestBackupKey} (Uploaded on ${backups[0].LastModified.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })})`);

    // 3. Download the backup
    const dbPath = path.join(__dirname, "database", "database.sqlite");
    
    // Optional: Backup the current local corrupted DB just in case
    if (fs.existsSync(dbPath)) {
      const corruptBackupPath = path.join(__dirname, "database", `corrupt_backup_${Date.now()}.sqlite`);
      fs.copyFileSync(dbPath, corruptBackupPath);
      console.log(`⚠️  Backed up current local database to: ${path.basename(corruptBackupPath)}`);
    }

    console.log(`⬇️  Downloading database from cloud...`);
    const { Body } = await s3.send(new GetObjectCommand({
      Bucket: process.env.B2_BUCKET_NAME,
      Key: latestBackupKey
    }));
    if (!Body) throw new Error("Cloud backup download returned no file data.");
    const file = fs.createWriteStream(dbPath, { mode: 0o600 });
    await pipeline(Body, file);
    console.log("🎉 Restore complete! You can now restart your Node.js server.");
    process.exit(0);

  } catch (error) {
    console.error("❌ Error connecting to Backblaze:", error.message);
    process.exit(1);
  }
};

restoreLatestBackup();
