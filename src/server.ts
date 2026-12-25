import { createApp } from "./app.js";
import { openDatabase } from "./db.js";
import { ProfileService } from "./profile-service.js";

const port = Number(process.env.PORT ?? 3000);
const databasePath = process.env.DATABASE_PATH ?? "./data/edulens.db";

const db = openDatabase(databasePath);
const service = new ProfileService(db); // rule-based extraction; pass an AI extractor here to use an LLM

createApp(service).listen(port, () => {
  console.log(`EduLens profile API on http://localhost:${port} (db: ${databasePath})`);
});
